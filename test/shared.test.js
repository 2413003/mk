import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { sha256Hex, hmacSha256, toHex, makeRng, commit, buildChain, crashPointE2 } from '../web/shared/fair.js';
import {
  GAMES, E4, configFor, settleInstant, maxStakeFor, payoutOf, PLINKO_ROWS, RISKS, plinkoTable, kenoTable,
  minesMultE4, blackjackTotal, hiloChoices, crashMultiplierE2, crashDurationMs, GameError,
} from '../web/shared/games.js';
import { planLimitChange, confirmLimitChange, pacingWaitMs, accountBlock, ageOn, reminderMinutes, reminderDueAt, reminderHold, PROFILES, DAY, HOUR, MIN } from '../web/shared/rules.js';
import { fmt, parseAmount, fmtMult } from '../web/shared/money.js';
import { prng, createBoard, advanceBoard, legState, syncLeg, quoteLeg, settleLeg, combinedPriceE3 } from '../web/shared/sportsmodel.js';
import { verdictText, resultLine, roundLine, cardName, waitLine, pausedLine, resumedLine } from '../web/app/say.js';
import { nextCell } from '../web/app/grid.js';
import { tabTo, outside } from '../web/app/modal.js';

const cfg = configFor('any');
const GB = PROFILES.GB;

test('sha256 and hmac agree with node:crypto', () => {
  for (const s of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'héllo ✓']) {
    assert.equal(sha256Hex(s), crypto.createHash('sha256').update(s).digest('hex'));
  }
  for (const [k, m] of [['key', 'msg'], ['k'.repeat(100), 'm'.repeat(300)], ['', '']]) {
    assert.equal(toHex(hmacSha256(k, m)), crypto.createHmac('sha256', k).update(m).digest('hex'));
  }
});

test('number stream is deterministic, uniform and in range', () => {
  const a = makeRng('server', 'client', 7), b = makeRng('server', 'client', 7), c = makeRng('server', 'client', 8);
  for (let i = 0; i < 40; i++) assert.equal(a(i), b(i));
  assert.notEqual(a(0), c(0));
  let sum = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) { const v = makeRng('s', 'c', i)(0); assert.ok(v >= 0 && v < 1); sum += v; }
  assert.ok(Math.abs(sum / n - 0.5) < 0.01);
});

test('crash chain: each seed hashes to the one before it', () => {
  const chain = buildChain('root-secret', 50);
  for (let k = 1; k < 50; k++) assert.equal(commit(chain[50 - 1 - k]), chain[50 - k]);
  const point = crashPointE2(chain[10], 'salt', 100, 100000);
  assert.ok(point >= 100 && point <= 100000);
  assert.equal(crashMultiplierE2(0), 100);
  assert.ok(Math.abs(crashMultiplierE2(crashDurationMs(250)) - 250) <= 1);
});

test('crash returns the stated share whatever multiplier the player leaves at', () => {
  const n = 60000;
  for (const target of [150, 200, 1000]) {
    let returned = 0;
    for (let i = 0; i < n; i++) if (crashPointE2(`seed-${i}`, 'salt', 100, 100000) >= target) returned += target / 100;
    assert.ok(Math.abs(returned / n - 0.99) < 0.03, `crash target ${target}: ${returned / n}`);
  }
});

test('dice: exact return for every line, both directions', () => {
  for (let t = 200; t <= 9800; t += 37) for (const direction of ['over', 'under']) {
    const p = GAMES.dice.normalize({ target: t / 100, direction });
    const rtp = GAMES.dice.rtp(p, cfg);
    assert.ok(rtp <= 0.99 + 1e-12 && rtp > 0.9895, `dice ${t} ${direction} ${rtp}`);
  }
  assert.throws(() => GAMES.dice.normalize({ target: 99 }), GameError);
});

test('limbo: return is the house share for any target', () => {
  for (const target of [1.01, 1.5, 2, 10, 250, 99999]) {
    const p = GAMES.limbo.normalize({ target });
    assert.ok(Math.abs(GAMES.limbo.rtp(p, cfg) - 0.99) < 1e-9);
  }
});

test('plinko, keno and wheel tables never return more than the target, and stay close to it', () => {
  for (const risk of RISKS) for (const rows of PLINKO_ROWS) {
    const rtp = GAMES.plinko.rtp({ rows, risk }, cfg);
    assert.ok(rtp <= 0.99 + 1e-9 && rtp > 0.975, `plinko ${rows} ${risk} ${rtp}`);
    const table = plinkoTable(rows, risk, cfg.edgeBp);
    assert.deepEqual(table, [...table].reverse(), 'plinko table is symmetric');
  }
  for (let n = 1; n <= 10; n++) {
    const picks = Array.from({ length: n }, (_, i) => i + 1);
    const rtp = GAMES.keno.rtp({ picks }, cfg);
    assert.ok(rtp <= 0.99 + 1e-9 && rtp > 0.975, `keno ${n} ${rtp}`);
    assert.ok(Math.max(...kenoTable(n, cfg.edgeBp)) <= 1000 * E4);
  }
  for (const risk of RISKS) {
    const rtp = GAMES.wheel.rtp({ risk }, cfg);
    assert.ok(rtp <= 0.99 + 1e-9 && rtp > 0.975, `wheel ${risk} ${rtp}`);
  }
});

test('simulated play matches the stated return', () => {
  const sim = (id, params, n) => {
    let staked = 0, returned = 0;
    for (let i = 0; i < n; i++) {
      const out = settleInstant(id, makeRng('sim-seed', id, i), params, id === 'roulette' ? 300 : 100, cfg);
      staked += out.stake; returned += out.payout;
    }
    return returned / staked;
  };
  assert.ok(Math.abs(sim('dice', { target: 50.5, direction: 'over' }, 40000) - 0.99) < 0.025);
  assert.ok(Math.abs(sim('plinko', { rows: 8, risk: 'low' }, 40000) - GAMES.plinko.rtp({ rows: 8, risk: 'low' }, cfg)) < 0.02);
  assert.ok(Math.abs(sim('wheel', { risk: 'low' }, 40000) - 0.99) < 0.02);
  const bets = [{ type: 'red', amount: 100 }, { type: 'dozen', value: 2, amount: 100 }, { type: 'straight', value: 17, amount: 100 }];
  assert.ok(Math.abs(sim('roulette', { bets }, 60000) - 36 / 37) < 0.03);
  assert.ok(Math.abs(sim('keno', { picks: [3, 9, 14, 22] }, 60000) - GAMES.keno.rtp({ picks: [1, 2, 3, 4] }, cfg)) < 0.05);
});

