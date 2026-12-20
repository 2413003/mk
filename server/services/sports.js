// Sportsbook: keeps the simulated board ticking, takes bets against it and settles them at full time.

import { randomBytes } from 'node:crypto';
import {
  prng, createBoard, advanceBoard, publicEvent, legState, quoteLeg, settleLeg, combinedPriceE3, potentialReturn, scoreLine, SLIP_RULES, SPORTS,
} from '../../web/shared/sportsmodel.js';
import { fmt } from '../../web/shared/money.js';
import { AppError, newId, lockUser, createMutex, parseJson } from '../lib/util.js';

export function createSports({ db, clock, config, ledger, limits, bus }) {
  const rand = prng(randomBytes(4).readUInt32LE(0));
  const serial = createMutex();
  let board = null;
  let timer = null;

  async function persist() {
    await db.query('INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2', ['sports.board', JSON.stringify(board)]);
  }

  async function init() {
    const [row] = await db.query('SELECT value FROM kv WHERE key = $1', ['sports.board']);
    const saved = row ? parseJson(row.value, null) : null;
    board = saved?.events ? saved : createBoard(rand, Date.now());
    // Bets whose events did not survive a restart cannot be settled: void those legs.
    const open = await db.query("SELECT * FROM sb_bets WHERE status = 'open'");
    for (const bet of open) {
      const legs = parseJson(bet.legs, []);
      const missing = legs.filter((l) => l.status === 'open' && !board.events.some((e) => e.id === l.eventId));
      if (!missing.length) continue;
      for (const leg of missing) { leg.status = 'void'; leg.final = 'Event abandoned'; }
      await finishBet(bet, legs);
    }
    await persist();
  }

  // Re-evaluate one bet after some of its legs changed, and pay or close it if it is decided.
  async function finishBet(bet, legs) {
    const now = clock.now();
    await db.tx(async (q) => {
      const [row] = await q('SELECT * FROM sb_bets WHERE id = $1 FOR UPDATE', [bet.id]);
      if (!row || row.status !== 'open') return;
      let status = 'open', payout = 0;
      if (legs.some((l) => l.status === 'lost')) status = 'lost';
      else if (legs.every((l) => l.status !== 'open')) {
        if (legs.every((l) => l.status === 'void')) { status = 'void'; payout = row.stake; }
        else { status = 'won'; payout = potentialReturn(row.stake, combinedPriceE3(legs)); }
      }
      if (status === 'open') {
        await q('UPDATE sb_bets SET legs = $2 WHERE id = $1', [row.id, JSON.stringify(legs)]);
        return;
      }
      let balance = null;
      if (payout > 0) {
        await lockUser(q, row.user_id);
        balance = await ledger.post(q, { userId: row.user_id, type: status === 'void' ? 'refund' : 'return', amount: payout, contra: 'house:sports', ref: row.id, memo: status === 'void' ? 'Bet void' : 'Bet won', at: now });
        if (row.session_id) await q('UPDATE sessions SET returned = returned + $2 WHERE id = $1', [row.session_id, payout]);
      }
      await q('UPDATE sb_bets SET legs = $2, status = $3, payout = $4, settled_at = $5 WHERE id = $1', [row.id, JSON.stringify(legs), status, payout, now]);
      bus.emit(`user:${row.user_id}`, { type: 'bet-settled', bet: { id: row.id, status, payout, stake: row.stake }, balance });
    });
  }

  async function settleEvent(ev) {
    const rows = await db.query("SELECT b.* FROM sb_bets b WHERE b.status = 'open' AND b.id IN (SELECT bet_id FROM sb_legs WHERE event_id = $1)", [ev.id]);
    for (const bet of rows) {
      const legs = parseJson(bet.legs, []);
      for (const leg of legs) {
        if (leg.eventId === ev.id && leg.status === 'open') { leg.status = settleLeg(ev, leg); leg.final = scoreLine(ev); }
      }
      await finishBet(bet, legs);
    }
  }

  async function tick() {
    return serial(async () => {
      const { changed, finished, removed } = advanceBoard(board, rand, Date.now());
      for (const ev of finished) await settleEvent(ev);
      await persist();
      const events = changed.map((id) => board.events.find((e) => e.id === id)).filter(Boolean).map(publicEvent);
      if (events.length || removed.length) bus.emit('public', { type: 'sports', events, removed });
      return { changed, finished, removed };
    });
  }

  function start() { timer = setInterval(() => tick().catch((err) => console.error('[sports] tick error', err)), config.sports.tickMs); }
  function stop() { clearInterval(timer); }

  function view() {
    const order = { live: 0, scheduled: 1, finished: 2 };
    const events = [...board.events].sort((a, b) => order[a.status] - order[b.status] || a.startsAt - b.startsAt).map(publicEvent);
    return { sports: SPORTS, events, rules: SLIP_RULES, simulated: true };
  }

  async function place(userId, sessionId, input) {
    const kind = input?.kind === 'acca' ? 'acca' : 'single';
    const legsIn = Array.isArray(input?.legs) ? input.legs : [];
    const stake = input?.stake;
    if (legsIn.length < 1) throw new AppError('EMPTY_SLIP', 'Add a selection to your slip first.');
    if (legsIn.length > SLIP_RULES.maxLegs) throw new AppError('TOO_MANY', `A slip takes up to ${SLIP_RULES.maxLegs} selections.`);
    if (!Number.isInteger(stake) || stake < SLIP_RULES.minStake || stake > SLIP_RULES.maxStake) {
      throw new AppError('BAD_STAKE', `Stakes are between ${fmt(SLIP_RULES.minStake)} and ${fmt(SLIP_RULES.maxStake)}.`);
    }
    if (kind === 'acca') {
      if (legsIn.length < 2) throw new AppError('NEEDS_TWO', 'An accumulator needs at least two selections.');
      if (new Set(legsIn.map((l) => l.eventId)).size !== legsIn.length) throw new AppError('SAME_EVENT', 'An accumulator can only hold one selection from each event.');
    }

    return serial(async () => {
      // A closed selection has to come off the slip. A paused one only has to wait: prices on its event
      // are paused for a moment, as after a goal, and nothing is struck on it until they are back.
      const states = legsIn.map((leg) => legState(board, leg));
      const where = (state) => states.map((s, i) => (s === state ? i : null)).filter((i) => i !== null);
      const closed = where('closed'), paused = where('paused');
      if (closed.length) throw new AppError('SELECTION_CLOSED', 'One of your selections is no longer available. Remove it and try again.', { status: 409, closed });
      if (paused.length) throw new AppError('SELECTION_PAUSED', 'Prices are paused on one of your selections. Nothing has been placed. Try again when its price is back.', { status: 409, paused });
      const quotes = legsIn.map((leg) => quoteLeg(board, leg));
      const lineMoved = quotes.some((q, i) => (q.line ?? null) !== (legsIn[i].line ?? null));
      const priceMoved = quotes.some((q, i) => q.priceE3 !== legsIn[i].priceE3);
      if (lineMoved || (priceMoved && !input?.acceptChanges)) {
        throw new AppError('PRICE_CHANGED', lineMoved ? 'A line on your slip has moved. Check the new selection and confirm.' : 'Prices on your slip have moved. Check them and confirm.', { status: 409, quotes });
      }
      const legs = quotes.map((q) => ({ ...q, status: 'open' }));
      const groups = kind === 'acca' ? [legs] : legs.map((l) => [l]);
      const total = stake * groups.length;
      const now = clock.now();
      const out = await db.tx(async (q) => {
        const user = await lockUser(q, userId);
        limits.assertCanPlay(user, now);
        await limits.assertReminderAnswered(q, user, sessionId, now); // no new bet while a reminder waits for its answer
        await limits.assertStake(q, user, total, now);
        const placed = [];
        let balance = user.balance;
        for (const group of groups) {
          const id = newId('t');
          const priceE3 = combinedPriceE3(group);
          const potential = potentialReturn(stake, priceE3);
          balance = await ledger.post(q, { userId, type: 'stake', amount: -stake, contra: 'house:sports', ref: id, memo: group.length > 1 ? `Accumulator (${group.length})` : group[0].eventName, at: now });
          await q('INSERT INTO sb_bets (id, user_id, session_id, kind, stake, price_e3, potential, status, legs, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
            [id, userId, sessionId, group.length > 1 ? 'acca' : 'single', stake, priceE3, potential, 'open', JSON.stringify(group), now]);
          for (const leg of group) await q('INSERT INTO sb_legs (bet_id, event_id) VALUES ($1,$2)', [id, leg.eventId]);
          placed.push({ id, kind: group.length > 1 ? 'acca' : 'single', stake, priceE3, potential, status: 'open', legs: group, createdAt: now });
        }
        await q('UPDATE sessions SET staked = staked + $2 WHERE id = $1', [sessionId, total]);
        return { bets: placed, balance };
      });
      return out;
    });
  }

  async function myBets(userId, { limit = 30 } = {}) {
    const rows = await db.query('SELECT * FROM sb_bets WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [userId, Math.min(100, limit)]);
    return rows.map((r) => ({
      id: r.id, kind: r.kind, stake: r.stake, priceE3: r.price_e3, potential: r.potential, payout: r.payout, status: r.status,
      legs: parseJson(r.legs, []), createdAt: r.created_at, settledAt: r.settled_at,
    }));
  }

  return { init, start, stop, tick, view, place, myBets, _board: () => board };
}
