// Casino play: seeds, instant games and round games. All game maths lives in web/shared/games.js;
// this file adds the money, the limits and the pacing rules around it.

import { makeRng, commit, randomHex } from '../../web/shared/fair.js';
import { GAMES, GAME_ORDER, CRASH, configFor, settleInstant, checkStake, roundPayout, payoutOf, gameMeta } from '../../web/shared/games.js';
import { pacingWaitMs } from '../../web/shared/rules.js';
import { AppError, newId, lockUser, parseJson } from '../lib/util.js';

// ---- Game settings the operator can change ----------------------------------------------------------
export function createSettings({ db }) {
  let overrides = {};
  const KEY = 'games.config';
  async function load() {
    const [row] = await db.query('SELECT value FROM kv WHERE key = $1', [KEY]);
    overrides = row ? parseJson(row.value, {}) : {};
  }
  const game = (id) => configFor(id, overrides);
  const all = () => Object.fromEntries(GAME_ORDER.map((id) => [id, game(id)]));
  async function update(id, patch) {
    if (!gameMeta(id)) throw new AppError('UNKNOWN_GAME', 'There is no game by that name.');
    const next = { ...(overrides[id] || {}) };
    const fields = { enabled: 'boolean', edgeBp: 'number', minStake: 'number', maxStake: 'number', maxPayout: 'number' };
    for (const [key, type] of Object.entries(fields)) {
      if (patch[key] === undefined) continue;
      if (typeof patch[key] !== type || (type === 'number' && !Number.isInteger(patch[key]))) throw new AppError('BAD_INPUT', `${key} has the wrong type.`);
      next[key] = patch[key];
    }
    const merged = configFor(id, { [id]: next });
    if (merged.edgeBp < 0 || merged.edgeBp > 1000) throw new AppError('BAD_INPUT', 'The edge must be between 0% and 10%.');
    if (merged.minStake < 1 || merged.maxStake < merged.minStake || merged.maxPayout < merged.maxStake) throw new AppError('BAD_INPUT', 'Stake and payout limits must be in order: minimum, maximum, largest return.');
    overrides = { ...overrides, [id]: next };
    await db.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', [KEY, JSON.stringify(overrides)]);
    return merged;
  }
  return { load, game, all, update };
}

// ---- Seeds ------------------------------------------------------------------------------------------
export function createFair({ db, clock }) {
  async function create(q, userId, clientSeed = randomHex(8)) {
    const serverSeed = randomHex(32);
    const row = { id: newId('s'), user_id: userId, server_seed: serverSeed, server_hash: commit(serverSeed), client_seed: clientSeed, nonce: 0 };
    await q('INSERT INTO seeds (id, user_id, server_seed, server_hash, client_seed, nonce, active, created_at) VALUES ($1,$2,$3,$4,$5,0,1,$6)',
      [row.id, userId, serverSeed, row.server_hash, clientSeed, clock.now()]);
    return row;
  }

  // Reserve the next nonce of the player's active seed pair. Must run inside the bet's transaction.
  async function take(q, userId) {
    let [seed] = await q('SELECT * FROM seeds WHERE user_id = $1 AND active = 1 FOR UPDATE', [userId]);
    if (!seed) seed = await create(q, userId);
    await q('UPDATE seeds SET nonce = nonce + 1 WHERE id = $1', [seed.id]);
    return { seedId: seed.id, serverSeed: seed.server_seed, clientSeed: seed.client_seed, nonce: seed.nonce };
  }

  async function view(userId) {
    const rows = await db.query('SELECT * FROM seeds WHERE user_id = $1 ORDER BY created_at DESC LIMIT 11', [userId]);
    const current = rows.find((r) => r.active === 1);
    return {
      current: current ? { hash: current.server_hash, clientSeed: current.client_seed, nonce: current.nonce } : null,
      previous: rows.filter((r) => r.active !== 1).map((r) => ({
        serverSeed: r.server_seed, hash: r.server_hash, clientSeed: r.client_seed, bets: r.nonce, revealedAt: r.revealed_at,
      })),
    };
  }

  // Retire the current pair (revealing its server seed) and start a new one.
  async function rotate(userId, { clientSeed } = {}) {
    const chosen = clientSeed === undefined ? undefined : String(clientSeed).trim();
    if (chosen !== undefined && !/^[\w-]{1,64}$/.test(chosen)) throw new AppError('BAD_SEED', 'A client seed is 1 to 64 letters, digits, dashes or underscores.');
    await db.tx(async (q) => {
      const [old] = await q('SELECT * FROM seeds WHERE user_id = $1 AND active = 1 FOR UPDATE', [userId]);
      const open = await q("SELECT 1 FROM bets WHERE user_id = $1 AND status = 'open' LIMIT 1", [userId]);
      if (open.length) throw new AppError('ROUND_OPEN', 'Finish your open round before changing seeds.', { status: 409 });
      if (old) await q('UPDATE seeds SET active = 0, revealed_at = $2 WHERE id = $1', [old.id, clock.now()]);
      await create(q, userId, chosen ?? old?.client_seed);
    });
    return view(userId);
  }

  return { create, take, view, rotate };
}