test('roulette pays each bet type correctly', () => {
  const at = (n) => () => (n + 0.5) / 37;
  const play = (n, bets) => settleInstant('roulette', at(n), { bets }, bets.reduce((s, b) => s + b.amount, 0), cfg);
  assert.equal(play(17, [{ type: 'straight', value: 17, amount: 100 }]).payout, 3600);
  assert.equal(play(17, [{ type: 'black', amount: 100 }]).payout, 200);
  assert.equal(play(17, [{ type: 'red', amount: 100 }]).payout, 0);
  assert.equal(play(17, [{ type: 'dozen', value: 2, amount: 100 }, { type: 'column', value: 2, amount: 100 }]).payout, 600);
  assert.equal(play(0, [{ type: 'even', amount: 100 }, { type: 'low', amount: 100 }]).payout, 0);
  assert.throws(() => settleInstant('roulette', at(1), { bets: [{ type: 'red', amount: 100 }] }, 50, cfg), GameError);
});

test('stake cap keeps any single return under the maximum', () => {
  const p = GAMES.plinko.normalize({ rows: 16, risk: 'high' });
  const max = maxStakeFor('plinko', p, cfg);
  assert.ok(payoutOf(max, GAMES.plinko.maxMultE4(p, cfg)) <= cfg.maxPayout);
  assert.throws(() => settleInstant('plinko', makeRng('a', 'b', 1), p, max + 100, cfg), GameError);
  assert.throws(() => settleInstant('dice', makeRng('a', 'b', 1), { target: 50 }, 5, cfg), GameError);
});

test('mines: multipliers are fair less the edge, and a round plays through', () => {
  assert.equal(minesMultE4(3, 1, 100), 11250);
  for (const mines of [1, 5, 24]) {
    // chance of surviving k picks times the multiplier is the house share
    let chance = 1;
    for (let k = 1; k <= Math.min(5, 25 - mines); k++) {
      chance *= (25 - mines - (k - 1)) / (25 - (k - 1));
      assert.ok(Math.abs((chance * minesMultE4(mines, k, 100)) / E4 - 0.99) < 0.0002);
    }
  }
  const game = GAMES.mines;
  const at = makeRng('mines-seed', 'c', 1);
  let s = game.start(at, game.normalize({ mines: 5 }), cfg);
  assert.equal(s.secret.mines.length, 5);
  assert.ok(!('secret' in game.view(s, cfg)));
  const safe = [...Array(25).keys()].filter((i) => !s.secret.mines.includes(i));
  s = game.act(s, { type: 'pick', tile: safe[0] }, at, cfg);
  s = game.act(s, { type: 'pick', tile: safe[1] }, at, cfg);
  assert.equal(s.multE4, minesMultE4(5, 2, 100));
  assert.throws(() => game.act(s, { type: 'pick', tile: safe[1] }, at, cfg), GameError);
  s = game.act(s, { type: 'cashout' }, at, cfg);
  assert.equal(s.outcome, 'cashed');
  assert.deepEqual(game.view(s, cfg).minesAt, s.secret.mines);
  let b = game.start(at, { mines: 5 }, cfg);
  b = game.act(b, { type: 'pick', tile: b.secret.mines[0] }, at, cfg);
  assert.equal(b.outcome, 'bust');
  assert.equal(b.multE4, 0);
});

test('hi-lo: fair odds less the edge on every card', () => {
  for (let rank = 1; rank <= 13; rank++) {
    const c = hiloChoices(rank);
    assert.equal(c.hi.ranks + c.lo.ranks, rank === 1 || rank === 13 ? 13 : 14);
    for (const side of ['hi', 'lo']) {
      const mult = GAMES.hilo.stepE4(E4, c[side].ranks, 100) / E4;
      assert.ok(Math.abs((mult * c[side].ranks) / 13 - 0.99) < 0.0002);
    }
  }
  const at = makeRng('hilo', 'c', 3);
  let s = GAMES.hilo.start(at, {}, cfg);
  assert.throws(() => GAMES.hilo.act(s, { type: 'cashout' }, at, cfg), GameError);
  s = GAMES.hilo.act(s, { type: s.cards[0].rank >= 7 ? 'lo' : 'hi' }, at, cfg);
  assert.equal(s.cards.length, 2);
});

test('blackjack: totals, naturals and the best-play return', () => {
  assert.deepEqual(blackjackTotal([{ rank: 1 }, { rank: 13 }]), { total: 21, soft: true });
  assert.deepEqual(blackjackTotal([{ rank: 1 }, { rank: 9 }, { rank: 5 }]), { total: 15, soft: false });
  // Play many hands with a simple fixed strategy and check money is conserved and the return is plausible.
  let staked = 0, returned = 0;
  const game = GAMES.blackjack;
  for (let i = 0; i < 30000; i++) {
    const at = makeRng('bj', 'c', i);
    let s = game.start(at, {}, cfg);
    while (!s.done) {
      const { total, soft } = blackjackTotal(s.player);
      const up = Math.min(s.dealer[0].rank, 10);
      let move = 'stand';
      if (s.player.length === 2 && !soft && (total === 11 || (total === 10 && up !== 1 && up !== 10))) move = 'double';
      else if (soft ? total <= 17 : total <= 11 || (total <= 16 && (up >= 7 || up === 1))) move = 'hit';
      s = game.act(s, { type: move }, at, cfg);
    }
    staked += 100 * s.stakeUnits;
    returned += payoutOf(100, s.multE4);
    assert.ok(['win', 'lose', 'push', 'bust', 'blackjack', 'dealer-blackjack'].includes(s.outcome));
  }
  const rtp = returned / staked;
  assert.ok(rtp > 0.95 && rtp < 1.01, `blackjack sim ${rtp}`);
});

test('limits: lowering is immediate, raising waits a day and needs confirming', () => {
  const now = 1_000_000;
  assert.deepEqual(planLimitChange(null, 5000, now, GB), { amount: 5000, pendingAmount: null, pendingAt: null, applies: 'now' });
  const cur = { amount: 5000, pendingAmount: null, pendingAt: null };
  assert.equal(planLimitChange(cur, 2000, now, GB).amount, 2000);
  const up = planLimitChange(cur, 9000, now, GB);
  assert.equal(up.amount, 5000);
  assert.equal(up.pendingAmount, 9000);
  assert.equal(up.pendingAt, now + 24 * HOUR);
  assert.throws(() => confirmLimitChange(up, now + HOUR));
  assert.equal(confirmLimitChange(up, now + 25 * HOUR).amount, 9000);
  const off = planLimitChange(cur, null, now, GB);
  assert.equal(off.pendingAmount, -1);
  assert.equal(confirmLimitChange(off, now + 25 * HOUR).amount, null);
  assert.throws(() => planLimitChange(cur, -5, now, GB));
});

