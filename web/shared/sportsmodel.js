// A simulated sports feed: invented teams, simulated matches, and prices worked out from a simple model
// of each sport. It stands in for a licensed data and odds feed so the sportsbook can be built and tested
// end to end. Nothing here describes a real fixture.
//
// Pure functions over plain objects. The server keeps a board in memory and persists it; the browser
// preview runs the very same code.

export const SPORTS = [
  { id: 'football', name: 'Football', league: 'Counties League' },
  { id: 'tennis', name: 'Tennis', league: 'Harbour Open' },
  { id: 'basketball', name: 'Basketball', league: 'Tidewater League' },
];

const SIDES = {
  football: ['Harrowmere Athletic', 'Stonebeck Rovers', 'Elmswick Town', 'Port Merrin', 'Caldervane United', 'Wrenfold City', 'Dunmoor Wanderers', 'Kestrow Park', 'Ashlowe Albion', 'Tarnside', 'Marrowby Green', 'Oxenvale', 'Brindlemoor', 'Sallowfield', 'Northcombe Borough', 'Quillhaven'],
  tennis: ['L. Aldermoor', 'S. Brightwater', 'C. Castellane', 'D. Dovecote', 'E. Everwyn', 'F. Fenwright', 'G. Garrowby', 'H. Hollinsby', 'I. Isherwell', 'J. Jessamy', 'K. Kestrell', 'M. Merriden', 'N. Northaw', 'O. Oakhanger', 'P. Pellow', 'R. Ravenscar'],
  basketball: ['Harbour Kites', 'Ironworks Nine', 'Lowland Herons', 'Meridian Arc', 'Saltmarsh Owls', 'Foundry Giants', 'Quayside Comets', 'Northgate Rooks', 'Pier Seven', 'Estuary Gulls'],
};

const MARGIN = 0.06;      // the bookmaker's margin built into every market
const KEEP_FINISHED_MS = 45000;
const TARGET_EVENTS = { football: 6, tennis: 4, basketball: 4 };

// Small seeded generator so a feed can be replayed exactly in tests.
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const phi = (x) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
};
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const poisson = (k, mu) => (Math.exp(-mu) * mu ** k) / FACT[k];
const samplePoisson = (mu, rand) => {
  const limit = Math.exp(-mu);
  let k = 0, p = rand();
  while (p > limit) { k++; p *= rand(); }
  return k;
};

// A selection is only offered while its price would sit between 1.01 and about 235.
function priceOf(p) {
  if (!(p >= 0.004) || p > 0.93) return null;
  return Math.max(1010, Math.round(100 / (p * (1 + MARGIN))) * 10);
}
function market(key, name, rows, line = null) {
  return {
    key, name, line,
    selections: rows.map(([selKey, label, p]) => {
      const priceE3 = priceOf(p);
      return { key: selKey, name: label, priceE3, open: priceE3 !== null };
    }),
  };
}

// ---- Football: goals arrive at a steady rate per minute for each side --------------------------
const BASKET = { meanPoints: 2.18, variance: 5.1 }; // per scoring play

function footballMarkets(ev) {
  const left = Math.max(0, 90 - ev.clock.minute) / 90;
  const mh = ev.model.home * left, ma = ev.model.away * left;
  const { home: h0, away: a0 } = ev.score;
  let pH = 0, pD = 0, pA = 0, pOver = 0, pBoth = 0, mass = 0;
  for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) {
    const p = poisson(i, mh) * poisson(j, ma);
    const h = h0 + i, a = a0 + j;
    mass += p;
    if (h > a) pH += p; else if (h === a) pD += p; else pA += p;
    if (h + a > 2.5) pOver += p;
    if (h > 0 && a > 0) pBoth += p;
  }
  pH /= mass; pD /= mass; pA /= mass; pOver /= mass; pBoth /= mass;
  return [
    market('result', 'Match result', [['home', ev.home, pH], ['draw', 'Draw', pD], ['away', ev.away, pA]]),
    market('total25', 'Total goals', [['over', 'Over 2.5', pOver], ['under', 'Under 2.5', 1 - pOver]], 2.5),
    market('btts', 'Both teams to score', [['yes', 'Yes', pBoth], ['no', 'No', 1 - pBoth]]),
  ];
}

function tickFootball(ev, rand) {
  if (ev.clock.pause > 0) {
    ev.clock.pause -= 1;
    if (ev.clock.pause === 0) ev.clock.label = `${ev.clock.minute}'`;
    return;
  }
  ev.clock.minute += 1;
  ev.clock.label = `${ev.clock.minute}'`;
  for (const side of ['home', 'away']) {
    if (rand() < ev.model[side] / 90) {
      ev.score[side] += 1;
      ev.suspended = 1;
      ev.log.push({ minute: ev.clock.minute, text: `Goal, ${ev[side]}` });
    }
  }
  if (ev.clock.minute === 45) { ev.clock.pause = 3; ev.clock.label = 'Half time'; }
  if (ev.clock.minute >= 90) finish(ev);
}