// ---- Play -------------------------------------------------------------------------------------------
export function createCasino({ db, clock, config, ledger, limits, fair, settings }) {
  const profile = config.profile;

  // Checks shared by every way of starting a casino game. Runs inside the bet's transaction.
  // The account comes first (a break, an exclusion, identity), then a reminder that is waiting for its
  // answer: the player is told of that before the pause between games, an open round or a loss limit.
  async function admit(q, userId, sessionId, stake, now) {
    const user = await lockUser(q, userId);
    limits.assertCanPlay(user, now);
    await limits.assertReminderAnswered(q, user, sessionId, now);
    const wait = pacingWaitMs(user.lastCycleAt, now, profile);
    if (wait > 0) throw new AppError('TOO_SOON', 'The next game can start in a moment.', { status: 429, waitMs: wait });
    if (profile.casino.oneGameAtATime) {
      const open = await q("SELECT game FROM bets WHERE user_id = $1 AND status = 'open' LIMIT 1", [userId]);
      if (open.length) throw new AppError('ROUND_OPEN', `Finish your open ${GAMES[open[0].game]?.name || ''} round first.`, { status: 409, game: open[0].game });
      const flying = await q("SELECT 1 FROM crash_bets WHERE user_id = $1 AND status = 'open' LIMIT 1", [userId]);
      if (flying.length) throw new AppError('ROUND_OPEN', 'You have a bet on the current Crash round. Wait for it to finish first.', { status: 409, game: 'crash' });
    }
    await limits.assertStake(q, user, stake, now);
    return user;
  }

  const requireGame = (id, kind) => {
    const game = GAMES[id];
    if (!game || game.kind !== kind) throw new AppError('UNKNOWN_GAME', 'There is no game by that name.', { status: 404 });
    const cfg = settings.game(id);
    if (!cfg.enabled) throw new AppError('GAME_OFF', `${game.name} is switched off at the moment.`, { status: 403 });
    return { game, cfg };
  };

  function betView(row, seed) {
    const out = {
      id: row.id, game: row.game, stake: row.stake, baseStake: row.base_stake, payout: row.payout, multE4: row.mult_e4, status: row.status,
      params: parseJson(row.params, {}), result: parseJson(row.result, null), nonce: row.nonce, createdAt: row.created_at, settledAt: row.settled_at,
    };
    if (seed) {
      out.fair = { hash: seed.server_hash, clientSeed: seed.client_seed, nonce: row.nonce, serverSeed: seed.active === 1 ? null : seed.server_seed };
    }
    return out;
  }

  async function play(userId, sessionId, input) {
    const { game, cfg } = requireGame(input?.game, 'instant');
    const now = clock.now();
    return db.tx(async (q) => {
      const params = game.normalize(input.params);
      const stake = game.stakeOf ? game.stakeOf(params) : input.stake;
      checkStake(stake, cfg);
      await admit(q, userId, sessionId, stake, now);
      const seed = await fair.take(q, userId);
      const out = settleInstant(game.id, makeRng(seed.serverSeed, seed.clientSeed, seed.nonce), input.params, stake, cfg);
      const id = newId('b');
      let balance = await ledger.post(q, { userId, type: 'stake', amount: -out.stake, contra: 'house:casino', ref: id, memo: game.name, at: now });
      if (out.payout > 0) balance = await ledger.post(q, { userId, type: 'return', amount: out.payout, contra: 'house:casino', ref: id, memo: game.name, at: now });
      await q(
        'INSERT INTO bets (id, user_id, session_id, game, base_stake, stake, payout, mult_e4, status, params, result, seed_id, nonce, created_at, settled_at) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)',
        [id, userId, sessionId, game.id, out.stake, out.payout, out.multE4, 'settled', JSON.stringify(out.params), JSON.stringify(out.result), seed.seedId, seed.nonce, now],
      );
      await q('UPDATE users SET last_cycle_at = $2 WHERE id = $1', [userId, now]);
      await q('UPDATE sessions SET staked = staked + $2, returned = returned + $3 WHERE id = $1', [sessionId, out.stake, out.payout]);
      return {
        bet: { id, game: game.id, stake: out.stake, payout: out.payout, multE4: out.multE4, status: 'settled', params: out.params, result: out.result, nonce: seed.nonce, createdAt: now },
        balance,
        nextAt: now + profile.casino.minCycleMs,
      };
    });
  }

  function roundView(row, state, game, cfg) {
    return {
      id: row.id, game: row.game, baseStake: row.base_stake, stake: row.stake, status: state.done ? 'settled' : 'open',
      payout: state.done ? roundPayout(state, row.base_stake, cfg) : 0,
      cashValue: state.done ? 0 : Math.min(cfg.maxPayout, payoutOf(row.base_stake, state.multE4)),
      actions: game.actions(state), state: game.view(state, cfg), createdAt: row.created_at,
    };
  }

  // Close a finished round: pay it, store the result, update the session totals.
  async function settleRound(q, row, state, game, cfg, now) {
    const payout = roundPayout(state, row.base_stake, cfg);
    let balance = null;
    if (payout > 0) balance = await ledger.post(q, { userId: row.user_id, type: 'return', amount: payout, contra: 'house:casino', ref: row.id, memo: game.name, at: now });
    await q('UPDATE bets SET status = $2, payout = $3, mult_e4 = $4, state = $5, result = $6, stake = $7, settled_at = $8 WHERE id = $1',
      [row.id, 'settled', payout, state.multE4, JSON.stringify(state), JSON.stringify(game.view(state, cfg)), row.stake, now]);
    if (row.session_id) await q('UPDATE sessions SET returned = returned + $2 WHERE id = $1', [row.session_id, payout]);
    return balance;
  }

  async function start(userId, sessionId, input) {
    const { game, cfg } = requireGame(input?.game, 'round');
    const now = clock.now();
    return db.tx(async (q) => {
      const params = game.normalize(input.params);
      const stake = input.stake;
      checkStake(stake, cfg);
      await admit(q, userId, sessionId, stake, now);
      const seed = await fair.take(q, userId);
      const state = game.start(makeRng(seed.serverSeed, seed.clientSeed, seed.nonce), params, cfg);
      const row = { id: newId('b'), user_id: userId, session_id: sessionId, game: game.id, base_stake: stake, stake, created_at: now };
      let balance = await ledger.post(q, { userId, type: 'stake', amount: -stake, contra: 'house:casino', ref: row.id, memo: game.name, at: now });
      await q(
        'INSERT INTO bets (id, user_id, session_id, game, base_stake, stake, status, params, state, seed_id, nonce, created_at) VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11)',
        [row.id, userId, sessionId, game.id, stake, 'open', JSON.stringify(params), JSON.stringify(state), seed.seedId, seed.nonce, now],
      );
      await q('UPDATE users SET last_cycle_at = $2 WHERE id = $1', [userId, now]);
      await q('UPDATE sessions SET staked = staked + $2 WHERE id = $1', [sessionId, stake]);
      if (state.done) balance = (await settleRound(q, row, state, game, cfg, now)) ?? balance; // a dealt blackjack ends at once
      return { round: roundView(row, state, game, cfg), balance, nextAt: now + profile.casino.minCycleMs };
    });
  }

  async function act(userId, sessionId, input) {
    const now = clock.now();
    return db.tx(async (q) => {
      const user = await lockUser(q, userId);
      const [row] = await q('SELECT * FROM bets WHERE id = $1 AND user_id = $2 FOR UPDATE', [String(input?.roundId || ''), userId]);
      if (!row) throw new AppError('NO_ROUND', 'That round could not be found.', { status: 404 });
      if (row.status !== 'open') throw new AppError('ROUND_OVER', 'That round is finished.', { status: 409 });
      const game = GAMES[row.game];
      const cfg = settings.game(row.game);
      const [seed] = await q('SELECT * FROM seeds WHERE id = $1', [row.seed_id]);
      const at = makeRng(seed.server_seed, seed.client_seed, row.nonce);
      const state = parseJson(row.state, null);
      const action = input?.action && typeof input.action === 'object' ? input.action : {};
      let balance = user.balance;

      const extraUnits = game.extraStakeUnits ? game.extraStakeUnits(state, action) : 0;
      if (extraUnits > 0) {
        if (!game.actions(state).includes(action.type)) throw new AppError('BAD_ACTION', 'That move is not available now.');
        const extra = row.base_stake * extraUnits;
        // The round is already open, so a reminder that is waiting does not hold this stake: a hand
        // that has been dealt can be doubled. Breaks, exclusion and loss limits still apply to it.
        limits.assertCanPlay(user, now);
        await limits.assertStake(q, user, extra, now);
        balance = await ledger.post(q, { userId, type: 'stake', amount: -extra, contra: 'house:casino', ref: row.id, memo: `${game.name} (double)`, at: now });
        row.stake += extra;
        if (row.session_id) await q('UPDATE sessions SET staked = staked + $2 WHERE id = $1', [row.session_id, extra]);
      }

      game.act(state, action, at, cfg);
      // If the round has reached the largest return one bet may make, it is closed and paid there.
      if (!state.done && payoutOf(row.base_stake, state.multE4) >= cfg.maxPayout) { state.done = true; state.outcome = 'capped'; }

      if (state.done) {
        balance = (await settleRound(q, row, state, game, cfg, now)) ?? balance;
      } else {
        await q('UPDATE bets SET state = $2, stake = $3 WHERE id = $1', [row.id, JSON.stringify(state), row.stake]);
      }
      return { round: roundView(row, state, game, cfg), balance };
    });
  }

  async function openRound(userId) {
    const [row] = await db.query("SELECT * FROM bets WHERE user_id = $1 AND status = 'open' ORDER BY created_at DESC LIMIT 1", [userId]);
    if (!row) return null;
    const game = GAMES[row.game];
    return roundView(row, parseJson(row.state, null), game, settings.game(row.game));
  }

  async function history(userId, { game, limit = 20 } = {}) {
    const n = Math.min(100, Math.max(1, Number(limit) || 20));
    const rows = game
      ? await db.query("SELECT * FROM bets WHERE user_id = $1 AND game = $2 AND status = 'settled' ORDER BY created_at DESC LIMIT $3", [userId, game, n])
      : await db.query("SELECT * FROM bets WHERE user_id = $1 AND status = 'settled' ORDER BY created_at DESC LIMIT $2", [userId, n]);
    return rows.map((r) => betView(r));
  }

  async function bet(userId, { id }) {
    const [row] = await db.query('SELECT * FROM bets WHERE id = $1 AND user_id = $2', [String(id || ''), userId]);
    if (!row) throw new AppError('NO_BET', 'That bet could not be found.', { status: 404 });
    const [seed] = await db.query('SELECT * FROM seeds WHERE id = $1', [row.seed_id]);
    return betView(row, seed);
  }

  return { play, start, act, openRound, history, bet, admit, crashMeta: CRASH };
}