test('reminders: the default is the shortest interval on offer, and it holds until the player chooses one that is offered', () => {
  for (const profile of Object.values(PROFILES)) {
    const { defaultMinutes, optionsMinutes } = profile.realityCheck;
    assert.equal(defaultMinutes, Math.min(...optionsMinutes), `${profile.code}: the default reminder interval must be the shortest one offered`);
    for (const notAChoice of [null, undefined, 0, 45, '30', 30.5]) assert.equal(reminderMinutes(notAChoice, profile), defaultMinutes, `${profile.code}: ${JSON.stringify(notAChoice)} is not a choice`);
    for (const offered of optionsMinutes) assert.equal(reminderMinutes(offered, profile), offered);
  }
  // An interval that stops being offered stops applying: the player is back on the default.
  assert.equal(reminderMinutes(120, { realityCheck: { defaultMinutes: 15, optionsMinutes: [15, 30] } }), 15);
});

test('reminders: one that is due holds play from the moment it is due until it is answered', () => {
  const started = Date.UTC(2026, 11, 19, 12);
  for (const profile of Object.values(PROFILES)) {
    const { defaultMinutes, optionsMinutes } = profile.realityCheck;
    const longest = Math.max(...optionsMinutes);
    const due = started + defaultMinutes * MIN;
    assert.equal(reminderDueAt(started, null, profile), due, `${profile.code}: the first reminder is due one default interval into the session`);
    assert.equal(reminderDueAt(started, longest, profile), started + longest * MIN, `${profile.code}: or one interval of the player's choosing`);
    assert.equal(reminderHold(started, null, started, profile), null, `${profile.code}: nothing waits at the start of a session`);
    assert.equal(reminderHold(started, null, due - 1, profile), null, `${profile.code}: nor a millisecond before the reminder is due`);
    const hold = reminderHold(started, null, due, profile);
    assert.deepEqual({ code: hold.code, dueAt: hold.dueAt }, { code: 'REMINDER_DUE', dueAt: due }, `${profile.code}: play is held from the moment it is due`);
    assert.match(hold.message, /^A reminder is waiting for your answer\. Nothing has been staked\. Answer it, then try again\.$/);
    assert.equal(reminderHold(started, null, due + 30 * DAY, profile)?.dueAt, due, `${profile.code}: and stays held for as long as the answer takes`);
    if (longest > defaultMinutes) assert.equal(reminderHold(started, longest, due, profile), null, `${profile.code}: a longer interval the player chose is not due yet`);
    // An answer lifts the hold, and the next reminder is timed from the answer.
    const answered = due + 90_000;
    assert.equal(reminderHold(answered, null, answered, profile), null);
    assert.equal(reminderHold(answered, null, answered + defaultMinutes * MIN, profile)?.dueAt, answered + defaultMinutes * MIN);
  }
});

test('preview engine: reminders follow the same rule as the server, and a player stored before the default moved is put on it', async () => {
  const { createLocalApi } = await import('../web/local/engine.js');
  const { defaultMinutes, optionsMinutes } = GB.realityCheck;
  const longest = Math.max(...optionsMinutes);
  const engines = [createLocalApi()];
  try {
    const api = engines[0];
    const first = await api.call('auth.me');
    assert.equal(first.user.realityMinutes, defaultMinutes);
    assert.equal(first.session.realityDueAt - first.session.startedAt, defaultMinutes * MIN, 'the first reminder is due one default interval into the session');
    for (const bad of [45, String(longest), 0, null, undefined]) await assert.rejects(api.call('limits.reminder', { minutes: bad }), { code: 'BAD_REMINDER' });
    assert.equal((await api.call('auth.me')).user.realityMinutes, defaultMinutes, 'a refused interval changes nothing');

    const set = await api.call('limits.reminder', { minutes: longest });
    assert.equal(set.minutes, longest);
    assert.equal(set.user.realityMinutes, longest);
    assert.equal(set.session.realityDueAt - set.session.startedAt, longest * MIN);
    const row = (await api.call('operator.audit')).find((r) => r.action === 'reminder.set');
    assert.deepEqual(row?.detail, { minutes: longest }, 'the change is in the audit trail');

    // The choice is kept when the page is opened again.
    engines.push(createLocalApi(api.snapshot()));
    assert.equal((await engines[1].call('auth.me')).user.realityMinutes, longest);

    // A player stored before 19 Dec 2026: an hour, filled in as the default, with nothing to say they chose it.
    const before = api.snapshot();
    delete before.user.reminderChoice;
    before.user.realityMinutes = 60;
    engines.push(createLocalApi(before));
    const moved = await engines[2].call('auth.me');
    assert.equal(moved.user.realityMinutes, defaultMinutes);
    assert.equal(moved.session.realityDueAt - moved.session.startedAt, defaultMinutes * MIN);
    assert.equal(moved.user.balance, first.user.balance, 'the rest of the stored player is kept');
    assert.equal('realityMinutes' in engines[2].snapshot().user, false, 'the old field is not stored again');
  } finally {
    for (const engine of engines) engine.stop();
  }
});

