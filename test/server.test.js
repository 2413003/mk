// End-to-end tests over real HTTP against an in-memory database: the same path a browser takes.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { createCore } from '../server/core.js';
import { createApp } from '../server/app.js';
import { commit, makeRng, crashPointE2 } from '../web/shared/fair.js';
import { settleInstant, configFor, GAMES, CRASH } from '../web/shared/games.js';
import { HOUR, MIN } from '../web/shared/rules.js';

let core, server, base;
const adminPassword = randomBytes(12).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  core = await createCore({
    dataDir: 'memory', startLoops: false, pacingMs: 0,
    admin: { email: 'ops@example.test', password: adminPassword },
    crash: { bettingMs: 120, cooldownMs: 30, tickMs: 20, chainLength: 60 },
    rateLimit: { perMinute: 100000, authPerMinute: 1000 },
  });
  server = createApp(core).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await core.close();
});

function client() {
  let cookie = '';
  const call = async (name, body = {}, headers = { 'x-requested-with': 'counterfoil' }) => {
    const res = await fetch(`${base}/api/${name.replace('.', '/')}`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie, ...headers }, body: JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const json = await res.json();
    return { status: res.status, ...json };
  };
  const ok = async (name, body) => {
    const r = await call(name, body);
    assert.equal(r.ok, true, `${name} failed: ${JSON.stringify(r.error)}`);
    return r.data;
  };
  const fail = async (name, body, code) => {
    const r = await call(name, body);
    assert.equal(r.ok, false, `${name} should have failed with ${code}`);
    assert.equal(r.error.code, code, `${name}: ${JSON.stringify(r.error)}`);
    return r.error;
  };
  return { call, ok, fail };
}

let serial = 0;
async function newPlayer({ verify = true, limit = true, deposit = 50000 } = {}) {
  const c = client();
  const email = `player${++serial}@example.test`;
  const password = randomBytes(9).toString('hex');
  await c.ok('auth.register', { email, password, displayName: `Player ${serial}`, dob: '1990-05-01', country: 'GB', acceptTerms: true });
  if (verify) await c.ok('identity.verify', { fullName: 'Test Player', address: '1 Test Street', postcode: 'TE5 7ST' });
  if (verify && limit) await c.ok('limits.decline');
  if (verify && limit && deposit) await c.ok('cashier.deposit', { amount: deposit });
  return Object.assign(c, { email, password });
}

test('requests without the anti-forgery header are refused', async () => {
  const c = client();
  const r = await c.call('auth.me', {}, {});
  assert.equal(r.status, 400);
});

test('registration: age gate, country gate, duplicate email', async () => {
  const c = client();
  const young = new Date(Date.now() - 17 * 365 * 24 * HOUR).toISOString().slice(0, 10);
  await c.fail('auth.register', { email: 'kid@example.test', password: 'long-enough-pw', displayName: 'Kid', dob: young, country: 'GB', acceptTerms: true }, 'UNDERAGE');
  await c.fail('auth.register', { email: 'abroad@example.test', password: 'long-enough-pw', displayName: 'Abroad', dob: '1990-01-01', country: 'FR', acceptTerms: true }, 'NOT_AVAILABLE');
  await c.fail('auth.register', { email: 'short@example.test', password: 'short', displayName: 'Short', dob: '1990-01-01', country: 'GB', acceptTerms: true }, 'WEAK_PASSWORD');
  const p = await newPlayer({ verify: false });
  await c.fail('auth.register', { email: p.email, password: 'long-enough-pw', displayName: 'Again', dob: '1990-01-01', country: 'GB', acceptTerms: true }, 'EMAIL_TAKEN');
  const meOut = await p.ok('auth.me');
  assert.equal(meOut.user.kycStatus, 'unverified');
  assert.equal(meOut.config.demo, true);
  assert.equal(meOut.config.licence, null);
});