// ---- Basketball: scoring plays arrive at a steady rate; margins are close to normal --------------
function basketballMarkets(ev) {
  const left = Math.max(0, ev.clock.total - ev.clock.minute);
  const rate = ev.model.home + ev.model.away;
  const lead = ev.score.home - ev.score.away;
  const sum = ev.score.home + ev.score.away;
  const expLead = lead + (ev.model.home - ev.model.away) * BASKET.meanPoints * left;
  const expSum = sum + rate * BASKET.meanPoints * left;
  const sd = Math.sqrt(rate * BASKET.variance * left) || 1e-6;
  const pHome = left === 0 ? (lead > 0 ? 1 : 0) : phi(expLead / sd);
  const handicap = -(Math.floor(expLead) + 0.5); // added to the home side's final margin
  const pCover = phi((expLead + handicap) / sd);
  const totalLine = Math.floor(expSum) + 0.5;
  const pOver = 1 - phi((totalLine - expSum) / sd);
  const signed = (v) => (v > 0 ? `+${v}` : `${v}`);
  return [
    market('winner', 'Match winner', [['home', ev.home, pHome], ['away', ev.away, 1 - pHome]]),
    market('spread', 'Handicap', [['home', `${ev.home} ${signed(handicap)}`, pCover], ['away', `${ev.away} ${signed(-handicap)}`, 1 - pCover]], handicap),
    market('total', 'Total points', [['over', `Over ${totalLine}`, pOver], ['under', `Under ${totalLine}`, 1 - pOver]], totalLine),
  ];
}

function tickBasketball(ev, rand) {
  ev.clock.minute += 1;
  for (const side of ['home', 'away']) {
    const plays = samplePoisson(ev.model[side], rand);
    for (let i = 0; i < plays; i++) {
      const r = rand();
      ev.score[side] += r < 0.62 ? 2 : r < 0.9 ? 3 : 1;
    }
  }
  if (ev.clock.minute >= ev.clock.total) {
    if (ev.score.home === ev.score.away) { ev.clock.total += 5; ev.clock.label = 'Overtime'; return; }
    finish(ev);
    return;
  }
  if (ev.clock.minute < 48) {
    const quarter = Math.floor(ev.clock.minute / 12) + 1;
    ev.clock.label = `Q${quarter}, ${12 - (ev.clock.minute % 12)} min left`;
  } else {
    ev.clock.label = `Overtime, ${ev.clock.total - ev.clock.minute} min left`;
  }
}

// ---- Tennis: each game is won by the server with a fixed chance; best of three sets ----------------
function tennisChances(ev) {
  const { home: ha, away: hb } = ev.model;
  const tiebreak = clamp(0.5 + (ha - hb) * 1.2, 0.1, 0.9);
  const memo = new Map();
  const f = (sa, sb, ga, gb, server) => {
    if (sa === 2 || sb === 2) return [sa === 2 ? 1 : 0, sa + sb === 3 ? 1 : 0];
    const key = sa * 1000 + sb * 300 + ga * 30 + gb * 2 + server;
    if (memo.has(key)) return memo.get(key);
    let out;
    if ((ga >= 6 && ga - gb >= 2) || ga === 7) out = f(sa + 1, sb, 0, 0, server);
    else if ((gb >= 6 && gb - ga >= 2) || gb === 7) out = f(sa, sb + 1, 0, 0, server);
    else {
      const p = ga === 6 && gb === 6 ? tiebreak : server === 0 ? ha : 1 - hb;
      const x = f(sa, sb, ga + 1, gb, 1 - server);
      const y = f(sa, sb, ga, gb + 1, 1 - server);
      out = [p * x[0] + (1 - p) * y[0], p * x[1] + (1 - p) * y[1]];
    }
    memo.set(key, out);
    return out;
  };
  const current = ev.score.sets[ev.score.sets.length - 1];
  return f(ev.score.home, ev.score.away, current[0], current[1], ev.score.server);
}

function tennisMarkets(ev) {
  const [pHome, pThree] = tennisChances(ev);
  return [
    market('winner', 'Match winner', [['home', ev.home, pHome], ['away', ev.away, 1 - pHome]]),
    market('sets', 'Sets played', [['two', 'Two sets', 1 - pThree], ['three', 'Three sets', pThree]]),
  ];
}