test('preview engine: a reminder that is due holds play until it is answered, as on the server', async () => {
  const { createLocalApi } = await import('../web/local/engine.js');
  const { defaultMinutes } = GB.realityCheck;
  // The test must not depend on the cards. Find a client seed whose first deal leaves a hand open, one that
  // can be doubled, and start the engine on it.
  const blackjack = GAMES.blackjack;
  const fresh = createLocalApi();
  const saved = fresh.snapshot();
  fresh.stop();
  let clientSeed = null;
  for (let i = 0; i < 500 && !clientSeed; i++) {
    const dealt = blackjack.start(makeRng(saved.seed.serverSeed, `hold-${i}`, 0), blackjack.normalize({}), configFor('blackjack'));
    if (!dealt.done && blackjack.actions(dealt).includes('double')) clientSeed = `hold-${i}`;
  }
  assert.ok(clientSeed, 'a seed that deals an open hand');
  const api = createLocalApi({ ...saved, seed: { ...saved.seed, clientSeed, nonce: 0 } });
  try {
    // Crash opens its first round a moment after the engine starts, and takes bets on it for eight seconds.
    await new Promise((resolve) => {
      const live = api.subscribe((msg) => { if (msg.type === 'crash' && msg.round?.phase === 'betting') { live.close(); resolve(); } });
    });
    const dice = { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } };
    // A match that has not started, the last to kick off: the engine's own ticker leaves it alone meanwhile.
    const quiet = api._board().events.filter((e) => e.status === 'scheduled' && e.markets[0].selections.every((s) => s.open)).sort((a, b) => b.startsAt - a.startsAt)[0];
    const slip = () => ({ kind: 'single', stake: 500, acceptChanges: true, legs: [{ eventId: quiet.id, market: quiet.markets[0].key, selection: quiet.markets[0].selections[0].key, priceE3: quiet.markets[0].selections[0].priceE3, line: quiet.markets[0].line }] });

    // A hand dealt before the reminder falls due.
    const { round: hand } = await api.call('casino.start', { game: 'blackjack', stake: 100, params: {} });
    assert.equal(hand.status, 'open');
    assert.ok(hand.actions.includes('double'));

    // A full interval has gone by since the session began: the reminder is due and has not been answered.
    api._session().realityAt = Date.now() - defaultMinutes * MIN;
    const due = await api.call('auth.me');
    assert.ok(due.now >= due.session.realityDueAt, 'the reminder is due');

    // No stake on a new game, a new Crash round or a new bet is taken, and nothing is charged. The reminder
    // is said first, whatever else would have stopped the game: here the hand is open and the pause
    // between games is still running.
    const held = (name, body) => assert.rejects(api.call(name, body), (err) => {
      assert.equal(err.code, 'REMINDER_DUE', `${name}: ${err.code} ${err.message}`);
      assert.equal(err.dueAt, due.session.realityDueAt, `${name} says since when the reminder has been waiting`);
      assert.match(err.message, /^A reminder is waiting for your answer\. Nothing has been staked\./);
      return true;
    });
    await held('crash.bet', { stake: 100 });
    await held('casino.play', dice);
    await held('casino.start', { game: 'mines', stake: 100, params: { mines: 3 } });
    await held('sports.place', slip());
    let me = await api.call('auth.me');
    assert.equal(me.user.balance, due.user.balance, 'nothing is charged');
    assert.equal(me.session.staked, due.session.staked, 'and nothing is added to the session');
    assert.equal((await api.call('crash.state')).myBet, null);
    assert.equal((await api.call('sports.bets')).length, 0);
    assert.equal((await api.call('casino.history')).length, 0);

    // The hand that was already open can be finished, and doubling it takes its extra stake.
    const doubled = await api.call('casino.act', { roundId: hand.id, action: { type: 'double' } });
    assert.equal(doubled.round.status, 'settled');
    assert.equal(doubled.round.stake, 200);
    assert.equal(doubled.balance, due.user.balance - 100 + doubled.round.payout);
    // Taking credits out is never held.
    assert.equal((await api.call('cashier.withdraw', { amount: 1000 })).balance, doubled.balance - 1000);

    // The hold lasts until the answer. After it, a bet is taken, and a game is held by nothing but the
    // usual pause between games.
    await held('casino.play', dice);
    const answered = await api.call('limits.acknowledge');
    assert.ok(answered.session.realityDueAt >= due.now + defaultMinutes * MIN, 'the next reminder is a full interval after the answer');
    const placed = await api.call('sports.place', slip());
    assert.equal(placed.bets.length, 1);
    assert.equal(placed.balance, doubled.balance - 1000 - 500);
    const next = await api.call('casino.play', dice).then(() => 'played', (err) => err.code);
    assert.ok(next === 'played' || next === 'TOO_SOON', `after the answer a game should be held by nothing but the pause between games: ${next}`);
  } finally {
    api.stop();
  }
});

test('pacing, age and account blocks', () => {
  assert.equal(pacingWaitMs(10_000, 12_000, GB), 3000);
  assert.equal(pacingWaitMs(10_000, 16_000, GB), 0);
  const now = Date.UTC(2026, 11, 19);
  assert.equal(ageOn('2008-12-19', now), 18);
  assert.equal(ageOn('2008-12-20', now), 17);
  assert.ok(Number.isNaN(ageOn('nonsense', now)));
  assert.equal(accountBlock({ status: 'active' }, now, GB), null);
  assert.equal(accountBlock({ status: 'active', timeoutUntil: now + DAY }, now, GB).code, 'TIME_OUT');
  assert.equal(accountBlock({ status: 'active', excludedUntil: now + DAY }, now, GB).code, 'SELF_EXCLUDED');
  assert.equal(accountBlock({ status: 'active', excludedUntil: now - DAY }, now, GB).code, 'EXCLUSION_ENDED');
  assert.equal(accountBlock({ status: 'active', excludedUntil: now - DAY, returnRequestedAt: now - HOUR }, now, GB).code, 'RETURN_PENDING');
  assert.equal(accountBlock({ status: 'active', excludedUntil: now - 3 * DAY, returnRequestedAt: now - 2 * DAY }, now, GB), null);
});

test('money formatting and parsing', () => {
  assert.equal(fmt(123456), '1,234.56');
  assert.equal(fmt(-5), '−0.05');
  assert.equal(fmt(250, { sign: true }), '+2.50');
  assert.equal(parseAmount('1,250.5'), 125050);
  assert.equal(parseAmount('0.1'), 10);
  assert.ok(Number.isNaN(parseAmount('1.234')));
  assert.ok(Number.isNaN(parseAmount('abc')));
  assert.equal(fmtMult(25000), '2.50×');
});

test('sports feed: prices carry a margin, events finish, legs settle', () => {
  const rand = prng(42);
  let now = 1_700_000_000_000;
  const board = createBoard(rand, now);
  assert.ok(board.events.length >= 12);
  for (const ev of board.events) {
    for (const m of ev.markets) {
      const open = m.selections.filter((s) => s.open);
      if (open.length === m.selections.length) {
        const book = open.reduce((s, x) => s + 1000 / x.priceE3, 0);
        assert.ok(book > 1.0 && book < 1.12, `${ev.sport} ${m.key} book ${book}`);
      }
    }
  }
  const seen = new Map();
  let settled = 0;
  for (let i = 0; i < 400; i++) {
    for (const ev of board.events) if (ev.status !== 'finished') seen.set(ev.id, JSON.parse(JSON.stringify(ev.markets)));
    now += 3000;
    const { finished } = advanceBoard(board, rand, now);
    for (const ev of finished) {
      for (const m of seen.get(ev.id) || []) {
        const results = m.selections.map((s) => settleLeg(ev, { market: m.key, selection: s.key, line: m.line }));
        assert.equal(results.filter((r) => r === 'won').length, 1, `${ev.sport} ${m.key} has exactly one winner`);
        settled++;
      }
    }
  }
  assert.ok(settled > 30);
  const live = board.events.find((e) => e.status !== 'finished' && e.suspended === 0 && e.markets[0].selections[0].open);
  const q = quoteLeg(board, { eventId: live.id, market: live.markets[0].key, selection: live.markets[0].selections[0].key });
  assert.ok(q.priceE3 >= 1010);
  assert.equal(quoteLeg(board, { eventId: 'nope', market: 'x', selection: 'y' }), null);
  assert.equal(combinedPriceE3([{ priceE3: 2000 }, { priceE3: 1500 }, { priceE3: 3000, status: 'void' }]), 3000);
});

