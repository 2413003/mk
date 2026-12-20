// The ledger, the safer-gambling limits that guard it, and the cashier.

import { PERIOD_MS, planLimitChange, confirmLimitChange, accountBlock, reminderHold, HOUR } from '../../web/shared/rules.js';
import { fmt } from '../../web/shared/money.js';
import { AppError, newId, lockUser, mapUser } from '../lib/util.js';

// ---- Ledger -----------------------------------------------------------------------------------
// The only code allowed to change a balance. Always called inside a transaction that already holds
// the player's row lock, so two requests can never spend the same credit.
export function createLedger() {
  async function post(q, { userId, type, amount, contra, ref = null, memo = null, at }) {
    const [row] = await q('SELECT balance FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const after = row.balance + amount;
    if (after < 0) throw new AppError('NOT_ENOUGH', 'There is not enough in your balance for that.', { balance: row.balance });
    await q('UPDATE users SET balance = $2 WHERE id = $1', [userId, after]);
    await q(
      'INSERT INTO ledger (id, at, user_id, type, amount, balance_after, contra, ref, memo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [newId('l'), at, userId, type, amount, after, contra, ref, memo],
    );
    return after;
  }
  return { post };
}

// ---- Limits and breaks ----------------------------------------------------------------------------
export function createLimits({ db, clock, config, audit }) {
  const profile = config.profile;

  async function used(q, userId, kind, period, now) {
    const since = now - PERIOD_MS[period];
    if (kind === 'deposit') {
      const [r] = await q("SELECT COALESCE(SUM(amount), 0)::bigint AS v FROM ledger WHERE user_id = $1 AND type = 'deposit' AND at >= $2", [userId, since]);
      return r.v;
    }
    // Net loss: everything staked less everything returned or refunded in the window.
    const [r] = await q("SELECT COALESCE(SUM(-amount), 0)::bigint AS v FROM ledger WHERE user_id = $1 AND type IN ('stake','return','refund') AND at >= $2", [userId, since]);
    return Math.max(0, r.v);
  }

  async function rowsFor(q, userId) {
    return q('SELECT * FROM limits WHERE user_id = $1', [userId]);
  }

  async function view(userId) {
    const now = clock.now();
    const rows = await rowsFor(db.query, userId);
    const out = {};
    for (const kind of profile.limits.kinds) {
      out[kind] = {};
      for (const period of profile.limits.periods) {
        const row = rows.find((r) => r.kind === kind && r.period === period);
        out[kind][period] = {
          amount: row?.amount ?? null,
          pendingAmount: row?.pending_amount ?? null,
          pendingAt: row?.pending_at ?? null,
          used: await used(db.query, userId, kind, period, now),
        };
      }
    }
    return out;
  }

  async function write(q, userId, kind, period, next, now) {
    await q(
      `INSERT INTO limits (user_id, kind, period, amount, pending_amount, pending_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (user_id, kind, period) DO UPDATE SET amount = $4, pending_amount = $5, pending_at = $6, updated_at = $7`,
      [userId, kind, period, next.amount, next.pendingAmount, next.pendingAt, now],
    );
  }

  function checkKey(kind, period) {
    if (!profile.limits.kinds.includes(kind) || !profile.limits.periods.includes(period)) {
      throw new AppError('BAD_LIMIT', 'That is not a limit we offer.');
    }
  }

  async function set(userId, { kind, period, amount }, ctx) {
    checkKey(kind, period);
    const now = clock.now();
    const next = await db.tx(async (q) => {
      const [row] = await q('SELECT * FROM limits WHERE user_id = $1 AND kind = $2 AND period = $3 FOR UPDATE', [userId, kind, period]);
      const current = row ? { amount: row.amount, pendingAmount: row.pending_amount, pendingAt: row.pending_at } : null;
      const plan = planLimitChange(current, amount ?? null, now, profile);
      await write(q, userId, kind, period, plan, now);
      await q('UPDATE users SET limit_prompt_done = 1 WHERE id = $1', [userId]);
      return plan;
    });
    await audit(userId, 'limit.set', userId, { kind, period, amount: amount ?? null, applies: next.applies }, ctx?.ip);
    return next;
  }

  async function confirm(userId, { kind, period }, ctx) {
    checkKey(kind, period);
    const now = clock.now();
    const next = await db.tx(async (q) => {
      const [row] = await q('SELECT * FROM limits WHERE user_id = $1 AND kind = $2 AND period = $3 FOR UPDATE', [userId, kind, period]);
      const plan = confirmLimitChange(row ? { amount: row.amount, pendingAmount: row.pending_amount, pendingAt: row.pending_at } : null, now);
      await write(q, userId, kind, period, plan, now);
      return plan;
    });
    await audit(userId, 'limit.confirm', userId, { kind, period, amount: next.amount }, ctx?.ip);
    return next;
  }

  async function cancelPending(userId, { kind, period }) {
    checkKey(kind, period);
    await db.query('UPDATE limits SET pending_amount = NULL, pending_at = NULL WHERE user_id = $1 AND kind = $2 AND period = $3', [userId, kind, period]);
  }

  // The player says, before their first deposit, that they do not want a limit.
  async function declineLimit(userId, ctx) {
    await db.query('UPDATE users SET limit_prompt_done = 1 WHERE id = $1', [userId]);
    await audit(userId, 'limit.declined', userId, {}, ctx?.ip);
  }

  async function assertDeposit(q, user, amount, now) {
    for (const row of await rowsFor(q, user.id)) {
      if (row.kind !== 'deposit' || row.amount == null) continue;
      const sofar = await used(q, user.id, 'deposit', row.period, now);
      if (sofar + amount > row.amount) {
        const room = Math.max(0, row.amount - sofar);
        throw new AppError('DEPOSIT_LIMIT', `That would pass your deposit limit for the ${row.period}. You can add up to ${fmt(room)} more.`, { status: 403, period: row.period, room });
      }
    }
  }

  async function assertStake(q, user, stake, now) {
    for (const row of await rowsFor(q, user.id)) {
      if (row.kind !== 'loss' || row.amount == null) continue;
      const sofar = await used(q, user.id, 'loss', row.period, now);
      if (sofar + stake > row.amount) {
        const room = Math.max(0, row.amount - sofar);
        throw new AppError('LOSS_LIMIT', `That stake could take you past your loss limit for the ${row.period}. You have ${fmt(room)} of it left.`, { status: 403, period: row.period, room });
      }
    }
  }

  // Everything a bet must pass before any money moves: account state, identity, and loss limits.
  function assertCanPlay(user, now) {
    const block = accountBlock(user, now, profile);
    if (block) throw new AppError(block.code, block.message, { status: 403, until: block.until });
    if (profile.verifyBeforePlay && user.kycStatus !== 'verified') {
      throw new AppError('VERIFY_FIRST', 'Confirm your age and identity before you play.', { status: 403 });
    }
  }

  // A reminder that is due holds play until the player answers it (reminderHold in rules.js). Asked
  // inside the transaction of every stake on a new casino game or Crash round and every new sports bet,
  // so the hold is kept here and not only by the page that shows the reminder. The reminder belongs to
  // the session the request came in on: it is timed from that session's start, or from the last answer
  // given in it. It is not asked for a move in a round already open (casino.act), for leaving a Crash
  // round, or for a withdrawal.
  async function assertReminderAnswered(q, user, sessionId, now) {
    const [row] = await q('SELECT reality_at FROM sessions WHERE id = $1', [sessionId]);
    if (!row) throw new AppError('NOT_SIGNED_IN', 'Sign in to continue.', { status: 401 }); // the session ended while the request was on its way
    const hold = reminderHold(row.reality_at, user.reminderChoice, now, profile);
    if (hold) throw new AppError(hold.code, hold.message, { status: 409, dueAt: hold.dueAt });
  }

  async function takeBreak(userId, { hours }, ctx) {
    if (!profile.timeOut.optionsHours.includes(hours)) throw new AppError('BAD_BREAK', 'Choose one of the break lengths offered.');
    const until = clock.now() + hours * HOUR;
    await db.query('UPDATE users SET timeout_until = GREATEST(COALESCE(timeout_until, 0), $2) WHERE id = $1', [userId, until]);
    await audit(userId, 'break.start', userId, { hours }, ctx?.ip);
    return { until };
  }

  async function selfExclude(userId, { months }, ctx) {
    if (!profile.selfExclusion.optionsMonths.includes(months)) throw new AppError('BAD_EXCLUSION', 'Choose one of the exclusion periods offered.');
    const until = clock.now() + months * 30 * 24 * HOUR;
    await db.tx(async (q) => {
      await q('UPDATE users SET excluded_until = GREATEST(COALESCE(excluded_until, 0), $2), return_requested_at = NULL, marketing = $3 WHERE id = $1', [userId, until, '{}']);
      await q('DELETE FROM sessions WHERE user_id = $1', [userId]);
    });
    await audit(userId, 'exclusion.start', userId, { months }, ctx?.ip);
    return { until };
  }

  async function requestReturn(userId, ctx) {
    const now = clock.now();
    const [row] = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
    const user = mapUser(row);
    if (!user.excludedUntil || now < user.excludedUntil) throw new AppError('STILL_EXCLUDED', 'Your exclusion period has not ended yet.', { status: 403 });
    if (!user.returnRequestedAt) {
      await db.query('UPDATE users SET return_requested_at = $2 WHERE id = $1', [userId, now]);
      await audit(userId, 'exclusion.return-requested', userId, {}, ctx?.ip);
    }
    return { readyAt: (user.returnRequestedAt || now) + profile.selfExclusion.returnCoolingOffMs };
  }

  // The player's own choice of reminder interval. Until they make one, the profile's default applies:
  // see reminderMinutes() in rules.js. The change goes in the audit trail, like a break or a limit.
  async function setRealityCheck(userId, input, ctx) {
    const minutes = input?.minutes;
    if (!profile.realityCheck.optionsMinutes.includes(minutes)) throw new AppError('BAD_REMINDER', 'Choose one of the reminder intervals offered.');
    await db.query('UPDATE users SET reminder_minutes = $2 WHERE id = $1', [userId, minutes]);
    await audit(userId, 'reminder.set', userId, { minutes }, ctx?.ip);
    return { minutes };
  }

  async function ackRealityCheck(sessionId) {
    await db.query('UPDATE sessions SET reality_at = $2 WHERE id = $1', [sessionId, clock.now()]);
  }

  async function setMarketing(userId, prefs, ctx) {
    const clean = {};
    for (const channel of profile.marketing.channels) {
      clean[channel] = {};
      for (const product of profile.marketing.products) clean[channel][product] = prefs?.[channel]?.[product] === true;
    }
    await db.query('UPDATE users SET marketing = $2 WHERE id = $1', [userId, JSON.stringify(clean)]);
    await audit(userId, 'marketing.set', userId, clean, ctx?.ip);
    return clean;
  }

  return { view, set, confirm, cancelPending, declineLimit, assertDeposit, assertStake, assertCanPlay, assertReminderAnswered, takeBreak, selfExclude, requestReturn, setRealityCheck, ackRealityCheck, setMarketing, used };
}

// ---- Cashier -----------------------------------------------------------------------------------
export function createCashier({ db, clock, config, ledger, limits, providers, audit }) {
  const profile = config.profile;
  const { minDeposit, maxDeposit, minWithdrawal } = config.cashier;

  async function deposit(userId, { amount }, ctx) {
    if (!Number.isInteger(amount) || amount < minDeposit || amount > maxDeposit) {
      throw new AppError('BAD_AMOUNT', `Deposits are between ${fmt(minDeposit)} and ${fmt(maxDeposit)}.`);
    }
    const now = clock.now();
    const out = await db.tx(async (q) => {
      const user = await lockUser(q, userId);
      limits.assertCanPlay(user, now);
      if (profile.limits.promptBeforeFirstDeposit && !user.limitPromptDone) {
        throw new AppError('SET_LIMIT_FIRST', 'Before your first deposit, set a deposit limit or tell us you do not want one.', { status: 409 });
      }
      await limits.assertDeposit(q, user, amount, now);
      const charge = await providers.payments.charge({ user, amount });
      if (!charge.ok) throw new AppError('PAYMENT_FAILED', charge.reason || 'The payment did not go through.');
      const id = newId('p');
      const balance = await ledger.post(q, { userId, type: 'deposit', amount, contra: 'house:cashier', ref: id, memo: providers.payments.live ? 'Deposit' : 'Demo credits added', at: now });
      await q('INSERT INTO payments (id, user_id, kind, amount, status, provider, provider_ref, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, userId, 'deposit', amount, 'completed', providers.payments.name, charge.ref, now]);

      // Net deposits over the review window: flag the account for a financial-vulnerability check.
      const since = now - profile.netDepositReview.windowMs;
      const [net] = await q("SELECT COALESCE(SUM(amount), 0)::bigint AS v FROM ledger WHERE user_id = $1 AND type IN ('deposit','withdrawal') AND at >= $2", [userId, since]);
      let flagged = false;
      if (net.v > profile.netDepositReview.threshold && !user.flags.includes('net-deposit-review')) {
        await q('UPDATE users SET flags = $2 WHERE id = $1', [userId, JSON.stringify([...user.flags, 'net-deposit-review'])]);
        flagged = true;
      }
      return { id, balance, flagged };
    });
    await audit(userId, 'deposit', out.id, { amount }, ctx?.ip);
    if (out.flagged) await audit('system', 'flag.net-deposit-review', userId, { threshold: profile.netDepositReview.threshold }, null);
    return { id: out.id, balance: out.balance };
  }

  async function withdraw(userId, { amount }, ctx) {
    if (!Number.isInteger(amount) || amount < minWithdrawal) throw new AppError('BAD_AMOUNT', `The smallest withdrawal is ${fmt(minWithdrawal)}.`);
    const now = clock.now();
    const out = await db.tx(async (q) => {
      const user = await lockUser(q, userId);
      if (user.status === 'closed') throw new AppError('ACCOUNT_CLOSED', 'This account is closed.', { status: 403 });
      // Withdrawals stay open during breaks and exclusions: a player can always take their money out.
      const id = newId('p');
      const balance = await ledger.post(q, { userId, type: 'withdrawal', amount: -amount, contra: 'house:cashier', ref: id, memo: providers.payments.live ? 'Withdrawal' : 'Demo credits removed', at: now });
      const paid = await providers.payments.payout({ user, amount });
      if (!paid.ok) throw new AppError('PAYMENT_FAILED', paid.reason || 'The withdrawal could not be sent.');
      // Once requested, a withdrawal is final: there is no way to cancel it back into play.
      await q('INSERT INTO payments (id, user_id, kind, amount, status, provider, provider_ref, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, userId, 'withdrawal', amount, 'completed', providers.payments.name, paid.ref, now]);
      return { id, balance };
    });
    await audit(userId, 'withdrawal', out.id, { amount }, ctx?.ip);
    return out;
  }

  async function history(userId) {
    return db.query('SELECT id, kind, amount, status, created_at AS "createdAt" FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [userId]);
  }

  async function statement(userId, { before } = {}) {
    return db.query(
      'SELECT id, at, type, amount, balance_after AS "balanceAfter", memo, ref FROM ledger WHERE user_id = $1 AND at < $2 ORDER BY at DESC, id DESC LIMIT 50',
      [userId, before || Number.MAX_SAFE_INTEGER],
    );
  }

  return { deposit, withdraw, history, statement };
}