function tickTennis(ev, rand) {
  const set = ev.score.sets[ev.score.sets.length - 1];
  const { home: ha, away: hb } = ev.model;
  const isTiebreak = set[0] === 6 && set[1] === 6;
  const pHome = isTiebreak ? clamp(0.5 + (ha - hb) * 1.2, 0.1, 0.9) : ev.score.server === 0 ? ha : 1 - hb;
  set[rand() < pHome ? 0 : 1] += 1;
  ev.score.server = 1 - ev.score.server;
  const won = (a, b) => (a >= 6 && a - b >= 2) || a === 7;
  if (won(set[0], set[1]) || won(set[1], set[0])) {
    if (won(set[0], set[1])) ev.score.home += 1; else ev.score.away += 1;
    if (ev.score.home === 2 || ev.score.away === 2) { finish(ev); return; }
    ev.score.sets.push([0, 0]);
  }
  ev.clock.minute += 1;
  ev.clock.label = `Set ${ev.score.sets.length}`;
}

const MODEL = {
  football: { markets: footballMarkets, tick: tickFootball, build: (rand) => ({ home: 0.95 + rand() * 1.15, away: 0.65 + rand() * 1.05 }) },
  basketball: { markets: basketballMarkets, tick: tickBasketball, build: (rand) => ({ home: 1.0 + rand() * 0.14, away: 0.97 + rand() * 0.14 }) },
  tennis: { markets: tennisMarkets, tick: tickTennis, build: (rand) => ({ home: 0.62 + rand() * 0.24, away: 0.62 + rand() * 0.24 }) },
};

function finish(ev) {
  ev.status = 'finished';
  ev.clock.label = ev.sport === 'football' ? 'Full time' : 'Final';
  ev.suspended = 0;
}

function reprice(ev) {
  if (ev.status === 'finished') {
    for (const m of ev.markets) for (const s of m.selections) { s.open = false; s.priceE3 = null; }
    return;
  }
  ev.markets = MODEL[ev.sport].markets(ev);
}

function newEvent(board, sport, rand, startsAt) {
  const busy = new Set(board.events.filter((e) => e.sport === sport).flatMap((e) => [e.home, e.away]));
  const free = SIDES[sport].filter((n) => !busy.has(n));
  const pick = () => free.splice(Math.floor(rand() * free.length), 1)[0];
  const home = pick(), away = pick();
  if (!home || !away) return null;
  board.seq += 1;
  const ev = {
    id: `e${board.seq.toString(36)}`,
    sport,
    league: SPORTS.find((s) => s.id === sport).league,
    home, away, startsAt,
    status: 'scheduled',
    clock: { minute: 0, label: '', pause: 0, total: sport === 'basketball' ? 48 : sport === 'football' ? 90 : 0 },
    score: sport === 'tennis' ? { home: 0, away: 0, sets: [[0, 0]], server: rand() < 0.5 ? 0 : 1 } : { home: 0, away: 0 },
    model: MODEL[sport].build(rand),
    markets: [],
    log: [],
    suspended: 0,
    finishedAt: null,
  };
  reprice(ev);
  board.events.push(ev);
  return ev;
}

export function createBoard(rand, now) {
  const board = { seq: 0, events: [] };
  for (const { id: sport } of SPORTS) {
    for (let i = 0; i < TARGET_EVENTS[sport]; i++) {
      // The first couple in each sport are already under way so the board opens with live play.
      const inPlay = i < 2;
      const startsAt = inPlay ? now - 60000 : now + (i - 1) * 75000 + Math.floor(rand() * 40000);
      const ev = newEvent(board, sport, rand, startsAt);
      if (ev && inPlay) {
        ev.status = 'live';
        const warm = sport === 'football' ? 8 + Math.floor(rand() * 50) : sport === 'basketball' ? 4 + Math.floor(rand() * 24) : 3 + Math.floor(rand() * 9);
        for (let t = 0; t < warm && ev.status === 'live'; t++) MODEL[sport].tick(ev, rand);
        ev.suspended = 0;
        if (ev.status === 'finished') ev.finishedAt = now;
        reprice(ev);
      }
    }
  }
  return board;
}

// Move the whole board on by one tick. Returns what changed so callers can settle bets and notify players.
export function advanceBoard(board, rand, now) {
  const changed = new Set();
  const finished = [];
  for (const ev of board.events) {
    if (ev.status === 'scheduled' && now >= ev.startsAt) {
      ev.status = 'live';
      ev.clock.label = ev.sport === 'football' ? "1'" : ev.sport === 'basketball' ? 'Q1, 12 min left' : 'Set 1';
      changed.add(ev.id);
    } else if (ev.status === 'live') {
      const wasSuspended = ev.suspended > 0;
      if (wasSuspended) ev.suspended -= 1;
      MODEL[ev.sport].tick(ev, rand);
      if (ev.status === 'finished') { ev.finishedAt = now; finished.push(ev); }
      reprice(ev);
      changed.add(ev.id);
    }
  }
  const removed = board.events.filter((e) => e.status === 'finished' && now - e.finishedAt > KEEP_FINISHED_MS).map((e) => e.id);
  if (removed.length) board.events = board.events.filter((e) => !removed.includes(e.id));
  for (const { id: sport } of SPORTS) {
    const active = board.events.filter((e) => e.sport === sport && e.status !== 'finished');
    for (let i = active.length; i < TARGET_EVENTS[sport]; i++) {
      const latest = Math.max(now, ...active.map((e) => e.startsAt));
      const ev = newEvent(board, sport, rand, latest + 45000 + Math.floor(rand() * 60000));
      if (ev) { active.push(ev); changed.add(ev.id); }
    }
  }
  return { changed: [...changed], finished, removed };
}

