// Crash: one shared round for everyone. A background loop runs betting → flight → pause → next round.
// Stopping points come from a hash chain fixed in advance (see fair.js), so no bet can influence them.

import { buildChain, commit, crashPointE2, randomHex } from '../../web/shared/fair.js';
import { CRASH, crashMultiplierE2, crashDurationMs, checkStake } from '../../web/shared/games.js';
import { pacingWaitMs } from '../../web/shared/rules.js';
import { AppError, newId, lockUser, createMutex, parseJson } from '../lib/util.js';

const SALT = 'counterfoil-crash-v1'; // public; mixed into every round so the chain cannot be precomputed elsewhere

export function createCrash({ db, clock, config, ledger, limits, settings, bus }) {
  const profile = config.profile;
  const serial = createMutex(); // every state change goes through here, one at a time
  const timing = config.crash;
  let meta = null;   // { root, length, next, base }
  let chain = null;
  let round = null;
  let history = [];
  let timer = null;
  let stopped = true;

  async function saveMeta() {
    await db.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', ['crash.chain', JSON.stringify(meta)]);
  }

  async function init() {
    // A restart mid-round leaves bets with no round to settle them: give those stakes back.
    const stranded = await db.query("SELECT * FROM crash_bets WHERE status = 'open'");
    for (const b of stranded) {
      await db.tx(async (q) => {
        await lockUser(q, b.user_id);
        await ledger.post(q, { userId: b.user_id, type: 'refund', amount: b.stake, contra: 'house:crash', ref: b.id, memo: 'Crash round interrupted', at: clock.now() });
        await q("UPDATE crash_bets SET status = 'void' WHERE id = $1", [b.id]);
      });
    }
    const [row] = await db.query('SELECT value FROM kv WHERE key = $1', ['crash.chain']);
    meta = row ? parseJson(row.value, null) : null;
    if (!meta || meta.next >= meta.length) await newChain();
    else chain = buildChain(meta.root, meta.length);
    const past = await db.query("SELECT id, crash_e2, seed, hash FROM crash_rounds WHERE status = 'ended' ORDER BY id DESC LIMIT 20");
    history = past.map((r) => ({ id: r.id, crashE2: r.crash_e2, seed: r.seed, hash: r.hash }));
  }

  async function newChain() {
    const [last] = await db.query('SELECT COALESCE(MAX(id), 0)::bigint AS v FROM crash_rounds');
    meta = { root: randomHex(32), length: timing.chainLength, next: 0, base: last.v + 1 };
    chain = buildChain(meta.root, meta.length);
    await saveMeta();
  }

  // The hash published before any round of this chain is played.
  const chainCommitment = () => chain[meta.length];

  function publicRound() {
    if (!round) return null;
    const ended = round.phase === 'ended';
    return {
      id: round.id, phase: round.phase, hash: round.hash,
      bettingEndsAt: round.bettingEndsAt, startedAt: round.startedAt, endedAt: round.endedAt,
      crashE2: ended ? round.crashE2 : null, seed: ended ? round.seed : null,
      players: round.bets.size, now: Date.now(),
    };
  }
  const announce = () => bus.emit('public', { type: 'crash', round: publicRound(), history: history.slice(0, 12) });

  async function openRound() {
    if (meta.next >= meta.length) await newChain();
    const index = meta.next;
    meta.next += 1;
    await saveMeta();
    const seed = chain[meta.length - 1 - index];
    const cfg = settings.game('crash');
    round = {
      id: meta.base + index, phase: 'betting', seed, hash: commit(seed),
      crashE2: crashPointE2(seed, SALT, cfg.edgeBp, CRASH.capE2),
      bettingEndsAt: Date.now() + timing.bettingMs, startedAt: null, endsAt: null, endedAt: null,
      bets: new Map(),
    };
    await db.query('INSERT INTO crash_rounds (id, hash, status, betting_at) VALUES ($1,$2,$3,$4)', [round.id, round.hash, 'betting', Date.now()]);
    announce();
  }

  async function takeOff() {
    round.phase = 'running';
    round.startedAt = Date.now();
    round.endsAt = round.startedAt + crashDurationMs(round.crashE2);
    await db.query('UPDATE crash_rounds SET status = $2, started_at = $3 WHERE id = $1', [round.id, 'running', round.startedAt]);
    announce();
  }

  async function settle(bet, e2) {
    const cfg = settings.game('crash');
    const payout = Math.min(cfg.maxPayout, Math.floor((bet.stake * e2) / 100));
    const now = clock.now();
    const balance = await db.tx(async (q) => {
      await lockUser(q, bet.userId);
      const after = await ledger.post(q, { userId: bet.userId, type: 'return', amount: payout, contra: 'house:crash', ref: bet.id, memo: 'Crash', at: now });
      await q("UPDATE crash_bets SET status = 'won', cashed_e2 = $2, payout = $3 WHERE id = $1", [bet.id, e2, payout]);
      if (bet.sessionId) await q('UPDATE sessions SET returned = returned + $2 WHERE id = $1', [bet.sessionId, payout]);
      return after;
    });
    bet.status = 'won'; bet.cashedE2 = e2; bet.payout = payout;
    bus.emit(`user:${bet.userId}`, { type: 'crash-settled', bet: betView(bet), balance });
    return { bet: betView(bet), balance };
  }

  async function land() {
    for (const bet of round.bets.values()) {
      if (bet.status !== 'open') continue;
      if (bet.exitE2 && bet.exitE2 <= round.crashE2) { await settle(bet, bet.exitE2); continue; }
      await db.query("UPDATE crash_bets SET status = 'lost' WHERE id = $1", [bet.id]);
      bet.status = 'lost';
      bus.emit(`user:${bet.userId}`, { type: 'crash-settled', bet: betView(bet) });
    }
    round.phase = 'ended';
    round.endedAt = Date.now();
    await db.query('UPDATE crash_rounds SET status = $2, seed = $3, crash_e2 = $4, ended_at = $5 WHERE id = $1', [round.id, 'ended', round.seed, round.crashE2, round.endedAt]);
    history.unshift({ id: round.id, crashE2: round.crashE2, seed: round.seed, hash: round.hash });
    history = history.slice(0, 20);
    announce();
  }

  // One step of the loop. Split out so tests can drive rounds without waiting on real timers.
  async function step() {
    return serial(async () => {
      const now = Date.now();
      if (!round || (round.phase === 'ended' && now >= round.endedAt + timing.cooldownMs)) return openRound();
      if (round.phase === 'betting' && now >= round.bettingEndsAt) return takeOff();
      if (round.phase === 'running') {
        const e2 = Math.min(crashMultiplierE2(now - round.startedAt), round.crashE2);
        for (const bet of round.bets.values()) {
          if (bet.status === 'open' && bet.exitE2 && bet.exitE2 <= e2 && bet.exitE2 <= round.crashE2) await settle(bet, bet.exitE2);
        }
        if (now >= round.endsAt) return land();
      }
      return null;
    });
  }

  function start() {
    stopped = false;
    const loop = async () => {
      if (stopped) return;
      try { await step(); } catch (err) { console.error('[crash] loop error', err); }
      if (!stopped) timer = setTimeout(loop, timing.tickMs);
    };
    loop();
  }
  function stop() { stopped = true; clearTimeout(timer); }

  const betView = (b) => ({ id: b.id, roundId: b.roundId, stake: b.stake, autoE2: b.autoE2, cashedE2: b.cashedE2 ?? null, payout: b.payout ?? 0, status: b.status });

  async function placeBet(userId, sessionId, input) {
    const cfg = settings.game('crash');
    if (!cfg.enabled) throw new AppError('GAME_OFF', 'Crash is switched off at the moment.', { status: 403 });
    const stake = input?.stake;
    checkStake(stake, cfg);
    const autoE2 = input?.autoE2 == null ? null : Number(input.autoE2);
    if (autoE2 !== null && (!Number.isInteger(autoE2) || autoE2 < CRASH.minAutoE2 || autoE2 > CRASH.capE2)) {
      throw new AppError('BAD_AUTO', 'Set an automatic exit between 1.01× and 1,000×, or leave it empty.');
    }
    return serial(async () => {
      if (!round || round.phase !== 'betting') throw new AppError('BETTING_CLOSED', 'Betting on this round has closed. Join the next one.', { status: 409 });
      if (round.bets.has(userId)) throw new AppError('ALREADY_IN', 'You already have a bet on this round.', { status: 409 });
      const now = clock.now();
      // A bet leaves the round automatically at whichever comes first: the player's own exit, or the
      // multiplier at which it would reach the largest return one bet may make.
      const capExit = Math.floor((cfg.maxPayout * 100) / stake);
      const exitE2 = Math.min(autoE2 ?? Infinity, capExit);
      const bet = { id: newId('c'), roundId: round.id, userId, sessionId, stake, autoE2, exitE2: Number.isFinite(exitE2) ? exitE2 : null, status: 'open' };
      const balance = await db.tx(async (q) => {
        const user = await lockUser(q, userId);
        limits.assertCanPlay(user, now);
        await limits.assertReminderAnswered(q, user, sessionId, now); // a bet on a new round waits for the answer; leaving one in flight never does
        const wait = pacingWaitMs(user.lastCycleAt, now, profile);
        if (wait > 0) throw new AppError('TOO_SOON', 'The next game can start in a moment.', { status: 429, waitMs: wait });
        if (profile.casino.oneGameAtATime) {
          const open = await q("SELECT game FROM bets WHERE user_id = $1 AND status = 'open' LIMIT 1", [userId]);
          if (open.length) throw new AppError('ROUND_OPEN', 'Finish your open round in another game first.', { status: 409, game: open[0].game });
        }
        await limits.assertStake(q, user, stake, now);
        const after = await ledger.post(q, { userId, type: 'stake', amount: -stake, contra: 'house:crash', ref: bet.id, memo: 'Crash', at: now });
        await q('INSERT INTO crash_bets (id, round_id, user_id, session_id, stake, auto_e2, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [bet.id, round.id, userId, sessionId, stake, autoE2, 'open', now]);
        await q('UPDATE users SET last_cycle_at = $2 WHERE id = $1', [userId, now]);
        await q('UPDATE sessions SET staked = staked + $2 WHERE id = $1', [sessionId, stake]);
        return after;
      });
      round.bets.set(userId, bet);
      announce();
      return { bet: betView(bet), balance };
    });
  }

  async function cashOut(userId) {
    return serial(async () => {
      if (!round || round.phase !== 'running') throw new AppError('NOT_FLYING', 'There is no round in flight.', { status: 409 });
      const bet = round.bets.get(userId);
      if (!bet || bet.status !== 'open') throw new AppError('NO_BET', 'You have no open bet on this round.', { status: 409 });
      const now = Date.now();
      let e2 = crashMultiplierE2(now - round.startedAt);
      if (now >= round.endsAt || e2 >= round.crashE2) throw new AppError('TOO_LATE', 'The round stopped before your request arrived.', { status: 409 });
      if (bet.exitE2 && bet.exitE2 <= e2) e2 = bet.exitE2;
      return settle(bet, e2);
    });
  }

  async function state(userId) {
    const mine = userId && round ? round.bets.get(userId) : null;
    return { round: publicRound(), myBet: mine ? betView(mine) : null, history: history.slice(0, 20), chainCommitment: chainCommitment(), salt: SALT };
  }

  async function myHistory(userId, limit = 20) {
    const rows = await db.query("SELECT * FROM crash_bets WHERE user_id = $1 AND status <> 'open' ORDER BY created_at DESC LIMIT $2", [userId, limit]);
    return rows.map((r) => ({ id: r.id, roundId: r.round_id, stake: r.stake, autoE2: r.auto_e2, cashedE2: r.cashed_e2, payout: r.payout, status: r.status, createdAt: r.created_at }));
  }

  return { init, start, stop, step, placeBet, cashOut, state, myHistory, _round: () => round, salt: SALT };
}