test('nothing can be staked or deposited before identity is confirmed', async () => {
  const p = await newPlayer({ verify: false });
  await p.fail('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }, 'VERIFY_FIRST');
  await p.fail('cashier.deposit', { amount: 1000 }, 'VERIFY_FIRST');
  await p.fail('identity.verify', { fullName: '', address: '', postcode: '' }, 'NOT_VERIFIED');
  await p.ok('identity.verify', { fullName: 'Test Player', address: '1 Test Street', postcode: 'TE5 7ST' });
});

test('first deposit needs a limit decision; deposit limits hold', async () => {
  const p = await newPlayer({ limit: false });
  await p.fail('cashier.deposit', { amount: 1000 }, 'SET_LIMIT_FIRST');
  await p.ok('limits.set', { kind: 'deposit', period: 'day', amount: 20000 });
  await p.ok('cashier.deposit', { amount: 10000 });
  const err = await p.fail('cashier.deposit', { amount: 15000 }, 'DEPOSIT_LIMIT');
  assert.equal(err.room, 10000);
  const { limits } = await p.ok('limits.view');
  assert.equal(limits.deposit.day.used, 10000);

  // Raising waits 24 hours and then needs confirming; lowering is immediate.
  const up = await p.ok('limits.set', { kind: 'deposit', period: 'day', amount: 50000 });
  assert.equal(up.change.applies, 'later');
  await p.fail('limits.confirm', { kind: 'deposit', period: 'day' }, 'COOLING_OFF');
  const down = await p.ok('limits.set', { kind: 'deposit', period: 'day', amount: 15000 });
  assert.equal(down.change.applies, 'now');
  assert.equal(down.limits.deposit.day.amount, 15000);
});

test('every instant game settles, and each result can be re-derived from the revealed seed', async () => {
  const p = await newPlayer();
  const plays = [
    ['dice', 100, { target: 50.5, direction: 'over' }],
    ['limbo', 100, { target: 2 }],
    ['plinko', 100, { rows: 12, risk: 'medium' }],
    ['keno', 100, { picks: [1, 7, 13, 22, 40] }],
    ['wheel', 100, { risk: 'high' }],
    ['roulette', 300, { bets: [{ type: 'red', amount: 100 }, { type: 'straight', value: 7, amount: 100 }, { type: 'dozen', value: 1, amount: 100 }] }],
  ];
  const placed = [];
  let balance = 50000;
  for (const [game, stake, params] of plays) {
    const out = await p.ok('casino.play', { game, stake, params });
    balance += out.bet.payout - out.bet.stake;
    assert.equal(out.balance, balance, `${game} balance`);
    placed.push(out.bet);
  }
  const before = await p.ok('casino.bet', { id: placed[0].id });
  assert.equal(before.fair.serverSeed, null, 'the server seed stays hidden while its pair is in use');
  const seeds = await p.ok('fair.rotate', { clientSeed: 'my-own-seed' });
  const revealed = seeds.previous[0];
  assert.equal(commit(revealed.serverSeed), revealed.hash);
  assert.equal(seeds.current.clientSeed, 'my-own-seed');
  for (const bet of placed) {
    const detail = await p.ok('casino.bet', { id: bet.id });
    assert.equal(detail.fair.serverSeed, revealed.serverSeed);
    const again = settleInstant(bet.game, makeRng(detail.fair.serverSeed, detail.fair.clientSeed, detail.fair.nonce), detail.params, bet.stake, configFor(bet.game));
    assert.equal(again.payout, bet.payout, `${bet.game} payout re-derives`);
    assert.deepEqual(again.result, detail.result, `${bet.game} result re-derives`);
  }
  const history = await p.ok('casino.history', { limit: 10 });
  assert.equal(history.length, plays.length);
});

test('round games: mines, hi-lo and blackjack play through and pay correctly', async () => {
  const p = await newPlayer();

  // Mines: one open round blocks every other game until it is finished.
  let r = await p.ok('casino.start', { game: 'mines', stake: 200, params: { mines: 3 } });
  assert.equal(r.round.status, 'open');
  assert.ok(!JSON.stringify(r.round).includes('secret'));
  await p.fail('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }, 'ROUND_OPEN');
  await p.fail('fair.rotate', {}, 'ROUND_OPEN');
  assert.equal((await p.ok('casino.open')).round.id, r.round.id);
  const roundId = r.round.id;
  let tile = 0;
  while (r.round.status === 'open' && r.round.state.picked.length < 2) {
    r = await p.ok('casino.act', { roundId, action: { type: 'pick', tile: tile++ } });
  }
  if (r.round.status === 'open') {
    const value = r.round.cashValue;
    r = await p.ok('casino.act', { roundId, action: { type: 'cashout' } });
    assert.equal(r.round.payout, value);
    assert.equal(r.round.state.minesAt.length, 3);
  } else {
    assert.equal(r.round.payout, 0);
  }
  await p.fail('casino.act', { roundId, action: { type: 'cashout' } }, 'ROUND_OVER');

  // Hi-Lo
  r = await p.ok('casino.start', { game: 'hilo', stake: 100, params: {} });
  const first = r.round.state.cards[0].rank;
  r = await p.ok('casino.act', { roundId: r.round.id, action: { type: first >= 7 ? 'lo' : 'hi' } });
  if (r.round.status === 'open') r = await p.ok('casino.act', { roundId: r.round.id, action: { type: 'cashout' } });
  assert.equal(r.round.status, 'settled');

  // Blackjack: several hands, standing on 17 or more, doubling on 11.
  for (let i = 0; i < 12; i++) {
    r = await p.ok('casino.start', { game: 'blackjack', stake: 100, params: {} });
    while (r.round.status === 'open') {
      const total = r.round.state.playerTotal.total;
      const move = total === 11 && r.round.actions.includes('double') ? 'double' : total < 17 ? 'hit' : 'stand';
      r = await p.ok('casino.act', { roundId: r.round.id, action: { type: move } });
    }
    const s = r.round.state;
    const expected = { win: 200 * s.stakeUnits, push: 100 * s.stakeUnits, blackjack: 250, lose: 0, bust: 0, 'dealer-blackjack': 0 }[s.outcome];
    assert.equal(r.round.payout, expected, `blackjack ${s.outcome}`);
    assert.equal(r.round.stake, 100 * s.stakeUnits);
  }
  assert.equal((await p.ok('casino.open')).round, null);
});

test('pacing: the next game cannot start within five seconds of the last', async () => {
  const p = await newPlayer();
  core.config.profile.casino.minCycleMs = 5000;
  try {
    await p.ok('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } });
    const err = await p.fail('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }, 'TOO_SOON');
    assert.ok(err.waitMs > 4000 && err.waitMs <= 5000);
    await p.fail('casino.start', { game: 'mines', stake: 100, params: { mines: 3 } }, 'TOO_SOON');
    core.clock.advance(5001);
    await p.ok('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } });
  } finally {
    core.config.profile.casino.minCycleMs = 0;
  }
});

test('loss limits stop a stake that could pass them', async () => {
  const p = await newPlayer();
  await p.ok('limits.set', { kind: 'loss', period: 'day', amount: 500 });
  const err = await p.fail('casino.play', { game: 'dice', stake: 600, params: { target: 50, direction: 'over' } }, 'LOSS_LIMIT');
  assert.equal(err.room, 500);
  await p.ok('casino.play', { game: 'dice', stake: 400, params: { target: 50, direction: 'over' } });
});

test('stakes outside the table limits or beyond the balance are refused before any money moves', async () => {
  const p = await newPlayer({ deposit: 1000 });
  await p.fail('casino.play', { game: 'dice', stake: 5, params: { target: 50, direction: 'over' } }, 'BAD_STAKE');
  await p.fail('casino.play', { game: 'dice', stake: 2000000, params: { target: 50, direction: 'over' } }, 'BAD_STAKE');
  await p.fail('casino.play', { game: 'dice', stake: 5000, params: { target: 50, direction: 'over' } }, 'NOT_ENOUGH');
  await p.fail('casino.play', { game: 'dice', stake: 100, params: { target: 99.5 } }, 'BAD_PARAMS');
  await p.fail('casino.play', { game: 'nope', stake: 100, params: {} }, 'UNKNOWN_GAME');
  assert.equal((await p.ok('auth.me')).user.balance, 1000);
});

test('crash: rounds run on the committed chain, bets settle, automatic exits pay exactly', async () => {
  const a = await newPlayer();
  const b = await newPlayer();
  const cfg = configFor('crash');
  // A round can fly for up to two minutes. Rather than wait, the test winds the clock forward once
  // it has done what it needs to in flight.
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  let wins = 0, losses = 0;
  try {
    for (let i = 0; i < 6; i++) {
      // Each round winds the clock on by more than three minutes, so a reminder falls due part-way through
      // the six, and a reminder that is due holds the next bet. The players answer theirs, as the page asks.
      await a.ok('limits.acknowledge');
      await b.ok('limits.acknowledge');
      await core.crash.step(); // open betting
      let st = await a.ok('crash.state');
      assert.equal(st.round.phase, 'betting');
      assert.equal(st.round.crashE2, null);
      assert.equal(st.round.seed, null);
      await a.ok('crash.bet', { stake: 100, autoE2: 101 });
      await a.fail('crash.bet', { stake: 100 }, 'ALREADY_IN');
      await a.fail('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }, 'ROUND_OPEN');
      await b.ok('crash.bet', { stake: 200 });
      await sleep(130);
      await core.crash.step(); // take off
      await b.fail('crash.bet', { stake: 100 }, 'BETTING_CLOSED');
      await sleep(190); // past 1.01×
      const manual = await b.call('crash.cashout');
      skew += 200000; // longer than any round can last
      await core.crash.step(); // land
      st = await a.ok('crash.state');
      assert.equal(st.round.phase, 'ended');
      assert.equal(commit(st.round.seed), st.round.hash);
      assert.equal(crashPointE2(st.round.seed, st.salt, cfg.edgeBp, CRASH.capE2), st.round.crashE2);
      assert.equal(st.myBet.status, st.round.crashE2 >= 101 ? 'won' : 'lost');
      if (st.myBet.status === 'won') { assert.equal(st.myBet.payout, 101); wins++; } else losses++;
      if (manual.ok) {
        assert.ok(manual.data.bet.cashedE2 < st.round.crashE2);
        assert.equal(manual.data.bet.payout, Math.floor((200 * manual.data.bet.cashedE2) / 100));
      } else {
        assert.equal(manual.error.code, 'TOO_LATE');
      }
      skew += 1000; // past the pause between rounds
    }
    assert.equal(wins + losses, 6);
    const st = await a.ok('crash.state');
    for (let i = 0; i + 1 < st.history.length; i++) {
      assert.equal(commit(st.history[i].seed), st.history[i + 1].seed, 'each round seed hashes to the previous round seed');
    }
    assert.equal((await a.ok('crash.history')).length, 6);
    assert.equal((await b.ok('crash.history')).length, 6);
  } finally {
    Date.now = realNow;
  }
});

test('sportsbook: singles and accumulators are struck at the quoted price and settled at full time', async () => {
  const p = await newPlayer();
  const board = await p.ok('sports.board');
  assert.equal(board.simulated, true);
  const pickable = board.events.filter((e) => e.status !== 'finished' && e.suspended === 0 && e.markets[0].selections.every((s) => s.open));
  assert.ok(pickable.length >= 3);
  const leg = (e, mi = 0, si = 0) => ({ eventId: e.id, market: e.markets[mi].key, selection: e.markets[mi].selections[si].key, priceE3: e.markets[mi].selections[si].priceE3, line: e.markets[mi].line });

  const wrong = { ...leg(pickable[0]), priceE3: 99990 };
  const moved = await p.fail('sports.place', { kind: 'single', legs: [wrong], stake: 500 }, 'PRICE_CHANGED');
  assert.equal(moved.quotes[0].priceE3, pickable[0].markets[0].selections[0].priceE3);
  const single = await p.ok('sports.place', { kind: 'single', legs: [wrong], stake: 500, acceptChanges: true });
  assert.equal(single.bets[0].priceE3, pickable[0].markets[0].selections[0].priceE3);
  assert.equal(single.balance, 50000 - 500);

  await p.fail('sports.place', { kind: 'acca', legs: [leg(pickable[0]), leg(pickable[0], 1)], stake: 500 }, 'SAME_EVENT');
  const acca = await p.ok('sports.place', { kind: 'acca', legs: [leg(pickable[1]), leg(pickable[2])], stake: 300 });
  assert.equal(acca.bets[0].kind, 'acca');
  assert.equal(acca.bets[0].priceE3, Math.round((pickable[1].markets[0].selections[0].priceE3 / 1000) * (pickable[2].markets[0].selections[0].priceE3 / 1000) * 1000));
  await p.fail('sports.place', { kind: 'single', legs: [{ eventId: 'nope', market: 'x', selection: 'y', priceE3: 2000 }], stake: 500 }, 'SELECTION_CLOSED');

  // Play the board forward until everything this player backed is decided.
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    for (let i = 0; i < 400; i++) {
      skew += 3000;
      await core.sports.tick();
      const bets = await p.ok('sports.bets');
      if (bets.every((x) => x.status !== 'open')) break;
    }
  } finally {
    Date.now = realNow;
  }
  const bets = await p.ok('sports.bets');
  assert.equal(bets.length, 2);
  let expected = 50000 - 500 - 300;
  for (const bet of bets) {
    assert.notEqual(bet.status, 'open');
    if (bet.status === 'won') { assert.equal(bet.payout, Math.floor((bet.stake * bet.priceE3) / 1000)); expected += bet.payout; }
    if (bet.status === 'lost') assert.equal(bet.payout, 0);
    for (const l of bet.legs) assert.ok(['won', 'lost', 'open'].includes(l.status));
  }
  assert.equal((await p.ok('auth.me')).user.balance, expected);
});

test('sportsbook: a bet sent while prices are paused is refused as paused, not as closed; nothing is charged, and it can be placed once they are back', async () => {
  const p = await newPlayer();
  const board = core.sports._board();
  const [a, b] = board.events.filter((e) => e.status !== 'finished' && e.suspended === 0 && e.markets[0].selections.every((s) => s.open));
  const leg = (e) => ({ eventId: e.id, market: e.markets[0].key, selection: e.markets[0].selections[0].key, priceE3: e.markets[0].selections[0].priceE3, line: e.markets[0].line });
  a.suspended = 1; // what a goal does: prices on the match are paused until the next tick
  try {
    const refused = await p.call('sports.place', { kind: 'single', legs: [leg(b), leg(a)], stake: 500 });
    assert.equal(refused.status, 409);
    assert.equal(refused.error.code, 'SELECTION_PAUSED');
    assert.deepEqual(refused.error.paused, [1], 'the reply says which selection is waiting');
    assert.match(refused.error.message, /^Prices are paused on one of your selections\. Nothing has been placed\./);
    assert.equal((await p.ok('auth.me')).user.balance, 50000, 'nothing is charged');
    assert.equal((await p.ok('sports.bets')).length, 0, 'and no part of the slip is placed');
    assert.equal((await p.ok('sports.board')).events.find((e) => e.id === a.id).suspended, 1, 'the board says the prices are paused');
    await p.fail('sports.place', { kind: 'acca', legs: [leg(a), leg(b)], stake: 500 }, 'SELECTION_PAUSED');
    // A closed selection has to come off the slip whatever else is waiting, so that is said first.
    const closed = await p.fail('sports.place', { kind: 'single', legs: [leg(a), { eventId: 'nope', market: 'x', selection: 'y', priceE3: 2000 }], stake: 500 }, 'SELECTION_CLOSED');
    assert.deepEqual(closed.closed, [1]);
  } finally {
    a.suspended = 0;
  }
  const placed = await p.ok('sports.place', { kind: 'single', legs: [leg(b), leg(a)], stake: 500 });
  assert.equal(placed.bets.length, 2);
  assert.equal(placed.balance, 50000 - 1000);
});

test('breaks and self-exclusion block play but never block a withdrawal', async () => {
  const p = await newPlayer();
  await p.fail('limits.break', { hours: 5 }, 'BAD_BREAK');
  await p.ok('limits.break', { hours: 24 });
  await p.fail('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }, 'TIME_OUT');
  await p.fail('cashier.deposit', { amount: 1000 }, 'TIME_OUT');
  await p.ok('cashier.withdraw', { amount: 1000 });

  const x = await newPlayer();
  await x.ok('limits.exclude', { months: 6 });
  assert.equal((await x.ok('auth.me')).user, null, 'self-exclusion signs the player out everywhere');
  await x.ok('auth.signin', { email: x.email, password: x.password });
  const meOut = await x.ok('auth.me');
  assert.equal(meOut.user.block.code, 'SELF_EXCLUDED');
  await x.fail('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }, 'SELF_EXCLUDED');
  const board = await x.ok('sports.board');
  const ev = board.events.find((e) => e.status !== 'finished' && e.suspended === 0 && e.markets[0].selections[0].open);
  const sel = ev.markets[0].selections[0];
  await x.fail('sports.place', { kind: 'single', legs: [{ eventId: ev.id, market: ev.markets[0].key, selection: sel.key, priceE3: sel.priceE3, line: ev.markets[0].line }], stake: 500, acceptChanges: true }, 'SELF_EXCLUDED');
  await x.fail('limits.return', {}, 'STILL_EXCLUDED');
  await x.ok('cashier.withdraw', { amount: 50000 });
  assert.equal((await x.ok('auth.me')).user.balance, 0);
});

test('reminders: an account starts on the shortest interval and keeps a choice; an interval not on offer is refused', async () => {
  const { defaultMinutes, optionsMinutes } = core.config.profile.realityCheck;
  const longest = Math.max(...optionsMinutes);
  assert.equal(defaultMinutes, Math.min(...optionsMinutes), 'the default is the shortest interval on offer');
  const p = await newPlayer({ deposit: 0 });
  const first = await p.ok('auth.me');
  assert.equal(first.user.realityMinutes, defaultMinutes);
  assert.equal(first.session.realityDueAt - first.session.startedAt, defaultMinutes * MIN, 'the first reminder is due one default interval after signing in');
  for (const bad of [45, String(longest), 0, null, undefined]) await p.fail('limits.reminder', { minutes: bad }, 'BAD_REMINDER');
  assert.equal((await p.ok('auth.me')).user.realityMinutes, defaultMinutes, 'a refused interval changes nothing');

  const set = await p.ok('limits.reminder', { minutes: longest });
  assert.equal(set.minutes, longest);
  assert.equal(set.user.realityMinutes, longest);
  assert.equal(set.session.realityDueAt - set.session.startedAt, longest * MIN);

  // Answering a reminder times the next one from the answer, at the interval the player chose.
  core.clock.advance(longest * MIN + 1000);
  const due = await p.ok('auth.me');
  assert.ok(due.now >= due.session.realityDueAt, 'the reminder is due');
  const answered = await p.ok('limits.acknowledge');
  assert.ok(answered.session.realityDueAt >= due.now + longest * MIN && answered.session.realityDueAt <= answered.now + longest * MIN, 'the next one is a full interval after the answer');

  // The choice belongs to the account: it is there at the next sign-in.
  await p.ok('auth.signout');
  await p.ok('auth.signin', { email: p.email, password: p.password });
  const back = await p.ok('auth.me');
  assert.equal(back.user.realityMinutes, longest);
  assert.equal(back.session.realityDueAt - back.session.startedAt, longest * MIN);

  // The change is in the audit trail. The operator's own account starts on the shortest interval too.
  const ops = client();
  await ops.ok('auth.signin', { email: 'ops@example.test', password: adminPassword });
  assert.equal((await ops.ok('auth.me')).user.realityMinutes, defaultMinutes);
  const row = (await ops.ok('operator.audit')).find((r) => r.action === 'reminder.set' && r.actor === back.user.id);
  assert.deepEqual(row?.detail, { minutes: longest });
});

test('reminders: a database from before the default moved keeps its players and puts each on the shortest interval', async () => {
  const { defaultMinutes } = core.config.profile.realityCheck;
  const p = await newPlayer();
  const balance = (await p.ok('auth.me')).user.balance;
  // Put the table back as it was: one column, filled in with the old default of 60 for every player.
  await core.db.exec('ALTER TABLE users DROP COLUMN reminder_minutes; ALTER TABLE users ADD COLUMN reality_minutes INTEGER NOT NULL DEFAULT 60;');
  const schema = await readFile(new URL('../server/db/schema.sql', import.meta.url), 'utf8');
  await core.db.exec(schema); // what every start-up does
  const columns = await core.db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name IN ('reality_minutes', 'reminder_minutes')");
  assert.deepEqual(columns.map((c) => c.column_name), ['reminder_minutes']);
  const me = await p.ok('auth.me');
  assert.equal(me.user.realityMinutes, defaultMinutes, 'an old default of 60 is not carried over as if it were a choice');
  assert.equal(me.user.balance, balance, 'the player and their balance are kept');
  // A choice made since then survives the next start-up.
  await p.ok('limits.reminder', { minutes: 60 });
  await core.db.exec(schema);
  assert.equal((await p.ok('auth.me')).user.realityMinutes, 60);
});

test('reminders: one that is due holds play until it is answered; a round already open can be finished, and a withdrawal is never held', async () => {
  const { defaultMinutes } = core.config.profile.realityCheck;
  const p = await newPlayer();
  const dice = { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } };
  const ev = core.sports._board().events.find((e) => e.status !== 'finished' && e.suspended === 0 && e.markets[0].selections.every((s) => s.open));
  const slip = () => ({ kind: 'single', stake: 500, acceptChanges: true, legs: [{ eventId: ev.id, market: ev.markets[0].key, selection: ev.markets[0].selections[0].key, priceE3: ev.markets[0].selections[0].priceE3, line: ev.markets[0].line }] });

  // Before a reminder is due, play is taken as usual. Deal blackjack until a hand is left open.
  await p.ok('casino.play', dice);
  let hand;
  do { hand = (await p.ok('casino.start', { game: 'blackjack', stake: 100, params: {} })).round; } while (hand.status !== 'open');
  assert.ok(hand.actions.includes('double'));

  core.clock.advance(defaultMinutes * MIN + 1000);
  const due = await p.ok('auth.me');
  assert.ok(due.now >= due.session.realityDueAt, 'the reminder is due');
  const settled = (await p.ok('casino.history', { limit: 100 })).length;

  // No stake on a new game or a new bet is taken, and nothing is charged. The reminder is said first,
  // whatever else would have stopped the game: here the hand is still open.
  for (const [name, body] of [['casino.play', dice], ['casino.start', { game: 'mines', stake: 100, params: { mines: 3 } }], ['sports.place', slip()]]) {
    const refused = await p.call(name, body);
    assert.equal(refused.error?.code, 'REMINDER_DUE', `${name}: ${JSON.stringify(refused.error || refused.data)}`);
    assert.equal(refused.status, 409, name);
    assert.equal(refused.error.dueAt, due.session.realityDueAt, `${name} says since when the reminder has been waiting`);
    assert.match(refused.error.message, /^A reminder is waiting for your answer\. Nothing has been staked\./);
  }
  const still = await p.ok('auth.me');
  assert.equal(still.user.balance, due.user.balance, 'nothing is charged');
  assert.equal(still.session.staked, due.session.staked, 'and nothing is added to the session');
  assert.equal((await p.ok('sports.bets')).length, 0);
  assert.equal((await p.ok('casino.history', { limit: 100 })).length, settled);

  // The hand dealt before the reminder fell due can be finished, and doubling it takes its extra stake.
  const doubled = await p.ok('casino.act', { roundId: hand.id, action: { type: 'double' } });
  assert.equal(doubled.round.status, 'settled');
  assert.equal(doubled.round.stake, 200);
  assert.equal(doubled.balance, due.user.balance - 100 + doubled.round.payout);
  // Taking credits out is never held.
  assert.equal((await p.ok('cashier.withdraw', { amount: 1000 })).balance, doubled.balance - 1000);

  // The hold lasts until the reminder is answered, however long that takes. Then play is taken again.
  core.clock.advance(HOUR);
  await p.fail('casino.play', dice, 'REMINDER_DUE');
  const answered = await p.ok('limits.acknowledge');
  assert.ok(answered.session.realityDueAt >= answered.now + defaultMinutes * MIN - 1000, 'the next reminder is a full interval after the answer');
  await p.ok('casino.play', dice);
  assert.equal((await p.ok('sports.place', slip())).bets.length, 1);

  // Crash. A bet on a new round waits for the answer too. Leaving a round already in flight never does.
  // The rounds are stepped by hand, with the clock wound forward past each wait, as in the Crash test above.
  const realNow = Date.now;
  const round = () => core.crash._round();
  let skew = Math.max(0, Math.max(round()?.bettingEndsAt ?? 0, round()?.endsAt ?? 0, round()?.endedAt ?? 0) - realNow());
  Date.now = () => realNow() + skew;
  const fly = async () => { skew += 130; await core.crash.step(); };     // betting closes and the round takes off
  const land = async () => { skew += 200000; await core.crash.step(); }; // longer than any round can last
  const open = async () => { skew += 1000; await core.crash.step(); };   // past the pause between rounds
  try {
    // Bring Crash to betting on a fresh round, whatever state an earlier test left it in.
    if (round()?.phase === 'betting') await fly();
    if (round()?.phase === 'running') await land();
    await open();
    assert.equal(round().phase, 'betting');
    await p.ok('limits.acknowledge');
    await p.ok('crash.bet', { stake: 100 });
    core.clock.advance(defaultMinutes * MIN + 1000); // the reminder falls due with the bet on the round
    const flying = await p.ok('auth.me');
    assert.ok(flying.now >= flying.session.realityDueAt, 'the reminder is due again');
    await fly();
    assert.equal(round().phase, 'running');
    skew += 150;
    const left = await p.call('crash.cashout');
    assert.ok(left.ok || left.error.code === 'TOO_LATE', `leaving a round in flight is not held by a reminder: ${JSON.stringify(left.error)}`);
    await land();
    await open();
    assert.equal(round().phase, 'betting');
    const before = (await p.ok('auth.me')).user.balance;
    const refused = await p.fail('crash.bet', { stake: 100 }, 'REMINDER_DUE');
    assert.equal(refused.dueAt, flying.session.realityDueAt);
    assert.equal((await p.ok('auth.me')).user.balance, before, 'nothing is charged');
    assert.equal((await p.ok('crash.state')).myBet, null);
    await p.ok('limits.acknowledge');
    assert.equal((await p.ok('crash.bet', { stake: 100 })).balance, before - 100);
    await fly();
    await land(); // so no bet is left open
    assert.equal(round().phase, 'ended');
  } finally {
    Date.now = realNow;
  }
});

test('operator desk: staff only, changes are audited, and the books balance', async () => {
  const p = await newPlayer();
  await p.fail('operator.overview', {}, 'NOT_ALLOWED');
  const ops = client();
  await ops.fail('auth.signin', { email: 'ops@example.test', password: 'wrong-password' }, 'BAD_SIGN_IN');
  await ops.ok('auth.signin', { email: 'ops@example.test', password: adminPassword });
  const overview = await ops.ok('operator.overview');
  assert.equal(overview.books.balanced, true, 'ledger total equals the sum of player balances');
  assert.ok(overview.players.total >= 5);
  const casinoWeek = overview.products.week.find((x) => x.product === 'casino');
  assert.ok(casinoWeek.staked > 0);

  const list = await ops.ok('operator.players', { q: p.email });
  assert.equal(list.length, 1);
  await ops.fail('operator.adjust', { id: list[0].id, amount: 500, reason: '' }, 'NEEDS_NOTE');
  const adjusted = await ops.ok('operator.adjust', { id: list[0].id, amount: 500, reason: 'Goodwill credit after a support ticket' });
  assert.equal(adjusted.balance, 50500);

  const game = await ops.ok('operator.setGame', { id: 'dice', edgeBp: 200 });
  assert.equal(game.edgeBp, 200);
  assert.equal((await p.ok('auth.me')).config.games.dice.edgeBp, 200);
  await ops.fail('operator.setGame', { id: 'dice', edgeBp: 5000 }, 'BAD_INPUT');
  await ops.ok('operator.setGame', { id: 'dice', edgeBp: 100 });
  await ops.ok('operator.setGame', { id: 'wheel', enabled: false });
  await p.fail('casino.play', { game: 'wheel', stake: 100, params: { risk: 'low' } }, 'GAME_OFF');
  await ops.ok('operator.setGame', { id: 'wheel', enabled: true });

  const audit = await ops.ok('operator.audit');
  assert.ok(audit.some((a) => a.action === 'operator.adjustment'));
  assert.ok(audit.some((a) => a.action === 'operator.game-settings'));
  await ops.ok('operator.status', { id: list[0].id, status: 'closed' });
  assert.equal((await p.ok('auth.me')).user, null, 'closing an account ends its sessions');
  assert.equal((await ops.ok('operator.overview')).books.balanced, true);
});

test('a large net deposit flags the account for review', async () => {
  const p = await newPlayer({ deposit: 20000 });
  const ops = client();
  await ops.ok('auth.signin', { email: 'ops@example.test', password: adminPassword });
  const [row] = await ops.ok('operator.players', { q: p.email });
  assert.deepEqual(row.flags, ['net-deposit-review']);
  await ops.fail('operator.clearFlag', { id: row.id, flag: 'net-deposit-review', note: '' }, 'NEEDS_NOTE');
  const cleared = await ops.ok('operator.clearFlag', { id: row.id, flag: 'net-deposit-review', note: 'Affordability documents reviewed' });
  assert.deepEqual(cleared.flags, []);
});

test('after the cooling-off day a raised limit can be confirmed, and a finished break lifts', async () => {
  const p = await newPlayer({ limit: false });
  await p.ok('limits.set', { kind: 'deposit', period: 'week', amount: 10000 });
  await p.ok('limits.set', { kind: 'deposit', period: 'week', amount: 30000 });
  await p.ok('cashier.deposit', { amount: 5000 });
  await p.ok('limits.break', { hours: 24 });
  core.clock.advance(25 * HOUR); // sessions last 12 hours, so sign in again
  await p.ok('auth.signin', { email: p.email, password: p.password });
  const done = await p.ok('limits.confirm', { kind: 'deposit', period: 'week' });
  assert.equal(done.limits.deposit.week.amount, 30000);
  await p.ok('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } });
});