test('sportsbook: prices paused after a goal are told apart from a selection that has closed', () => {
  const rand = prng(7);
  let now = 1_700_000_000_000;
  const board = createBoard(rand, now);
  const ev = board.events.find((e) => e.sport === 'football' && e.status === 'live' && e.markets[0].selections.every((s) => s.open));
  const other = board.events.find((e) => e.sport === 'basketball' && e.status !== 'finished');
  const pick = (e, mi = 0, si = 0) => ({ eventId: e.id, market: e.markets[mi].key, selection: e.markets[mi].selections[si].key, priceE3: e.markets[mi].selections[si].priceE3, line: e.markets[mi].line, eventName: `${e.home} v ${e.away}`, selectionName: e.markets[mi].selections[si].name, open: true });
  const leg = pick(ev);
  const sel = ev.markets[0].selections[0];
  assert.equal(legState(board, leg), 'open');
  assert.deepEqual(syncLeg(board, leg), { ...leg, open: true, paused: false });
  assert.equal(pausedLine([leg]), '');

  // A goal pauses the prices on its match. The leg is paused, not closed: nothing is quoted on it, it keeps
  // its place on the slip, and the slip says what is happening without telling the player to remove it.
  ev.suspended = 1;
  assert.equal(legState(board, leg), 'paused');
  assert.equal(quoteLeg(board, leg), null, 'nothing is quoted while prices are paused');
  const waiting = syncLeg(board, leg);
  assert.deepEqual([waiting.open, waiting.paused, waiting.priceE3], [false, true, leg.priceE3]);
  const line = pausedLine([pick(other), waiting]);
  assert.equal(line, `Prices are paused on ${leg.eventName} while they are worked out again. You can place this slip when they are back.`);
  assert.doesNotMatch(line, /closed|remove|no longer/i);
  assert.equal(pausedLine([waiting, { ...waiting, selection: 'draw' }, { ...pick(other), paused: true }]), `Prices are paused on ${leg.eventName} and ${other.home} v ${other.away} while they are worked out again. You can place this slip when they are back.`, 'each match is named once');

  // The pause ends by itself, and the leg is open again at the price now on the board.
  ev.suspended = 0;
  sel.priceE3 += 250;
  const back = syncLeg(board, waiting);
  assert.deepEqual([back.open, back.paused, back.priceE3], [true, false, leg.priceE3 + 250]);
  assert.equal(quoteLeg(board, back).priceE3, leg.priceE3 + 250);
  // Its return is read out once, with the new price. Nothing is read out for a selection that was not
  // waiting, one that is still waiting, or one that closed while it waited.
  assert.equal(resumedLine([pick(other), waiting], [pick(other), back]), `Prices are back. ${ev.home} is now ${((leg.priceE3 + 250) / 1000).toFixed(2)}.`);
  assert.equal(resumedLine([leg], [back]), '');
  assert.equal(resumedLine([waiting], [waiting]), '');
  assert.equal(resumedLine([waiting], [{ ...waiting, paused: false }]), '');
  assert.equal(resumedLine([waiting], []), '');

  // Closed is for what a wait will not bring back: a selection that is not on offer (paused or not), a
  // market that has moved to another line, an event that is over, and one that has gone from the board.
  sel.open = false;
  assert.equal(legState(board, leg), 'closed');
  ev.suspended = 1;
  assert.equal(legState(board, leg), 'closed', 'a selection that is not on offer is closed even while prices are paused');
  assert.deepEqual([syncLeg(board, back).open, syncLeg(board, back).paused], [false, false]);
  ev.suspended = 0;
  sel.open = true;
  const handicap = pick(other, 1);
  assert.equal(syncLeg(board, handicap).open, true);
  assert.equal(legState(board, { ...handicap, line: handicap.line + 1 }), 'open', 'the server asks the player about a moved line, so it is not closed there');
  assert.deepEqual([syncLeg(board, { ...handicap, line: handicap.line + 1 }).open, syncLeg(board, { ...handicap, line: handicap.line + 1 }).paused], [false, false], 'on the slip a selection is held at its line');
  ev.status = 'finished';
  assert.equal(legState(board, leg), 'closed');
  ev.status = 'live';
  assert.equal(legState(board, { eventId: 'nope', market: 'x', selection: 'y' }), 'closed');
  assert.deepEqual([syncLeg(board, { eventId: 'nope', market: 'x', selection: 'y', priceE3: 2000 }).open, syncLeg(board, { eventId: 'nope', market: 'x', selection: 'y', priceE3: 2000 }).priceE3], [false, 2000]);

  // Played forward, every goal pauses its match for one tick and no longer: a pause always ends in open
  // prices or in full time, never in a slip left waiting.
  let goals = 0;
  for (let i = 0; i < 400; i++) {
    const was = new Map(board.events.map((e) => [e.id, { suspended: e.suspended, total: e.score.home + e.score.away }]));
    now += 3000;
    advanceBoard(board, rand, now);
    for (const e of board.events) {
      const before = was.get(e.id);
      if (!before || e.sport !== 'football') continue;
      const scored = e.score.home + e.score.away > before.total;
      if (e.status === 'finished') { assert.equal(e.suspended, 0); continue; }
      assert.equal(e.suspended > 0, scored, `${e.id}: prices are paused on the tick of a goal and only then`);
      const state = legState(board, { eventId: e.id, market: e.markets[0].key, selection: e.markets[0].selections.find((s) => s.open)?.key });
      if (e.markets[0].selections.some((s) => s.open)) assert.equal(state, scored ? 'paused' : 'open');
      if (scored) goals++;
    }
  }
  assert.ok(goals > 10, `the feed should have scored some goals, it scored ${goals}`);
});

