// House rules that come from the regulator rather than from us. Everything jurisdiction-specific
// sits in a profile, so launching under another licence means adding a profile, not hunting through code.
//
// The GB profile reflects our reading of the Gambling Commission's technical standards and licence
// conditions at the time of writing. It is an engineering starting point, not legal advice: have your
// compliance lead confirm each value before real-money launch.

export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const PERIOD_MS = { day: DAY, week: 7 * DAY, month: 30 * DAY };

export class RuleError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}

export const PROFILES = {
  GB: {
    code: 'GB',
    name: 'Great Britain',
    minAge: 18,
    countries: ['GB'],
    verifyBeforePlay: true, // age and identity are confirmed before any deposit or play
    casino: {
      minCycleMs: 5000,       // at least five seconds from the start of one game to the start of the next
      autoplay: false,        // every game needs its own press from the player
      speedUp: false,         // nothing lets the player shorten the time to a result
      oneGameAtATime: true,   // no second game while one is open
      celebrateOnlyNetWins: true, // a return of the stake or less is not shown as a win
      showSessionNet: true,   // time played and net position are always on screen
    },
    limits: {
      kinds: ['deposit', 'loss'],
      periods: ['day', 'week', 'month'],
      promptBeforeFirstDeposit: true,   // the player sets a limit, or says they do not want one, first
      increaseCoolingOffMs: 24 * HOUR,  // lowering a limit is immediate; raising or removing waits a day
    },
    // Reminders. A player who has not chosen an interval gets the default, and the default is the
    // shortest interval on offer. See reminderMinutes() below. One that is due holds play until it is
    // answered: see reminderHold().
    realityCheck: { defaultMinutes: 15, optionsMinutes: [15, 30, 60, 120] },
    timeOut: { optionsHours: [24, 72, 168, 336, 720, 1008] }, // up to six weeks
    selfExclusion: { optionsMonths: [6, 12, 24, 60], returnCoolingOffMs: 24 * HOUR },
    reverseWithdrawals: false,
    netDepositReview: { windowMs: 30 * DAY, threshold: 15000 }, // net deposits that trigger a financial-vulnerability review
    marketing: { channels: ['email', 'text', 'phone', 'post'], products: ['casino', 'betting'] }, // all off until chosen
    support: {
      helpline: { name: 'National Gambling Helpline', phone: '0808 8020 133', hours: 'Free to call, 24 hours a day', url: 'https://www.gamcare.org.uk' },
      register: { name: 'GAMSTOP', url: 'https://www.gamstop.co.uk', note: 'One request blocks you from every online gambling company licensed in Great Britain.' },
    },
  },
};

export const profileFor = (code) => PROFILES[code] || PROFILES.GB;

export function ageOn(dob, now) {
  const d = new Date(`${dob}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return NaN;
  const n = new Date(now);
  let age = n.getUTCFullYear() - d.getUTCFullYear();
  const months = n.getUTCMonth() - d.getUTCMonth();
  if (months < 0 || (months === 0 && n.getUTCDate() < d.getUTCDate())) age -= 1;
  return age;
}

// Work out what a requested limit change does. `current` is { amount, pendingAmount, pendingAt } or null;
// `requested` is a whole number of minor units, or null to remove the limit.
// A pendingAmount of -1 means "remove the limit".
export function planLimitChange(current, requested, now, profile) {
  if (requested !== null && (!Number.isInteger(requested) || requested <= 0)) {
    throw new RuleError('BAD_LIMIT', 'Enter a limit above zero, or remove the limit.');
  }
  const has = current && current.amount != null;
  if (!has) {
    if (requested === null) return { amount: null, pendingAmount: null, pendingAt: null, applies: 'now' };
    return { amount: requested, pendingAmount: null, pendingAt: null, applies: 'now' };
  }
  if (requested !== null && requested <= current.amount) {
    return { amount: requested, pendingAmount: null, pendingAt: null, applies: 'now' };
  }
  return {
    amount: current.amount,
    pendingAmount: requested === null ? -1 : requested,
    pendingAt: now + profile.limits.increaseCoolingOffMs,
    applies: 'later',
  };
}

// After the cooling-off period the player still has to confirm the higher limit themselves.
export function confirmLimitChange(current, now) {
  if (!current || current.pendingAmount == null) throw new RuleError('NO_PENDING', 'There is no limit change waiting.');
  if (now < current.pendingAt) throw new RuleError('COOLING_OFF', 'That change is still in its 24-hour cooling-off period.', { readyAt: current.pendingAt });
  return { amount: current.pendingAmount === -1 ? null : current.pendingAmount, pendingAmount: null, pendingAt: null, applies: 'now' };
}

// The reminder interval that applies to a player, in minutes. It is the one they chose for themselves,
// for as long as that interval is still on offer, and the profile's default until then. `choice` is null
// until the player chooses. The default is looked up here every time and is never stored against the
// player, so a default nobody chose cannot outlast a change to it.
export function reminderMinutes(choice, profile) {
  const { defaultMinutes, optionsMinutes } = profile.realityCheck;
  return optionsMinutes.includes(choice) ? choice : defaultMinutes;
}

// When the next reminder falls due: one interval after `answeredAt`, which is the start of the session
// until the player has answered a reminder, and their latest answer after that.
export function reminderDueAt(answeredAt, choice, profile) {
  return answeredAt + reminderMinutes(choice, profile) * MIN;
}

// A reminder that is due and has not been answered holds play. Returns null when nothing is waiting, or
// the reason no stake is taken. The server and the preview engine ask this before they take a stake on
// a new casino game or Crash round, or a new sports bet, so the hold does not depend on the page that
// shows the reminder. It is not asked for a round that is already open: a move in it, the extra stake a
// blackjack double needs, and leaving a Crash round all go ahead, and so does a withdrawal.
export function reminderHold(answeredAt, choice, now, profile) {
  const dueAt = reminderDueAt(answeredAt, choice, profile);
  if (now < dueAt) return null;
  return { code: 'REMINDER_DUE', message: 'A reminder is waiting for your answer. Nothing has been staked. Answer it, then try again.', dueAt };
}

export function pacingWaitMs(lastCycleAt, now, profile) {
  return Math.max(0, (lastCycleAt || 0) + profile.casino.minCycleMs - now);
}

// Is this account allowed to deposit or bet right now? Returns null if so, or the reason if not.
export function accountBlock(user, now, profile) {
  if (user.status === 'closed') return { code: 'ACCOUNT_CLOSED', message: 'This account is closed.' };
  if (user.excludedUntil) {
    if (now < user.excludedUntil) {
      return { code: 'SELF_EXCLUDED', message: 'You have excluded yourself from this account.', until: user.excludedUntil };
    }
    if (!user.returnRequestedAt) {
      return { code: 'EXCLUSION_ENDED', message: 'Your exclusion period has ended. Play stays off until you ask to return.' };
    }
    const ready = user.returnRequestedAt + profile.selfExclusion.returnCoolingOffMs;
    if (now < ready) return { code: 'RETURN_PENDING', message: 'Your request to return is in its 24-hour cooling-off period.', until: ready };
  }
  if (user.timeoutUntil && now < user.timeoutUntil) {
    return { code: 'TIME_OUT', message: 'You are taking a break from play.', until: user.timeoutUntil };
  }
  return null;
}

export function validEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
