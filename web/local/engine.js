// The preview engine. In preview mode there is no server, so this file answers the same calls the
// server would, from inside the page, for a single built-in player. It reuses the shared game maths,
// rules and sports model, so results, limits and pacing behave as they do on the server build.
// State lives in memory and, where the browser allows, in this device's local storage.

import { makeRng, commit, randomHex, buildChain, crashPointE2 } from '../shared/fair.js';
import { GAMES, GAME_ORDER, CRASH, configFor, settleInstant, checkStake, roundPayout, payoutOf, crashMultiplierE2, crashDurationMs, gameMeta, GameError } from '../shared/games.js';
import { profileFor, PERIOD_MS, planLimitChange, confirmLimitChange, pacingWaitMs, accountBlock, reminderMinutes, reminderDueAt, reminderHold, HOUR, DAY, RuleError } from '../shared/rules.js';
import { DEMO_CURRENCY, fmt } from '../shared/money.js';
import { prng, createBoard, advanceBoard, publicEvent, legState, quoteLeg, settleLeg, combinedPriceE3, potentialReturn, scoreLine, SLIP_RULES, SPORTS } from '../shared/sportsmodel.js';
import { ApiError } from '../app/api.js';

const KEY = 'cf:preview:v1';
const SALT = 'counterfoil-crash-v1';
const TIMING = { bettingMs: 8000, cooldownMs: 4000 };
const CASHIER = { minDeposit: 500, maxDeposit: 100000, minWithdrawal: 100 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => JSON.parse(JSON.stringify(v ?? {}));
const newId = (p) => `${p}_${Date.now().toString(36)}${randomHex(5)}`;
const fail = (code, message, extra) => { throw new ApiError({ code, message, ...extra }); };

function freshState() {
  const t = Date.now();
  const serverSeed = randomHex(32);
  return {
    v: 1,
    user: {
      id: 'u_preview', email: 'preview@counterfoil.example', displayName: 'Preview player', role: 'admin', kycStatus: 'verified', status: 'active',
      timeoutUntil: null, excludedUntil: null, returnRequestedAt: null, limitPromptDone: true, reminderChoice: null, marketing: {}, flags: [],
      balance: 50000, lastCycleAt: 0, createdAt: t,
    },
    posted: 50000,
    ledger: [{ id: newId('l'), at: t, type: 'deposit', amount: 50000, balanceAfter: 50000, contra: 'house:cashier', ref: null, memo: 'Demo credits added' }],
    limits: { 'deposit:week': { amount: 100000, pendingAmount: null, pendingAt: null } },
    seed: { serverSeed, hash: commit(serverSeed), clientSeed: randomHex(8), nonce: 0 },
    oldSeeds: [],
    bets: [],
    open: null,
    crashBets: [],
    crashNext: 1,
    crashHistory: [],
    sportsBets: [],
    audit: [],
    overrides: {},
  };
}

function restore(saved) {
  let data = saved && saved.v === 1 ? saved : null;
  if (!data) {
    try { const raw = localStorage.getItem(KEY); data = raw ? JSON.parse(raw) : null; } catch { data = null; }
  }
  if (!data || data.v !== 1 || !data.user || !data.seed) return freshState();
  // A player stored before 19 Dec 2026 carries `realityMinutes`, filled in with the default of the day
  // (60), so a choice could not be told from a default. It is not carried over: the player is on the
  // profile's default, the shortest interval on offer, until they choose. The server's schema does the same.
  const { realityMinutes, ...user } = data.user;
  return { ...freshState(), ...data, user: { reminderChoice: null, ...user } };
}

export function createLocalApi(saved) {
  const S = restore(saved);
  const profile = structuredClone(profileFor('GB'));
  const listeners = new Set();
  const emit = (msg) => { for (const l of [...listeners]) l(clone(msg)); };
  const openedAt = Date.now();
  const session = { startedAt: openedAt, staked: 0, returned: 0, realityAt: openedAt }; // the first reminder is timed from the start of the session
  const cfgOf = (id) => configFor(id, S.overrides);
  const now = () => Date.now();

  let saveTimer = 0;
  const snapshot = () => clone({ ...S, ledger: S.ledger.slice(0, 300), bets: S.bets.slice(0, 80), crashBets: S.crashBets.slice(0, 40), sportsBets: S.sportsBets.slice(0, 40), audit: S.audit.slice(0, 80), oldSeeds: S.oldSeeds.slice(0, 10) });
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(snapshot())); } catch { /* storage is optional */ } }, 250);
  };
  const audit = (action, detail = {}) => { S.audit.unshift({ id: newId('a'), at: now(), actor: S.user.id, action, target: S.user.id, detail }); };

  // ---- money ----
  function post(type, amount, contra, ref, memo) {
    const after = S.user.balance + amount;
    if (after < 0) fail('NOT_ENOUGH', 'There is not enough in your balance for that.', { balance: S.user.balance });
    S.user.balance = after;
    S.posted += amount;
    S.ledger.unshift({ id: newId('l'), at: now(), type, amount, balanceAfter: after, contra, ref: ref || null, memo: memo || null });
    return after;
  }
  const used = (kind, period) => {
    const rows = S.ledger.filter((l) => l.at >= now() - PERIOD_MS[period]);
    if (kind === 'deposit') return rows.filter((l) => l.type === 'deposit').reduce((s, l) => s + l.amount, 0);
    return Math.max(0, rows.filter((l) => ['stake', 'return', 'refund'].includes(l.type)).reduce((s, l) => s - l.amount, 0));
  };
  const limitOf = (kind, period) => S.limits[`${kind}:${period}`] || null;
  function limitsView() {
    const out = {};
    for (const kind of profile.limits.kinds) {
      out[kind] = {};
      for (const period of profile.limits.periods) {
        const row = limitOf(kind, period);
        out[kind][period] = { amount: row?.amount ?? null, pendingAmount: row?.pendingAmount ?? null, pendingAt: row?.pendingAt ?? null, used: used(kind, period) };
      }
    }
    return out;
  }
  function assertCanPlay() {
    const block = accountBlock(S.user, now(), profile);
    if (block) fail(block.code, block.message, { until: block.until });
    if (S.user.kycStatus !== 'verified') fail('VERIFY_FIRST', 'Confirm your age and identity before you play.');
  }
  function assertStake(stake) {
    for (const period of profile.limits.periods) {
      const row = limitOf('loss', period);
      if (!row || row.amount == null) continue;
      const sofar = used('loss', period);
      if (sofar + stake > row.amount) fail('LOSS_LIMIT', `That stake could take you past your loss limit for the ${period}. You have ${fmt(Math.max(0, row.amount - sofar))} of it left.`, { period, room: Math.max(0, row.amount - sofar) });
    }
  }
  // A reminder that is due holds play until it is answered, as on the server (reminderHold in rules.js):
  // no stake on a new casino game or Crash round and no new sports bet. A round already open is not held.
  function assertReminderAnswered() {
    const hold = reminderHold(session.realityAt, S.user.reminderChoice, now(), profile);
    if (hold) fail(hold.code, hold.message, { dueAt: hold.dueAt });
  }
  function admit(stake) {
    assertCanPlay();
    assertReminderAnswered();
    const wait = pacingWaitMs(S.user.lastCycleAt, now(), profile);
    if (wait > 0) fail('TOO_SOON', 'The next game can start in a moment.', { waitMs: wait });
    if (S.open) fail('ROUND_OPEN', `Finish your open ${GAMES[S.open.game].name} round first.`, { game: S.open.game });
    if (crash.myBet?.status === 'open') fail('ROUND_OPEN', 'You have a bet on the current Crash round. Wait for it to finish first.', { game: 'crash' });
    assertStake(stake);
  }
  const requireGame = (id, kind) => {
    const game = GAMES[id];
    if (!game || game.kind !== kind) fail('UNKNOWN_GAME', 'There is no game by that name.');
    const cfg = cfgOf(id);
    if (!cfg.enabled) fail('GAME_OFF', `${game.name} is switched off at the moment.`);
    return { game, cfg };
  };

  const publicUser = () => {
    const u = S.user;
    return {
      id: u.id, email: u.email, displayName: u.displayName, role: u.role, kycStatus: u.kycStatus, balance: u.balance, limitPromptDone: u.limitPromptDone,
      realityMinutes: reminderMinutes(u.reminderChoice, profile), marketing: u.marketing, lastCycleAt: u.lastCycleAt, block: accountBlock(u, now(), profile), createdAt: u.createdAt,
    };
  };
  const me = () => ({
    user: publicUser(),
    session: { startedAt: session.startedAt, staked: session.staked, returned: session.returned, net: session.returned - session.staked, realityDueAt: reminderDueAt(session.realityAt, S.user.reminderChoice, profile) },
    now: now(),
  });
  const config = () => ({
    brand: { name: 'Counterfoil' }, demo: true, currency: DEMO_CURRENCY, licence: null, profile,
    games: Object.fromEntries(GAME_ORDER.map((id) => [id, cfgOf(id)])), crash: TIMING, cashier: CASHIER, mode: 'preview',
  });

  // ---- casino rounds ----
  function roundView(row, state) {
    const game = GAMES[row.game], cfg = cfgOf(row.game);
    return {
      id: row.id, game: row.game, baseStake: row.baseStake, stake: row.stake, status: state.done ? 'settled' : 'open',
      payout: state.done ? roundPayout(state, row.baseStake, cfg) : 0,
      cashValue: state.done ? 0 : Math.min(cfg.maxPayout, payoutOf(row.baseStake, state.multE4)),
      actions: game.actions(state), state: game.view(state, cfg), createdAt: row.createdAt,
    };
  }
  function settleRound(row, state) {
    const game = GAMES[row.game], cfg = cfgOf(row.game);
    const payout = roundPayout(state, row.baseStake, cfg);
    if (payout > 0) post('return', payout, 'house:casino', row.id, game.name);
    session.returned += payout;
    S.bets.unshift({ ...row, payout, multE4: state.multE4, status: 'settled', result: game.view(state, cfg), settledAt: now() });
    S.open = null;
  }
  const seedOf = (bet) => (bet.seedHash === S.seed.hash ? { ...S.seed, active: true } : S.oldSeeds.find((s) => s.hash === bet.seedHash));

  // ---- crash ----
  const crash = { chain: null, index: 0, round: null, myBet: null };
  const publicRound = () => {
    const r = crash.round;
    if (!r) return null;
    const ended = r.phase === 'ended';
    return { id: r.id, phase: r.phase, hash: r.hash, bettingEndsAt: r.bettingEndsAt, startedAt: r.startedAt, endedAt: r.endedAt, crashE2: ended ? r.crashE2 : null, seed: ended ? r.seed : null, players: crash.myBet && crash.myBet.roundId === r.id ? 1 : 0, now: now() };
  };
  const announce = () => emit({ type: 'crash', round: publicRound(), history: S.crashHistory.slice(0, 12) });
  const crashBetView = (b) => ({ id: b.id, roundId: b.roundId, stake: b.stake, autoE2: b.autoE2, cashedE2: b.cashedE2 ?? null, payout: b.payout ?? 0, status: b.status });
  function settleCrash(e2) {
    const b = crash.myBet;
    const payout = Math.min(cfgOf('crash').maxPayout, Math.floor((b.stake * e2) / 100));
    const balance = post('return', payout, 'house:crash', b.id, 'Crash');
    session.returned += payout;
    Object.assign(b, { status: 'won', cashedE2: e2, payout });
    S.crashBets.unshift({ ...crashBetView(b), createdAt: b.createdAt });
    save();
    emit({ type: 'crash-settled', bet: crashBetView(b), balance });
    return { bet: crashBetView(b), balance };
  }
  function crashStep() {
    const t = now();
    const r = crash.round;
    if (!r || (r.phase === 'ended' && t >= r.endedAt + TIMING.cooldownMs)) {
      if (!crash.chain || crash.index >= 400) { crash.chain = buildChain(randomHex(32), 400); crash.index = 0; S.crashHistory = []; }
      const seed = crash.chain[400 - 1 - crash.index];
      crash.index += 1;
      crash.round = { id: S.crashNext++, phase: 'betting', seed, hash: commit(seed), crashE2: crashPointE2(seed, SALT, cfgOf('crash').edgeBp, CRASH.capE2), bettingEndsAt: t + TIMING.bettingMs, startedAt: null, endsAt: null, endedAt: null };
      crash.myBet = null;
      announce();
    } else if (r.phase === 'betting' && t >= r.bettingEndsAt) {
      r.phase = 'running'; r.startedAt = t; r.endsAt = t + crashDurationMs(r.crashE2);
      announce();
    } else if (r.phase === 'running') {
      const e2 = Math.min(crashMultiplierE2(t - r.startedAt), r.crashE2);
      const b = crash.myBet;
      if (b?.status === 'open' && b.exitE2 && b.exitE2 <= e2 && b.exitE2 <= r.crashE2) settleCrash(b.exitE2);
      if (t >= r.endsAt) {
        if (b?.status === 'open') {
          if (b.exitE2 && b.exitE2 <= r.crashE2) settleCrash(b.exitE2);
          else { b.status = 'lost'; S.crashBets.unshift({ ...crashBetView(b), createdAt: b.createdAt }); emit({ type: 'crash-settled', bet: crashBetView(b) }); }
        }
        r.phase = 'ended'; r.endedAt = t;
        S.crashHistory.unshift({ id: r.id, crashE2: r.crashE2, seed: r.seed, hash: r.hash });
        S.crashHistory = S.crashHistory.slice(0, 20);
        save();
        announce();
      }
    }
  }

  // ---- sports ----
  const rand = prng((Math.random() * 2 ** 32) >>> 0);
  const board = createBoard(rand, now());
  function finishSportsBet(bet) {
    const legs = bet.legs;
    if (legs.some((l) => l.status === 'lost')) { bet.status = 'lost'; bet.payout = 0; }
    else if (legs.every((l) => l.status !== 'open')) {
      if (legs.every((l) => l.status === 'void')) { bet.status = 'void'; bet.payout = bet.stake; }
      else { bet.status = 'won'; bet.payout = potentialReturn(bet.stake, combinedPriceE3(legs)); }
    }
    if (bet.status === 'open') return;
    bet.settledAt = now();
    let balance = null;
    if (bet.payout > 0) { balance = post(bet.status === 'void' ? 'refund' : 'return', bet.payout, 'house:sports', bet.id, bet.status === 'void' ? 'Bet void' : 'Bet won'); session.returned += bet.payout; }
    emit({ type: 'bet-settled', bet: { id: bet.id, status: bet.status, payout: bet.payout, stake: bet.stake }, balance });
  }
  for (const bet of S.sportsBets) {
    if (bet.status !== 'open') continue; // bets left open by an earlier visit: their events are gone
    for (const leg of bet.legs) if (leg.status === 'open') { leg.status = 'void'; leg.final = 'Event abandoned'; }
    finishSportsBet(bet);
  }
  function sportsTick() {
    const { changed, finished, removed } = advanceBoard(board, rand, now());
    for (const ev of finished) {
      for (const bet of S.sportsBets) {
        if (bet.status !== 'open') continue;
        let touched = false;
        for (const leg of bet.legs) if (leg.eventId === ev.id && leg.status === 'open') { leg.status = settleLeg(ev, leg); leg.final = scoreLine(ev); touched = true; }
        if (touched) finishSportsBet(bet);
      }
    }
    if (finished.length) save();
    const events = changed.map((id) => board.events.find((e) => e.id === id)).filter(Boolean).map(publicEvent);
    if (events.length || removed.length) emit({ type: 'sports', events, removed });
  }

  // ---- the calls ----
  const ops = {
    'auth.me': () => ({ ...me(), config: config() }),
    'auth.signout': () => ({}),
    'identity.verify': () => ({ status: 'verified', ...me() }),

    'cashier.deposit': ({ amount }) => {
      if (!Number.isInteger(amount) || amount < CASHIER.minDeposit || amount > CASHIER.maxDeposit) fail('BAD_AMOUNT', `Deposits are between ${fmt(CASHIER.minDeposit)} and ${fmt(CASHIER.maxDeposit)}.`);
      assertCanPlay();
      if (!S.user.limitPromptDone) fail('SET_LIMIT_FIRST', 'Before your first deposit, set a deposit limit or tell us you do not want one.');
      for (const period of profile.limits.periods) {
        const row = limitOf('deposit', period);
        if (!row || row.amount == null) continue;
        const sofar = used('deposit', period);
        if (sofar + amount > row.amount) fail('DEPOSIT_LIMIT', `That would pass your deposit limit for the ${period}. You can add up to ${fmt(Math.max(0, row.amount - sofar))} more.`, { period, room: Math.max(0, row.amount - sofar) });
      }
      const pid = newId('p');
      const balance = post('deposit', amount, 'house:cashier', pid, 'Demo credits added');
      const net = S.ledger.filter((l) => l.at >= now() - profile.netDepositReview.windowMs && (l.type === 'deposit' || l.type === 'withdrawal')).reduce((s, l) => s + l.amount, 0);
      if (net > profile.netDepositReview.threshold && !S.user.flags.includes('net-deposit-review')) { S.user.flags.push('net-deposit-review'); audit('flag.net-deposit-review', { threshold: profile.netDepositReview.threshold }); }
      audit('deposit', { amount });
      return { id: pid, balance };
    },
    'cashier.withdraw': ({ amount }) => {
      if (!Number.isInteger(amount) || amount < CASHIER.minWithdrawal) fail('BAD_AMOUNT', `The smallest withdrawal is ${fmt(CASHIER.minWithdrawal)}.`);
      const pid = newId('p');
      const balance = post('withdrawal', -amount, 'house:cashier', pid, 'Demo credits removed');
      audit('withdrawal', { amount });
      return { id: pid, balance };
    },
    'cashier.statement': () => S.ledger.slice(0, 50),
    'cashier.history': () => S.ledger.filter((l) => l.type === 'deposit' || l.type === 'withdrawal').slice(0, 30).map((l) => ({ id: l.id, kind: l.type, amount: Math.abs(l.amount), status: 'completed', createdAt: l.at })),

    'limits.view': () => ({ limits: limitsView(), ...me() }),
    'limits.set': ({ kind, period, amount }) => {
      if (!profile.limits.kinds.includes(kind) || !profile.limits.periods.includes(period)) fail('BAD_LIMIT', 'That is not a limit we offer.');
      const plan = planLimitChange(limitOf(kind, period), amount ?? null, now(), profile);
      S.limits[`${kind}:${period}`] = { amount: plan.amount, pendingAmount: plan.pendingAmount, pendingAt: plan.pendingAt };
      S.user.limitPromptDone = true;
      audit('limit.set', { kind, period, amount: amount ?? null, applies: plan.applies });
      return { change: plan, limits: limitsView() };
    },
    'limits.confirm': ({ kind, period }) => {
      const plan = confirmLimitChange(limitOf(kind, period), now());
      S.limits[`${kind}:${period}`] = { amount: plan.amount, pendingAmount: null, pendingAt: null };
      audit('limit.confirm', { kind, period, amount: plan.amount });
      return { change: plan, limits: limitsView() };
    },
    'limits.cancel': ({ kind, period }) => {
      const row = limitOf(kind, period);
      if (row) { row.pendingAmount = null; row.pendingAt = null; }
      return { limits: limitsView() };
    },
    'limits.decline': () => { S.user.limitPromptDone = true; audit('limit.declined'); return me(); },
    'limits.break': ({ hours }) => {
      if (!profile.timeOut.optionsHours.includes(hours)) fail('BAD_BREAK', 'Choose one of the break lengths offered.');
      S.user.timeoutUntil = Math.max(S.user.timeoutUntil || 0, now() + hours * HOUR);
      audit('break.start', { hours });
      return { until: S.user.timeoutUntil, ...me() };
    },
    'limits.exclude': ({ months }) => {
      if (!profile.selfExclusion.optionsMonths.includes(months)) fail('BAD_EXCLUSION', 'Choose one of the exclusion periods offered.');
      S.user.excludedUntil = Math.max(S.user.excludedUntil || 0, now() + months * 30 * DAY);
      S.user.returnRequestedAt = null;
      S.user.marketing = {};
      audit('exclusion.start', { months });
      return { until: S.user.excludedUntil };
    },
    'limits.return': () => {
      if (!S.user.excludedUntil || now() < S.user.excludedUntil) fail('STILL_EXCLUDED', 'Your exclusion period has not ended yet.');
      if (!S.user.returnRequestedAt) S.user.returnRequestedAt = now();
      return { readyAt: S.user.returnRequestedAt + profile.selfExclusion.returnCoolingOffMs, ...me() };
    },
    'limits.reminder': ({ minutes }) => {
      if (!profile.realityCheck.optionsMinutes.includes(minutes)) fail('BAD_REMINDER', 'Choose one of the reminder intervals offered.');
      S.user.reminderChoice = minutes;
      audit('reminder.set', { minutes });
      return { minutes, ...me() };
    },
    'limits.acknowledge': () => { session.realityAt = now(); return me(); },
    'limits.marketing': ({ prefs }) => {
      const cleaned = {};
      for (const ch of profile.marketing.channels) { cleaned[ch] = {}; for (const p of profile.marketing.products) cleaned[ch][p] = prefs?.[ch]?.[p] === true; }
      S.user.marketing = cleaned;
      return { marketing: cleaned };
    },

    'fair.view': () => ({
      current: { hash: S.seed.hash, clientSeed: S.seed.clientSeed, nonce: S.seed.nonce },
      previous: S.oldSeeds.map((s) => ({ serverSeed: s.serverSeed, hash: s.hash, clientSeed: s.clientSeed, bets: s.nonce, revealedAt: s.revealedAt })),
    }),
    'fair.rotate': ({ clientSeed }) => {
      const chosen = clientSeed === undefined ? undefined : String(clientSeed).trim();
      if (chosen !== undefined && !/^[\w-]{1,64}$/.test(chosen)) fail('BAD_SEED', 'A client seed is 1 to 64 letters, digits, dashes or underscores.');
      if (S.open) fail('ROUND_OPEN', 'Finish your open round before changing seeds.');
      S.oldSeeds.unshift({ ...S.seed, revealedAt: now() });
      const serverSeed = randomHex(32);
      S.seed = { serverSeed, hash: commit(serverSeed), clientSeed: chosen ?? S.oldSeeds[0].clientSeed, nonce: 0 };
      return ops['fair.view']();
    },

    'casino.play': (input) => {
      const { game, cfg } = requireGame(input?.game, 'instant');
      const params = game.normalize(input.params);
      const stake = game.stakeOf ? game.stakeOf(params) : input.stake;
      checkStake(stake, cfg);
      admit(stake);
      const nonce = S.seed.nonce;
      const out = settleInstant(game.id, makeRng(S.seed.serverSeed, S.seed.clientSeed, nonce), input.params, stake, cfg);
      S.seed.nonce += 1;
      const id = newId('b');
      post('stake', -out.stake, 'house:casino', id, game.name);
      if (out.payout > 0) post('return', out.payout, 'house:casino', id, game.name);
      const t = now();
      const bet = { id, game: game.id, stake: out.stake, baseStake: out.stake, payout: out.payout, multE4: out.multE4, status: 'settled', params: out.params, result: out.result, nonce, seedHash: S.seed.hash, createdAt: t, settledAt: t };
      S.bets.unshift(bet);
      S.user.lastCycleAt = t;
      session.staked += out.stake; session.returned += out.payout;
      return { bet, balance: S.user.balance, nextAt: t + profile.casino.minCycleMs };
    },
    'casino.start': (input) => {
      const { game, cfg } = requireGame(input?.game, 'round');
      const params = game.normalize(input.params);
      const stake = input.stake;
      checkStake(stake, cfg);
      admit(stake);
      const nonce = S.seed.nonce;
      const state = game.start(makeRng(S.seed.serverSeed, S.seed.clientSeed, nonce), params, cfg);
      S.seed.nonce += 1;
      const t = now();
      const row = { id: newId('b'), game: game.id, baseStake: stake, stake, params, nonce, seedHash: S.seed.hash, createdAt: t };
      post('stake', -stake, 'house:casino', row.id, game.name);
      S.user.lastCycleAt = t;
      session.staked += stake;
      S.open = { ...row, state };
      const view = roundView(row, state);
      if (state.done) settleRound(row, state);
      return { round: view, balance: S.user.balance, nextAt: t + profile.casino.minCycleMs };
    },
    'casino.act': (input) => {
      const row = S.open;
      if (!row || row.id !== input?.roundId) fail(S.bets.some((b) => b.id === input?.roundId) ? 'ROUND_OVER' : 'NO_ROUND', 'That round is finished.');
      const game = GAMES[row.game], cfg = cfgOf(row.game);
      const state = row.state;
      const action = input.action && typeof input.action === 'object' ? input.action : {};
      const seed = seedOf(row);
      const at = makeRng(seed.serverSeed, seed.clientSeed, row.nonce);
      const extraUnits = game.extraStakeUnits ? game.extraStakeUnits(state, action) : 0;
      if (extraUnits > 0) {
        if (!game.actions(state).includes(action.type)) fail('BAD_ACTION', 'That move is not available now.');
        const extra = row.baseStake * extraUnits;
        assertCanPlay(); assertStake(extra); // the round is already open, so a waiting reminder does not hold a double
        post('stake', -extra, 'house:casino', row.id, `${game.name} (double)`);
        row.stake += extra; session.staked += extra;
      }
      game.act(state, action, at, cfg);
      if (!state.done && payoutOf(row.baseStake, state.multE4) >= cfg.maxPayout) { state.done = true; state.outcome = 'capped'; }
      const view = roundView(row, state);
      if (state.done) { const { state: _s, ...plain } = row; settleRound(plain, state); }
      return { round: view, balance: S.user.balance };
    },
    'casino.open': () => ({ round: S.open ? roundView(S.open, S.open.state) : null }),
    'casino.history': ({ game, limit = 20 } = {}) => S.bets.filter((b) => !game || b.game === game).slice(0, Math.min(100, limit)),
    'casino.bet': ({ id }) => {
      const bet = S.bets.find((b) => b.id === id);
      if (!bet) fail('NO_BET', 'That bet could not be found.');
      const seed = seedOf(bet);
      return { ...bet, fair: { hash: bet.seedHash, clientSeed: seed?.clientSeed, nonce: bet.nonce, serverSeed: seed && !seed.active ? seed.serverSeed : null } };
    },

    'crash.state': () => ({ round: publicRound(), myBet: crash.myBet && crash.round && crash.myBet.roundId === crash.round.id ? crashBetView(crash.myBet) : null, history: S.crashHistory.slice(0, 20), chainCommitment: crash.chain?.[400] || null, salt: SALT }),
    'crash.bet': (input) => {
      const cfg = cfgOf('crash');
      if (!cfg.enabled) fail('GAME_OFF', 'Crash is switched off at the moment.');
      const stake = input?.stake;
      checkStake(stake, cfg);
      const autoE2 = input?.autoE2 == null ? null : Number(input.autoE2);
      if (autoE2 !== null && (!Number.isInteger(autoE2) || autoE2 < CRASH.minAutoE2 || autoE2 > CRASH.capE2)) fail('BAD_AUTO', 'Set an automatic exit between 1.01× and 1,000×, or leave it empty.');
      const r = crash.round;
      if (!r || r.phase !== 'betting') fail('BETTING_CLOSED', 'Betting on this round has closed. Join the next one.');
      if (crash.myBet && crash.myBet.roundId === r.id) fail('ALREADY_IN', 'You already have a bet on this round.');
      assertCanPlay();
      assertReminderAnswered();
      const wait = pacingWaitMs(S.user.lastCycleAt, now(), profile);
      if (wait > 0) fail('TOO_SOON', 'The next game can start in a moment.', { waitMs: wait });
      if (S.open) fail('ROUND_OPEN', 'Finish your open round in another game first.', { game: S.open.game });
      assertStake(stake);
      const exit = Math.min(autoE2 ?? Infinity, Math.floor((cfg.maxPayout * 100) / stake));
      const bet = { id: newId('c'), roundId: r.id, stake, autoE2, exitE2: Number.isFinite(exit) ? exit : null, status: 'open', createdAt: now() };
      const balance = post('stake', -stake, 'house:crash', bet.id, 'Crash');
      S.user.lastCycleAt = now();
      session.staked += stake;
      crash.myBet = bet;
      announce();
      return { bet: crashBetView(bet), balance };
    },
    'crash.cashout': () => {
      const r = crash.round, b = crash.myBet;
      if (!r || r.phase !== 'running') fail('NOT_FLYING', 'There is no round in flight.');
      if (!b || b.status !== 'open') fail('NO_BET', 'You have no open bet on this round.');
      let e2 = crashMultiplierE2(now() - r.startedAt);
      if (now() >= r.endsAt || e2 >= r.crashE2) fail('TOO_LATE', 'The round stopped before your request arrived.');
      if (b.exitE2 && b.exitE2 <= e2) e2 = b.exitE2;
      return settleCrash(e2);
    },
    'crash.history': () => S.crashBets.slice(0, 20),

    'sports.board': () => {
      const order = { live: 0, scheduled: 1, finished: 2 };
      return { sports: SPORTS, events: [...board.events].sort((a, b) => order[a.status] - order[b.status] || a.startsAt - b.startsAt).map(publicEvent), rules: SLIP_RULES, simulated: true };
    },
    'sports.place': (input) => {
      const kind = input?.kind === 'acca' ? 'acca' : 'single';
      const legsIn = Array.isArray(input?.legs) ? input.legs : [];
      const stake = input?.stake;
      if (legsIn.length < 1) fail('EMPTY_SLIP', 'Add a selection to your slip first.');
      if (legsIn.length > SLIP_RULES.maxLegs) fail('TOO_MANY', `A slip takes up to ${SLIP_RULES.maxLegs} selections.`);
      if (!Number.isInteger(stake) || stake < SLIP_RULES.minStake || stake > SLIP_RULES.maxStake) fail('BAD_STAKE', `Stakes are between ${fmt(SLIP_RULES.minStake)} and ${fmt(SLIP_RULES.maxStake)}.`);
      if (kind === 'acca') {
        if (legsIn.length < 2) fail('NEEDS_TWO', 'An accumulator needs at least two selections.');
        if (new Set(legsIn.map((l) => l.eventId)).size !== legsIn.length) fail('SAME_EVENT', 'An accumulator can only hold one selection from each event.');
      }
      // A closed selection has to come off the slip. A paused one only has to wait: prices on its event
      // are paused for a moment, as after a goal, and nothing is struck on it until they are back.
      const states = legsIn.map((leg) => legState(board, leg));
      const where = (state) => states.map((s, i) => (s === state ? i : null)).filter((i) => i !== null);
      const closed = where('closed'), paused = where('paused');
      if (closed.length) fail('SELECTION_CLOSED', 'One of your selections is no longer available. Remove it and try again.', { closed });
      if (paused.length) fail('SELECTION_PAUSED', 'Prices are paused on one of your selections. Nothing has been placed. Try again when its price is back.', { paused });
      const quotes = legsIn.map((leg) => quoteLeg(board, leg));
      const lineMoved = quotes.some((q, i) => (q.line ?? null) !== (legsIn[i].line ?? null));
      const priceMoved = quotes.some((q, i) => q.priceE3 !== legsIn[i].priceE3);
      if (lineMoved || (priceMoved && !input?.acceptChanges)) fail('PRICE_CHANGED', lineMoved ? 'A line on your slip has moved. Check the new selection and confirm.' : 'Prices on your slip have moved. Check them and confirm.', { quotes });
      const legs = quotes.map((q) => ({ ...q, status: 'open' }));
      const groups = kind === 'acca' ? [legs] : legs.map((l) => [l]);
      const total = stake * groups.length;
      assertCanPlay(); assertReminderAnswered(); assertStake(total);
      if (S.user.balance < total) fail('NOT_ENOUGH', 'There is not enough in your balance for that.');
      const placed = groups.map((group) => {
        const id = newId('t');
        const priceE3 = combinedPriceE3(group);
        post('stake', -stake, 'house:sports', id, group.length > 1 ? `Accumulator (${group.length})` : group[0].eventName);
        const bet = { id, kind: group.length > 1 ? 'acca' : 'single', stake, priceE3, potential: potentialReturn(stake, priceE3), payout: 0, status: 'open', legs: clone(group), createdAt: now(), settledAt: null };
        S.sportsBets.unshift(bet);
        return bet;
      });
      session.staked += total;
      return { bets: placed, balance: S.user.balance };
    },
    'sports.bets': ({ limit = 30 } = {}) => S.sportsBets.slice(0, limit),

    // ---- operator desk, over this one player's data ----
    'operator.overview': () => {
      const windows = { today: now() - DAY, week: now() - 7 * DAY };
      const products = {};
      for (const [label, since] of Object.entries(windows)) {
        products[label] = ['casino', 'crash', 'sports'].map((product) => {
          const rows = S.ledger.filter((l) => l.at >= since && l.contra === `house:${product}`);
          const staked = rows.filter((l) => l.type === 'stake').reduce((s, l) => s - l.amount, 0);
          const returned = rows.filter((l) => l.type === 'return' || l.type === 'refund').reduce((s, l) => s + l.amount, 0);
          return { product, staked, returned, gross: staked - returned };
        });
      }
      const weekRows = S.ledger.filter((l) => l.at >= windows.week);
      const openSports = S.sportsBets.filter((b) => b.status === 'open');
      return {
        products,
        players: { total: 1, verified: 1, balances: S.user.balance, flagged: S.user.flags.length ? 1 : 0 },
        open: { casinoRounds: S.open ? 1 : 0, sportsBets: openSports.length, sportsLiability: openSports.reduce((s, b) => s + b.potential, 0) },
        cash: { deposits: weekRows.filter((l) => l.type === 'deposit').reduce((s, l) => s + l.amount, 0), withdrawals: weekRows.filter((l) => l.type === 'withdrawal').reduce((s, l) => s - l.amount, 0) },
        books: { ledgerTotal: S.posted, balancesTotal: S.user.balance, balanced: S.posted === S.user.balance, drifted: [] },
        at: now(),
      };
    },
    'operator.players': ({ q = '' } = {}) => {
      const u = S.user;
      const hit = !q || u.email.includes(q.toLowerCase()) || u.displayName.toLowerCase().includes(q.toLowerCase());
      return hit ? [{ id: u.id, email: u.email, displayName: u.displayName, kycStatus: u.kycStatus, status: u.status, balance: u.balance, flags: u.flags, timeoutUntil: u.timeoutUntil, excludedUntil: u.excludedUntil, createdAt: u.createdAt }] : [];
    },
    'operator.player': () => {
      const u = S.user;
      const limits = Object.entries(S.limits).map(([key, row]) => { const [kind, period] = key.split(':'); return { kind, period, ...row }; });
      return { id: u.id, email: u.email, displayName: u.displayName, dob: '1990-01-01', country: 'GB', kycStatus: u.kycStatus, status: u.status, balance: u.balance, flags: u.flags, timeoutUntil: u.timeoutUntil, excludedUntil: u.excludedUntil, createdAt: u.createdAt, marketing: u.marketing, limits, ledger: S.ledger.slice(0, 25), checks: [] };
    },
    'operator.status': () => fail('PREVIEW_ONLY', 'The preview has a single built-in player, so the account cannot be closed here. This works on the server build.'),
    'operator.clearFlag': ({ flag, note }) => {
      if (!note || String(note).trim().length < 5) fail('NEEDS_NOTE', 'Record what you checked before clearing a flag.');
      S.user.flags = S.user.flags.filter((f) => f !== flag);
      audit('operator.flag-cleared', { flag, note: String(note).slice(0, 500) });
      return ops['operator.player']();
    },
    'operator.adjust': ({ amount, reason }) => {
      if (!Number.isInteger(amount) || amount === 0) fail('BAD_INPUT', 'Enter a whole, non-zero amount in minor units.');
      if (!reason || String(reason).trim().length < 5) fail('NEEDS_NOTE', 'Give a reason for the adjustment.');
      post('adjustment', amount, 'house:adjustments', S.user.id, String(reason).slice(0, 200));
      audit('operator.adjustment', { amount, reason: String(reason).slice(0, 200) });
      return ops['operator.player']();
    },
    'operator.bets': () => ({
      casino: S.bets.slice(0, 40).map((b) => ({ id: b.id, game: b.game, stake: b.stake, payout: b.payout, status: b.status, createdAt: b.createdAt, player: S.user.displayName })),
      crash: S.crashBets.slice(0, 20).map((b) => ({ ...b, player: S.user.displayName })),
      sports: S.sportsBets.slice(0, 40).map((b) => ({ ...b, player: S.user.displayName })),
    }),
    'operator.ledger': () => S.ledger.slice(0, 80).map((l) => ({ ...l, player: S.user.displayName })),
    'operator.audit': () => S.audit.slice(0, 80),
    'operator.games': () => GAME_ORDER.map((id) => ({ id, name: gameMeta(id).name, naturalOdds: !!GAMES[id]?.naturalOdds, ...cfgOf(id) })),
    'operator.setGame': ({ id, ...patch }) => {
      if (!gameMeta(id)) fail('UNKNOWN_GAME', 'There is no game by that name.');
      const next = { ...(S.overrides[id] || {}) };
      for (const [key, type] of Object.entries({ enabled: 'boolean', edgeBp: 'number', minStake: 'number', maxStake: 'number', maxPayout: 'number' })) {
        if (patch[key] === undefined) continue;
        if (typeof patch[key] !== type || (type === 'number' && !Number.isInteger(patch[key]))) fail('BAD_INPUT', `${key} has the wrong type.`);
        next[key] = patch[key];
      }
      const merged = configFor(id, { [id]: next });
      if (merged.edgeBp < 0 || merged.edgeBp > 1000) fail('BAD_INPUT', 'The edge must be between 0% and 10%.');
      if (merged.minStake < 1 || merged.maxStake < merged.minStake || merged.maxPayout < merged.maxStake) fail('BAD_INPUT', 'Stake and payout limits must be in order: minimum, maximum, largest return.');
      S.overrides = { ...S.overrides, [id]: next };
      audit('operator.game-settings', { id, ...patch });
      return { id, ...merged };
    },

    // Preview only: start again with a fresh player.
    'preview.reset': () => { try { localStorage.removeItem(KEY); } catch { /* nothing stored */ } Object.assign(S, freshState()); crash.myBet = null; session.staked = 0; session.returned = 0; session.startedAt = now(); session.realityAt = now(); return me(); },
  };

  async function call(name, body = {}) {
    await sleep(40);
    const op = ops[name];
    if (!op) throw new ApiError({ code: 'NO_SUCH_CALL', message: 'There is no such call.' });
    try {
      const out = op(body || {});
      save();
      return clone(out);
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof GameError || err instanceof RuleError) throw new ApiError({ code: err.code, message: err.message, min: err.min, max: err.max, readyAt: err.readyAt });
      console.error('[preview engine]', name, err);
      throw new ApiError({ code: 'ENGINE', message: 'The preview engine hit a problem. Nothing was charged.' });
    }
  }

  const crashTimer = setInterval(() => { try { crashStep(); } catch (err) { console.error('[preview engine] crash', err); } }, 100);
  const sportsTimer = setInterval(() => { try { sportsTick(); } catch (err) { console.error('[preview engine] sports', err); } }, 3000);

  function subscribe(handler) {
    listeners.add(handler);
    return { reopen() {}, close() { listeners.delete(handler); } };
  }

  // _board is for the tests and the run-through, as it is on the server's sports service. _session lets
  // them make a reminder due without waiting a quarter of an hour for it.
  return { mode: 'preview', call, subscribe, snapshot, stop() { clearInterval(crashTimer); clearInterval(sportsTimer); }, _board: () => board, _session: () => session };
}