test('preview engine: a bet sent while prices are paused is refused as paused, charges nothing, and can be placed once they are back', async () => {
  const { createLocalApi } = await import('../web/local/engine.js');
  const api = createLocalApi();
  try {
    // Matches that have not started: the engine's own ticker leaves them alone while the test runs.
    const [a, b] = api._board().events.filter((e) => e.status === 'scheduled' && e.markets[0].selections.every((s) => s.open));
    const leg = (e) => ({ eventId: e.id, market: e.markets[0].key, selection: e.markets[0].selections[0].key, priceE3: e.markets[0].selections[0].priceE3, line: e.markets[0].line });
    const balance = (await api.call('auth.me')).user.balance;
    a.suspended = 1;
    await assert.rejects(api.call('sports.place', { kind: 'single', legs: [leg(b), leg(a)], stake: 500 }), (err) => {
      assert.equal(err.code, 'SELECTION_PAUSED');
      assert.deepEqual(err.paused, [1]);
      assert.match(err.message, /^Prices are paused on one of your selections\. Nothing has been placed\./);
      return true;
    });
    assert.equal((await api.call('auth.me')).user.balance, balance, 'nothing is charged');
    assert.equal((await api.call('sports.bets')).length, 0, 'and no part of the slip is placed');
    assert.equal((await api.call('sports.board')).events.find((e) => e.id === a.id).suspended, 1, 'the board says the prices are paused');
    // A closed selection has to come off the slip whatever else is waiting, so that is said first.
    await assert.rejects(api.call('sports.place', { kind: 'single', legs: [leg(a), { eventId: 'nope', market: 'x', selection: 'y', priceE3: 2000 }], stake: 500 }), (err) => {
      assert.equal(err.code, 'SELECTION_CLOSED');
      assert.deepEqual(err.closed, [1]);
      return true;
    });
    a.suspended = 0;
    const placed = await api.call('sports.place', { kind: 'single', legs: [leg(b), leg(a)], stake: 500 });
    assert.equal(placed.bets.length, 2);
    assert.equal(placed.balance, balance - 1000);
  } finally {
    api.stop();
  }
});

test('spoken lines: each result in one line, and a return of the stake or less is never called a win', () => {
  assert.equal(verdictText({ stake: 100, payout: 250 }), 'Returned 2.50 on a 1.00 stake');
  assert.equal(verdictText({ stake: 100, payout: 100 }), 'Returned 1.00 of your 1.00 stake');
  assert.equal(verdictText({ stake: 100, payout: 40 }), 'Returned 0.40 of your 1.00 stake');
  assert.equal(verdictText({ stake: 100, payout: 0 }), 'No return on this one');

  const down = { net: -300 };
  const dice = { game: 'dice', stake: 100, payout: 0, result: { roll: 37.42, win: false }, params: { target: 50.5, direction: 'over' } };
  const mines = (over) => ({ game: 'mines', status: 'open', stake: 100, payout: 0, cashValue: 112, state: { mines: 3, picked: [0], outcome: null }, ...over });
  const hilo = (cards, over) => ({ game: 'hilo', status: 'open', stake: 100, payout: 0, cashValue: 150, state: { cards, steps: cards.length - 1, outcome: null }, ...over });
  const hand = (player, dealer, outcome, over) => ({ game: 'blackjack', status: outcome ? 'settled' : 'open', stake: 100, payout: 0, state: { player, dealer, outcome, playerTotal: blackjackTotal(player), dealerTotal: blackjackTotal(dealer) }, ...over });
  const seven = { rank: 7, suit: 0 }, queen = { rank: 12, suit: 1 }, three = { rank: 3, suit: 3 };
  const nine = { rank: 9, suit: 3 }, king = { rank: 13, suit: 2 }, six = { rank: 6, suit: 1 }, ace = { rank: 1, suit: 0 };

  const lines = {
    diceLost: [resultLine(dice, down), 'Rolled 37.42, needing over 50.50. No return on this one. Session net −3.00.'],
    dicePaid: [resultLine({ ...dice, payout: 196, result: { roll: 80, win: true } }, { net: 96 }), 'Rolled 80.00, needing over 50.50. Returned 1.96 on a 1.00 stake. Session net +0.96.'],
    crashLost: [resultLine({ game: 'crash', roundId: 12, status: 'lost', stake: 100, payout: 0 }, down), 'Round 12 stopped before you left. No return on this one. Session net −3.00.'],
    minesStart: [roundLine(mines({ state: { mines: 3, picked: [] } }), null, down), '3 mines are hidden under 25 tiles. Turn a tile to begin.'],
    minesOne: [roundLine(mines({ state: { mines: 1, picked: [] } }), null, down), '1 mine is hidden under 25 tiles. Turn a tile to begin.'],
    minesSafe: [roundLine(mines(), { type: 'pick', tile: 0 }, down), 'Tile 1 is safe. Worth 1.12 now.'],
    minesBust: [roundLine(mines({ status: 'settled', state: { mines: 3, picked: [], outcome: 'bust', hit: 4 } }), { type: 'pick', tile: 4 }, down), 'Tile 5 was a mine. No return on this one. Session net −3.00.'],
    minesTaken: [roundLine(mines({ status: 'settled', payout: 112, state: { mines: 3, picked: [0], outcome: 'cashed' } }), { type: 'cashout' }, { net: 12 }), 'Returned 1.12 on a 1.00 stake. Session net +0.12.'],
    hiloStart: [roundLine(hilo([seven]), null, down), 'Your first card is the 7 of spades. Call the next card.'],
    hiloRight: [roundLine(hilo([seven, queen]), { type: 'hi' }, down), 'The queen of hearts. 1 right, worth 1.50 now.'],
    hiloBust: [roundLine(hilo([seven, three], { status: 'settled', state: { cards: [seven, three], steps: 1, outcome: 'bust' } }), { type: 'hi' }, down), 'The 3 of clubs. Wrong call. No return on this one. Session net −3.00.'],
    dealt: [roundLine(hand([nine, king], [six], null), null, down), 'You have the 9 of clubs and the king of diamonds, 19. The dealer shows the 6 of hearts.'],
    dealtSoft: [roundLine(hand([ace, six], [six], null), null, down), 'You have the ace of spades and the 6 of hearts, soft 17. The dealer shows the 6 of hearts.'],
    hit: [roundLine(hand([nine, six, three], [six], null), { type: 'hit' }, down), 'You drew the 3 of clubs. You have 18.'],
    hitBust: [roundLine(hand([nine, six, king], [six], 'bust'), { type: 'hit' }, down), 'You drew the king of diamonds. You have 25. Over 21. No return on this one. Session net −3.00.'],
    stoodLost: [roundLine(hand([nine, king], [king, king], 'lose'), { type: 'stand' }, down), 'You have 19, the dealer has 20. The dealer wins this hand. No return on this one. Session net −3.00.'],
    stoodTied: [roundLine(hand([nine, king], [king, nine], 'push', { payout: 100 }), { type: 'stand' }, { net: 0 }), 'You have 19, the dealer has 19. A tie: your stake comes back. Returned 1.00 of your 1.00 stake. Session net 0.00.'],
    natural: [roundLine(hand([ace, king], [king, nine], 'blackjack', { payout: 250 }), null, { net: 150 }), 'You have the ace of spades and the king of diamonds, 21. The dealer has 19. Blackjack, paid 3 to 2. Returned 2.50 on a 1.00 stake. Session net +1.50.'],
  };
  for (const [name, [line, expected]] of Object.entries(lines)) assert.equal(line, expected, name);
  for (const name of ['diceLost', 'crashLost', 'minesBust', 'hiloBust', 'hitBust', 'stoodLost', 'stoodTied']) {
    assert.doesNotMatch(lines[name][0].replace('The dealer wins this hand', ''), /\b(win|wins|won|winner|winning|congratulations|well done)\b/i, name);
  }

  assert.equal(cardName({ rank: 11, suit: 2 }), 'jack of diamonds');
  assert.equal(waitLine(4200), 'The next game can start in 5 seconds.');
  assert.equal(waitLine(900), 'The next game can start in 1 second.');
});