// What players are sent: everything except the model that drives the simulation.
export function publicEvent(ev) {
  const { model, ...rest } = ev;
  return rest;
}

const findLeg = (board, leg) => {
  const ev = board.events.find((e) => e.id === leg.eventId);
  const m = ev?.markets.find((x) => x.key === leg.market);
  const s = m?.selections.find((x) => x.key === leg.selection);
  return { ev, m, s };
};

// Where one leg of a bet stands against the board right now:
//   'open'    it can be backed at the price on the board
//   'paused'  its event's prices are paused for a moment, as they are after a goal. Nothing can be struck
//             on it until they are back, and then it is open again, usually at a new price
//   'closed'  the event is over or gone, or the selection is not on offer
// A pause is not a closure: the slip keeps a paused selection and waits; a closed one has to be taken off.
export function legState(board, leg) {
  const { ev, s } = findLeg(board, leg);
  if (!ev || ev.status === 'finished' || !s || !s.open) return 'closed';
  return ev.suspended > 0 ? 'paused' : 'open';
}

// Bring one leg of a slip up to date with the board: where it stands now and, while it is open, its price.
// A slip holds a selection at the line it was picked at, so a leg whose market has moved to another line
// is closed. The price of a leg that is paused or closed is left as it was; the slip does not show it.
export function syncLeg(board, leg) {
  const { m, s } = findLeg(board, leg);
  const found = legState(board, leg);
  const state = found !== 'closed' && (m.line ?? null) !== (leg.line ?? null) ? 'closed' : found;
  return { ...leg, open: state === 'open', paused: state === 'paused', priceE3: state === 'open' ? s.priceE3 : leg.priceE3 };
}

// Look up the live price for one leg of a bet. Throws nothing; returns null if it cannot be backed now,
// whether it is paused or closed (legState tells the two apart).
export function quoteLeg(board, leg) {
  if (legState(board, leg) !== 'open') return null;
  const { ev, m, s } = findLeg(board, leg);
  return {
    eventId: ev.id, market: m.key, selection: s.key,
    priceE3: s.priceE3, line: m.line,
    eventName: `${ev.home} v ${ev.away}`, marketName: m.name, selectionName: s.name,
    sport: ev.sport, inPlay: ev.status === 'live',
  };
}

// Decide one leg once its event has finished. Handicap and total legs are judged on the line they were struck at.
export function settleLeg(ev, leg) {
  const h = ev.score.home, a = ev.score.away;
  const is = (cond) => (cond ? 'won' : 'lost');
  switch (`${ev.sport}:${leg.market}`) {
    case 'football:result': return is(leg.selection === (h > a ? 'home' : h < a ? 'away' : 'draw'));
    case 'football:total25': return is((leg.selection === 'over') === (h + a > 2.5));
    case 'football:btts': return is((leg.selection === 'yes') === (h > 0 && a > 0));
    case 'basketball:winner':
    case 'tennis:winner': return is((leg.selection === 'home') === (h > a));
    case 'basketball:spread': return is((leg.selection === 'home') === (h - a + leg.line > 0));
    case 'basketball:total': return is((leg.selection === 'over') === (h + a > leg.line));
    case 'tennis:sets': return is((leg.selection === 'three') === (h + a === 3));
    default: return 'void';
  }
}

// ---- Bet slip maths ---------------------------------------------------------------------------
export const SLIP_RULES = { minStake: 10, maxStake: 20000, maxLegs: 8, maxReturn: 2500000 };

export function combinedPriceE3(legs) {
  const product = legs.reduce((p, leg) => p * (leg.status === 'void' ? 1 : leg.priceE3 / 1000), 1);
  return Math.round(product * 1000);
}

export function potentialReturn(stake, priceE3) {
  return Math.min(SLIP_RULES.maxReturn, Math.floor((stake * priceE3) / 1000));
}

export function scoreLine(ev) {
  if (ev.sport === 'tennis') {
    return `${ev.score.home}–${ev.score.away} sets (${ev.score.sets.map((s) => s.join('–')).join(', ')})`;
  }
  return `${ev.score.home}–${ev.score.away}`;
}