test('grid keys: arrows follow the grid as drawn, Home and End find the ends, and no other key is taken', () => {
  // Boxes as the browser would report them. A band is one block of equal cells: `count` of them, `across` to a row.
  const layout = (width, bands, { height = 38, gap = 3, between = 6 } = {}) => {
    const boxes = [];
    let top = 0;
    for (const [count, across] of bands) {
      const w = (width - (across - 1) * gap) / across;
      for (let i = 0; i < count; i++) {
        const left = (i % across) * (w + gap), t = top + Math.floor(i / across) * (height + gap);
        boxes.push({ left, top: t, right: left + w, bottom: t + height });
      }
      top += Math.ceil(count / across) * (height + gap) - gap + between;
    }
    return boxes;
  };
  // Press keys one after another and say where focus ends up. 'Ctrl+End' holds Ctrl.
  const walk = (boxes, from, ...keys) => keys.reduce((at, key) => {
    const ctrlKey = key.startsWith('Ctrl+');
    return nextCell(boxes, at, key.replace('Ctrl+', ''), { ctrlKey });
  }, from);

  // Mines: five by five. Tile numbers on screen are one more than these.
  const mines = layout(360, [[25, 5]], { height: 66.4, gap: 6 });
  assert.equal(walk(mines, 0, 'ArrowRight'), 1);
  assert.equal(walk(mines, 1, 'ArrowDown'), 6);
  assert.equal(walk(mines, 6, 'End'), 9);
  assert.equal(walk(mines, 9, 'ArrowRight'), 10, 'Right at the end of a row carries on into the next');
  assert.equal(walk(mines, 10, 'ArrowLeft'), 9, 'and Left goes back');
  assert.equal(walk(mines, 12, 'Home'), 10);
  assert.equal(walk(mines, 12, 'ArrowUp', 'ArrowUp', 'ArrowUp'), 2, 'Up stops at the top row');
  assert.equal(walk(mines, 12, 'Ctrl+End'), 24);
  assert.equal(walk(mines, 24, 'ArrowDown', 'ArrowRight'), 24, 'nowhere to go from the last tile');
  assert.equal(walk(mines, 24, 'Ctrl+Home'), 0);
  assert.equal(walk(mines, 0, 'ArrowUp', 'ArrowLeft', 'Home'), 0, 'nowhere to go from the first tile');
  for (let i = 0; i < 25; i++) for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
    const to = nextCell(mines, i, key);
    assert.ok(Number.isInteger(to) && to >= 0 && to < 25, `${key} from tile ${i + 1}`);
  }

  // Keno: eight across, five rows. The number on a button is one more than its place.
  const keno = layout(326, [[40, 8]], { height: 37.25, gap: 4 });
  assert.equal(walk(keno, 0, 'ArrowRight', 'ArrowRight', 'ArrowDown'), 10);
  assert.equal(walk(keno, 10, 'End', 'ArrowRight'), 16);
  assert.equal(walk(keno, 39, 'ArrowUp'), 31);
  assert.equal(walk(keno, 3, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'), 35, 'Down stops at the bottom row');
  // Every number can be reached with Right alone, and with Left alone coming back.
  let at = 0;
  for (let n = 1; n < 40; n++) { at = nextCell(keno, at, 'ArrowRight'); assert.equal(at, n); }
  for (let n = 38; n >= 0; n--) { at = nextCell(keno, at, 'ArrowLeft'); assert.equal(at, n); }

  // Roulette. Places: 0 is zero, 1 to 36 the numbers, 37 to 39 the dozens, 40 to 42 the columns,
  // 43 to 48 low, even, red, black, odd, high. On a phone the numbers are six across and the last six
  // bets sit in two rows of three; on a desk the numbers are twelve across and those six are one row.
  const phone = layout(326, [[1, 1], [36, 6], [3, 3], [3, 3], [6, 3]]);
  const desk = layout(600, [[1, 1], [36, 12], [3, 3], [3, 3], [6, 6]]);
  assert.equal(phone.length, 49);
  assert.equal(walk(phone, 0, 'ArrowDown'), 3, 'below the middle of the zero');
  assert.equal(walk(phone, 3, 'ArrowDown', 'ArrowRight', 'End', 'ArrowRight'), 13);
  assert.equal(walk(phone, 5, 'ArrowUp'), 0);
  assert.equal(walk(phone, 31, 'ArrowDown'), 37, 'a dozen sits under two numbers on a phone');
  assert.equal(walk(phone, 34, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'), 47, 'down the middle to Odd');
  assert.equal(walk(phone, 48, 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'), 35, 'up the right-hand side to 35');
  assert.equal(walk(phone, 45, 'Home'), 43);
  assert.equal(walk(phone, 43, 'End', 'ArrowRight'), 46, 'Red is the end of its row on a phone');
  assert.equal(walk(phone, 20, 'Ctrl+End'), 48);
  assert.equal(walk(phone, 20, 'Ctrl+Home', 'ArrowLeft', 'ArrowUp', 'End'), 0);
  assert.equal(walk(phone, 1, 'ArrowLeft'), 0);
  assert.equal(walk(desk, 0, 'ArrowDown', 'ArrowDown', 'ArrowDown'), 30, 'the same key takes a different path on a desk');
  assert.equal(walk(desk, 30, 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown'), 45, '13 to 24, the middle column, Red, and no further');
  assert.equal(walk(desk, 12, 'ArrowDown'), 24);
  assert.equal(walk(desk, 25, 'ArrowDown'), 37, 'a dozen sits under four numbers on a desk');
  assert.equal(walk(desk, 28, 'ArrowDown'), 37);
  assert.equal(walk(desk, 29, 'ArrowDown'), 38);
  assert.equal(walk(desk, 43, 'ArrowUp'), 40);
  assert.equal(walk(desk, 46, 'ArrowUp'), 41);
  assert.equal(walk(desk, 48, 'ArrowUp', 'ArrowUp', 'ArrowUp'), 34);
  assert.equal(walk(desk, 30, 'Home'), 25);
  assert.equal(walk(desk, 30, 'End'), 36);
  assert.equal(walk(desk, 45, 'Home', 'End'), 48, 'all six are one row on a desk');
  // Up then Down, or Down then Up, never leaves the table and never throws, from any place at either width.
  for (const table of [phone, desk]) for (let i = 0; i < 49; i++) for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
    const to = nextCell(table, i, key);
    assert.ok(Number.isInteger(to) && to >= 0 && to < 49, `${key} from place ${i}`);
  }

  // It goes by where the cells are drawn, not by their order in the page.
  const [left, right] = layout(100, [[2, 2]]);
  assert.equal(nextCell([right, left], 1, 'ArrowRight'), 0);
  assert.equal(nextCell([right, left], 0, 'Home'), 1);

  // Keys that are not ours come back null, so the page and the screen reader keep them. Nothing here ever
  // presses a cell: turning a tile, picking a number and placing a chip stay with Enter and Space.
  for (const key of ['Enter', ' ', 'Tab', 'Escape', 'PageDown', 'PageUp', 'a', '5']) assert.equal(nextCell(mines, 12, key), null, key);
  for (const held of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) assert.equal(nextCell(mines, 12, 'ArrowDown', { [held]: true }), null, `${held} with an arrow`);
  for (const held of ['altKey', 'shiftKey']) assert.equal(nextCell(mines, 12, 'End', { [held]: true }), null, `${held} with End`);
  assert.equal(nextCell(mines, 12, 'End', { ctrlKey: true, altKey: true }), null, 'a screen reader chord');
  assert.equal(nextCell(mines, 12, 'End', { metaKey: true }), 24);
  assert.equal(nextCell(mines, 99, 'ArrowDown'), null, 'a place that is not in the grid');
  assert.equal(nextCell([], 0, 'ArrowDown'), null);
});

test('dialogs: Tab goes round the controls inside and never leaves, and the whole page behind is found', () => {
  // Three controls. Tab from the last goes to the first, and Shift+Tab from the first goes to the last.
  assert.equal(tabTo(3, 2, false), 0);
  assert.equal(tabTo(3, 0, true), 2);
  // Anywhere else among them, the browser's own next stop is already inside the dialog: the key is left alone.
  assert.equal(tabTo(3, 0, false), null);
  assert.equal(tabTo(3, 1, false), null);
  assert.equal(tabTo(3, 1, true), null);
  assert.equal(tabTo(3, 2, true), null);
  // Focus on the title, or lost: Tab goes to the first control and Shift+Tab to the last.
  assert.equal(tabTo(3, -1, false), 0);
  assert.equal(tabTo(3, -1, true), 2);
  assert.equal(tabTo(3, 7, false), 0, 'a place that is not in the dialog counts as lost');
  // One control: both keys stay on it. None: the keyboard stays on the title (-1).
  assert.equal(tabTo(1, 0, false), 0);
  assert.equal(tabTo(1, 0, true), 0);
  assert.equal(tabTo(0, -1, false), -1);
  assert.equal(tabTo(0, -1, true), -1);
  assert.equal(tabTo(0, 0, false), -1);
  // Whatever the state, the answer is a place in the dialog or its title, and the key is only left to the
  // browser when the browser's next stop is inside the dialog too.
  for (let count = 0; count <= 6; count++) for (let at = -1; at <= count; at++) for (const shift of [false, true]) {
    const to = tabTo(count, at, shift);
    const where = `${count} controls, focus at ${at}, ${shift ? 'Shift+Tab' : 'Tab'}`;
    if (to === null) assert.ok(shift ? at > 0 && at < count : at >= 0 && at < count - 1, where);
    else assert.ok(Number.isInteger(to) && to >= -1 && to < Math.max(count, 0) && (to >= 0 || count === 0), where);
  }

  // The page as it is built: a frame holding the bars, the page, the tabs, a dialog of its own, and the
  // two live regions; and a dialog deep inside the page.
  const node = (name, ...children) => { const el = { name, children, parentElement: null }; for (const c of children) c.parentElement = el; return el; };
  const inPage = node('dialog in the page', node('its button'));
  const inFrame = node('dialog in the frame', node('its button'));
  const body = node('body',
    node('app', node('frame',
      node('top bar', node('balance')), node('session strip'),
      node('body row', node('rail', node('rail link')), node('column', node('main', node('heading'), inPage, node('form', node('field'))), node('footer', node('footer link')))),
      node('tabs', node('tab')), inFrame, node('messages'), node('spoken line'))),
    node('script'));
  const names = (list) => list.map((el) => el.name);
  assert.deepEqual(names(outside(inPage, body)), ['heading', 'form', 'footer', 'rail', 'top bar', 'session strip', 'tabs', 'dialog in the frame', 'messages', 'spoken line', 'script']);
  assert.deepEqual(names(outside(inFrame, body)), ['top bar', 'session strip', 'body row', 'tabs', 'messages', 'spoken line', 'script']);
  // Between them, the dialog and what was found account for every part of the page, and nothing found
  // holds the dialog: switching the found parts off leaves the dialog working and nothing else.
  for (const dialog of [inPage, inFrame]) {
    const found = new Set(outside(dialog, body));
    const up = (el) => { const chain = []; for (let n = el; n; n = n.parentElement) chain.push(n); return chain; };
    for (const el of up(dialog)) assert.ok(!found.has(el), `${el.name} holds the dialog and must stay on`);
    const all = (el) => [el, ...el.children.flatMap(all)];
    for (const el of all(body)) {
      const chain = up(el);
      const inside = chain.includes(dialog), holds = up(dialog).includes(el), off = chain.some((n) => found.has(n));
      assert.ok(inside || holds ? !off : off, `${el.name} behind "${dialog.name}"`);
    }
  }
  assert.deepEqual(outside(body, body), [], 'nothing is outside the top itself');
  assert.deepEqual(outside(node('loose'), body), [], 'something not on the page has nothing around it');
});
