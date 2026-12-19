// Game maths for every casino game. Pure functions only: no storage, no clock, no network.
// The server calls these to settle bets; the browser calls the same code to re-check them.
//
// Conventions
//   money       whole minor units (1.00 credit = 100)
//   multipliers "E4" integers: 2.5× is 25000. A multiplier is the total returned per unit staked.
//   edgeBp      house edge in basis points: 100 = 1%
//   at(i)       the i-th number in [0, 1) of the bet's number stream (see fair.js)

export const E4 = 10000;

export class GameError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    if (extra) Object.assign(this, extra);
  }
}
const bad = (message) => { throw new GameError('BAD_PARAMS', message); };
const isInt = Number.isInteger;

export const payoutOf = (stake, multE4) => Number((BigInt(stake) * BigInt(multE4)) / 10000n);

export const DEFAULT_CONFIG = {
  enabled: true,
  edgeBp: 100,        // 1% edge on the house-edge games; roulette and blackjack use their natural odds
  minStake: 10,       // 0.10
  maxStake: 10000,    // 100.00
  maxPayout: 2500000, // 25,000.00: the most a single bet can return
};

const binom = (n, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
};
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---------------------------------------------------------------------------------------------
// Return tables. Plinko, Keno and Wheel pay from printed tables. Rather than hard-code numbers we
// describe each table's shape, then fit it so the theoretical return lands just under the target.
// The fitted values are tidy (0.1 steps under 5×, halves under 20×, whole numbers above).
// ---------------------------------------------------------------------------------------------
const stepOf = (v) => (v >= 100 ? 10 : v >= 50 ? 1 : v >= 10 ? 0.5 : 0.1);
const tidy = (v) => {
  const s = stepOf(v);
  return Math.round(Math.round(v / s) * s * 100) / 100;
};

// probs[i] is the chance of outcome i and shape[i] its relative prize. groups lists outcomes that must
// keep the same prize (mirror-image Plinko slots, say). Values above cap are held at the cap.
function fitToReturn(probs, shape, target, groups, { cap = Infinity, maxNudges = 1 } = {}) {
  const capped = new Set();
  let scale = 1;
  for (let pass = 0; pass < 8; pass++) {
    let fixedPart = 0, freePart = 0;
    shape.forEach((v, i) => { if (capped.has(i)) fixedPart += probs[i] * cap; else freePart += probs[i] * v; });
    scale = (target - fixedPart) / freePart;
    let grew = false;
    shape.forEach((v, i) => { if (!capped.has(i) && v * scale > cap) { capped.add(i); grew = true; } });
    if (!grew) break;
  }
  const m = shape.map((v, i) => (v === 0 ? 0 : capped.has(i) ? cap : Math.max(0.1, tidy(v * scale))));
  const free = groups.filter((g) => m[g[0]] !== 0 && !capped.has(g[0]));
  const weight = (g) => g.reduce((s, i) => s + probs[i], 0);
  const moved = (v, dir) => Math.round((v + dir * stepOf(dir > 0 ? v : v - 1e-9)) * 100) / 100;
  const cost = (r) => (r > target + 1e-12 ? 10 + (r - target) : target - r);

  // Pass 1: nudge each prize by at most a step or so, to land just under the target without bending the shape.
  const nudges = new Map(free.map((g) => [g, 0]));
  for (let guard = 0; guard < 500; guard++) {
    const r = dot(probs, m);
    let best = null;
    let bestCost = cost(r);
    for (const g of free) {
      for (const dir of [1, -1]) {
        if (Math.abs(nudges.get(g) + dir) > maxNudges) continue;
        const nv = moved(m[g[0]], dir);
        if (nv < 0.1) continue;
        const c = cost(r + weight(g) * (nv - m[g[0]]));
        if (c < bestCost - 1e-15) { bestCost = c; best = [g, nv, dir]; }
      }
    }
    if (!best) break;
    for (const i of best[0]) m[i] = best[1];
    nudges.set(best[0], nudges.get(best[0]) + best[2]);
  }
  // Pass 2: if rounding still leaves the return over target, trim the commonest prize until it is not.
  for (let guard = 0; guard < 500 && dot(probs, m) > target + 1e-12; guard++) {
    const g = free.filter((x) => m[x[0]] > 0.1).sort((a, b) => weight(b) - weight(a))[0];
    if (!g) break;
    const nv = moved(m[g[0]], -1);
    for (const i of g) m[i] = nv;
  }
  return m;
}

const tableCache = new Map();
const cached = (key, build) => {
  if (!tableCache.has(key)) tableCache.set(key, build());
  return tableCache.get(key);
};
const toE4 = (list) => list.map((v) => Math.round(v * E4));

// ---- Plinko ---------------------------------------------------------------------------------
export const PLINKO_ROWS = [8, 9, 10, 11, 12, 13, 14, 15, 16];
export const RISKS = ['low', 'medium', 'high'];
const PLINKO_DESIGN = {
  // centre value, edge value. The curve between them is solved so the return matches the target.
  low: (rows) => ({ centre: 0.5, edge: 5 + (rows - 8) * 1.25 }),
  medium: (rows) => ({ centre: 0.4 - (rows - 8) * 0.0125, edge: 12 * (100 / 12) ** ((rows - 8) / 8) }),
  high: (rows) => ({ centre: 0.2, edge: 28 * (900 / 28) ** ((rows - 8) / 8) }),
};

export function plinkoProbs(rows) {
  return Array.from({ length: rows + 1 }, (_, k) => binom(rows, k) / 2 ** rows);
}

export function plinkoTable(rows, risk, edgeBp) {
  return cached(`plinko:${rows}:${risk}:${edgeBp}`, () => {
    const target = (10000 - edgeBp) / 10000;
    const probs = plinkoProbs(rows);
    const { centre, edge } = PLINKO_DESIGN[risk](rows);
    const half = rows / 2;
    const dist = probs.map((_, k) => Math.abs(k - half) / half);
    const shapeFor = (p) => dist.map((d) => centre + (edge - centre) * d ** p);
    let lo = 0.2, hi = 80;
    for (let i = 0; i < 70; i++) {
      const mid = (lo + hi) / 2;
      if (dot(probs, shapeFor(mid)) > target) lo = mid; else hi = mid;
    }
    const groups = [];
    for (let k = 0; k <= rows / 2; k++) groups.push(k === rows - k ? [k] : [k, rows - k]);
    return toE4(fitToReturn(probs, shapeFor((lo + hi) / 2), target, groups));
  });
}

// ---- Keno -----------------------------------------------------------------------------------
export const KENO_NUMBERS = 40;
export const KENO_DRAWN = 10;
export const KENO_MAX_PICKS = 10;
// For each number of picks: the fewest hits that pay, and how steeply prizes climb per extra hit.
const KENO_DESIGN = {
  1: [1, 1], 2: [2, 1], 3: [2, 9], 4: [2, 5.5], 5: [3, 6], 6: [3, 4.6], 7: [3, 4.2], 8: [4, 4.4], 9: [4, 4], 10: [4, 3.7],
};

export function kenoProbs(picks) {
  const all = binom(KENO_NUMBERS, KENO_DRAWN);
  return Array.from({ length: picks + 1 }, (_, h) => (binom(picks, h) * binom(KENO_NUMBERS - picks, KENO_DRAWN - h)) / all);
}

export function kenoTable(picks, edgeBp) {
  return cached(`keno:${picks}:${edgeBp}`, () => {
    const target = (10000 - edgeBp) / 10000;
    const probs = kenoProbs(picks);
    const [from, ratio] = KENO_DESIGN[picks];
    const shape = probs.map((_, h) => (h < from ? 0 : ratio ** (h - from)));
    const paying = shape.filter((v) => v > 0).length;
    if (paying === 1) {
      // One prize only: quote it to two decimals instead of the tidy steps, or the return would drift.
      return shape.map((v, h) => (v ? Math.floor((target / probs[h]) * 100) * 100 : 0));
    }
    const groups = shape.map((_, i) => [i]);
    return toE4(fitToReturn(probs, shape, target, groups, { cap: 1000, maxNudges: 2 })); // no keno prize above 1,000×
  });
}

// ---- Wheel ----------------------------------------------------------------------------------
export const WHEEL_SEGMENTS = 40;
const WHEEL_DESIGN = {
  // [segments, relative value]
  low: [[4, 0], [20, 0.8], [12, 1.25], [4, 2]],
  medium: [[16, 0], [12, 1.2], [8, 2], [4, 4]],
  high: [[30, 0], [6, 2], [3, 5], [1, 12.5]],
};

export function wheelTable(risk, edgeBp) {
  return cached(`wheel:${risk}:${edgeBp}`, () => {
    const target = (10000 - edgeBp) / 10000;
    const tiers = WHEEL_DESIGN[risk];
    const probs = tiers.map(([count]) => count / WHEEL_SEGMENTS);
    const values = fitToReturn(probs, tiers.map(([, v]) => v), target, tiers.map((_, i) => [i]), { maxNudges: 2 });
    // Spread each tier evenly round the wheel, rarest first, so prizes are not bunched together.
    const slots = new Array(WHEEL_SEGMENTS).fill(null);
    const order = tiers.map(([count], i) => ({ count, i })).sort((a, b) => a.count - b.count);
    for (const { count, i } of order) {
      for (let n = 0; n < count; n++) {
        let pos = Math.floor((n * WHEEL_SEGMENTS) / count + (i * 7) % WHEEL_SEGMENTS) % WHEEL_SEGMENTS;
        while (slots[pos] !== null) pos = (pos + 1) % WHEEL_SEGMENTS;
        slots[pos] = i;
      }
    }
    return { segments: toE4(slots.map((i) => values[i])), tiers: tiers.map(([count], i) => ({ count, multE4: Math.round(values[i] * E4) })) };
  });
}

// ---- Roulette -------------------------------------------------------------------------------
export const ROULETTE_REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export const ROULETTE_WHEEL_ORDER = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
const ROULETTE_BETS = {
  straight: { returns: 36, wins: (n, v) => n === v, valid: (v) => isInt(v) && v >= 0 && v <= 36 },
  red: { returns: 2, wins: (n) => ROULETTE_REDS.has(n) },
  black: { returns: 2, wins: (n) => n > 0 && !ROULETTE_REDS.has(n) },
  odd: { returns: 2, wins: (n) => n > 0 && n % 2 === 1 },
  even: { returns: 2, wins: (n) => n > 0 && n % 2 === 0 },
  low: { returns: 2, wins: (n) => n >= 1 && n <= 18 },
  high: { returns: 2, wins: (n) => n >= 19 },
  dozen: { returns: 3, wins: (n, v) => n > 0 && Math.ceil(n / 12) === v, valid: (v) => v === 1 || v === 2 || v === 3 },
  column: { returns: 3, wins: (n, v) => n > 0 && ((n - 1) % 3) + 1 === v, valid: (v) => v === 1 || v === 2 || v === 3 },
};
export const rouletteColour = (n) => (n === 0 ? 'green' : ROULETTE_REDS.has(n) ? 'red' : 'black');

// ---- Cards ----------------------------------------------------------------------------------
export const cardOf = (u) => {
  const index = Math.floor(u * 52);
  return { rank: (index % 13) + 1, suit: Math.floor(index / 13) }; // rank 1 = ace … 13 = king
};
export const RANK_LABEL = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export const SUIT_LABEL = ['♠', '♥', '♦', '♣'];
export const cardLabel = (c) => RANK_LABEL[c.rank] + SUIT_LABEL[c.suit];

export function blackjackTotal(cards) {
  let total = 0, aces = 0;
  for (const c of cards) {
    total += Math.min(c.rank, 10);
    if (c.rank === 1) aces++;
  }
  let soft = false;
  if (aces > 0 && total + 10 <= 21) { total += 10; soft = true; }
  return { total, soft };
}
const isNatural = (cards) => cards.length === 2 && blackjackTotal(cards).total === 21;

// Hi-Lo choices for the card showing. Ace is low, king is high; the ends get a "same" option
// so there are always two real choices.
export function hiloChoices(rank) {
  if (rank === 1) return { hi: { label: 'Higher', ranks: 12 }, lo: { label: 'Same', ranks: 1 } };
  if (rank === 13) return { hi: { label: 'Same', ranks: 1 }, lo: { label: 'Lower', ranks: 12 } };
  return { hi: { label: 'Higher or same', ranks: 14 - rank }, lo: { label: 'Lower or same', ranks: rank } };
}
const hiloWins = (from, to, choice) => {
  if (from === 1) return choice === 'hi' ? to > 1 : to === 1;
  if (from === 13) return choice === 'hi' ? to === 13 : to < 13;
  return choice === 'hi' ? to >= from : to <= from;
};

export const MINES_TILES = 25;
export function minesMultE4(mines, picked, edgeBp) {
  if (picked === 0) return E4;
  const num = BigInt(10000 - edgeBp) * BigInt(binom(MINES_TILES, picked)) * 10000n;
  const den = 10000n * BigInt(binom(MINES_TILES - mines, picked));
  return Number(num / den);
}

const shuffled = (n, at, offset = 0) => {
  const list = Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < n - 1; i++) {
    const j = i + Math.floor(at(offset + i) * (n - i));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

// ---------------------------------------------------------------------------------------------
// The games. "instant" games settle in one step. "round" games keep state between actions; anything
// under state.secret stays on the server until the round is over.
// ---------------------------------------------------------------------------------------------
export const GAMES = {
  dice: {
    id: 'dice', name: 'Dice', kind: 'instant',
    blurb: 'Set a line, then roll over or under it.',
    rules: [
      'A number from 0.00 to 99.99 is rolled.',
      'Choose a line between 2 and 98 and whether the roll must land over or under it.',
      'The less likely your call, the more it returns. The return is shown before you roll.',
    ],
    defaults: { target: 50.5, direction: 'over' },
    normalize(p) {
      const t = Math.round(Number(p?.target) * 100);
      if (!isInt(t) || t < 200 || t > 9800) bad('Choose a line between 2.00 and 98.00.');
      return { target: t / 100, direction: p?.direction === 'under' ? 'under' : 'over' };
    },
    ways(p) { const t = Math.round(p.target * 100); return p.direction === 'over' ? 9999 - t : t; },
    multE4(p, cfg) { return Math.floor(((10000 - cfg.edgeBp) * 10000) / this.ways(p)); },
    maxMultE4(p, cfg) { return this.multE4(p, cfg); },
    chance(p) { return this.ways(p) / 10000; },
    rtp(p, cfg) { return (this.chance(p) * this.multE4(p, cfg)) / E4; },
    resolve(at, p, cfg) {
      const roll = Math.floor(at(0) * 10000);
      const t = Math.round(p.target * 100);
      const win = p.direction === 'over' ? roll > t : roll < t;
      return { multE4: win ? this.multE4(p, cfg) : 0, result: { roll: roll / 100, win } };
    },
    reveal(at) { return { roll: Math.floor(at(0) * 10000) / 100 }; },
  },

  limbo: {
    id: 'limbo', name: 'Limbo', kind: 'instant',
    blurb: 'Name a multiplier. Win if the draw lands on it or higher.',
    rules: [
      'Choose a target from 1.01× upwards.',
      'A multiplier is drawn. If it is at least your target, you are paid your target.',
      'Higher targets land less often: a 2× target lands a little under half the time.',
    ],
    defaults: { target: 2 },
    normalize(p) {
      const t = Math.round(Number(p?.target) * 100);
      if (!isInt(t) || t < 101 || t > 100000000) bad('Choose a target between 1.01× and 1,000,000×.');
      return { target: t / 100 };
    },
    multE4(p) { return Math.round(p.target * 100) * 100; },
    maxMultE4(p) { return this.multE4(p); },
    chance(p, cfg) { return Math.min(1, (10000 - cfg.edgeBp) / (100 * Math.round(p.target * 100))); },
    rtp(p, cfg) { return (this.chance(p, cfg) * this.multE4(p)) / E4; },
    landedE2(at, cfg) { return Math.max(100, Math.min(100000000, Math.floor((10000 - cfg.edgeBp) / (100 * (1 - at(0)))))); },
    resolve(at, p, cfg) {
      const landed = this.landedE2(at, cfg);
      const win = landed >= Math.round(p.target * 100);
      return { multE4: win ? this.multE4(p) : 0, result: { landed: landed / 100, win } };
    },
    reveal(at, p, cfg) { return { landed: this.landedE2(at, cfg) / 100 }; },
  },

  plinko: {
    id: 'plinko', name: 'Plinko', kind: 'instant',
    blurb: 'Drop a ball through the pegs into a prize slot.',
    rules: [
      'The ball bounces left or right at each row of pegs, with an even chance each way.',
      'It pays the multiplier of the slot it lands in. Centre slots are common and pay less than your stake.',
      'More rows and higher risk move more of the return into the rare outer slots.',
    ],
    defaults: { rows: 12, risk: 'medium' },
    normalize(p) {
      const rows = Number(p?.rows);
      if (!PLINKO_ROWS.includes(rows)) bad('Choose between 8 and 16 rows.');
      if (!RISKS.includes(p?.risk)) bad('Choose low, medium or high risk.');
      return { rows, risk: p.risk };
    },
    table(p, cfg) { return plinkoTable(p.rows, p.risk, cfg.edgeBp); },
    maxMultE4(p, cfg) { return Math.max(...this.table(p, cfg)); },
    rtp(p, cfg) { return dot(plinkoProbs(p.rows), this.table(p, cfg)) / E4; },
    path(at, p) { return Array.from({ length: p.rows }, (_, i) => (at(i) < 0.5 ? 0 : 1)); },
    resolve(at, p, cfg) {
      const path = this.path(at, p);
      const slot = path.reduce((s, v) => s + v, 0);
      return { multE4: this.table(p, cfg)[slot], result: { path, slot } };
    },
    reveal(at, p) { const path = this.path(at, p); return { path: path.map((v) => (v ? 'R' : 'L')).join(''), slot: path.reduce((s, v) => s + v, 0) }; },
  },

  roulette: {
    id: 'roulette', name: 'Roulette', kind: 'instant', naturalOdds: true,
    blurb: 'Single-zero wheel. Back single numbers, colours, dozens or every third number.',
    rules: [
      'One number from 0 to 36 is drawn. This is a single-zero wheel.',
      'A single number returns 36× the chip on it. A dozen, or a run of every third number, returns 3×. Red, black, odd, even, low and high return 2×.',
      'Zero loses for every bet except a chip on zero itself.',
    ],
    defaults: { bets: [] },
    normalize(p) {
      const bets = Array.isArray(p?.bets) ? p.bets : [];
      if (bets.length === 0) bad('Place at least one chip.');
      if (bets.length > 60) bad('That is too many separate bets for one spin.');
      const merged = new Map();
      for (const b of bets) {
        const def = ROULETTE_BETS[b?.type];
        if (!def) bad('That is not a bet this table takes.');
        const value = def.valid ? Number(b.value) : null;
        if (def.valid && !def.valid(value)) bad('That is not a bet this table takes.');
        const amount = Number(b.amount);
        if (!isInt(amount) || amount <= 0) bad('Each chip needs an amount.');
        const key = `${b.type}:${value ?? ''}`;
        merged.set(key, { type: b.type, value, amount: (merged.get(key)?.amount || 0) + amount });
      }
      return { bets: [...merged.values()] };
    },
    stakeOf(p) { return p.bets.reduce((s, b) => s + b.amount, 0); },
    maxMultE4() { return 36 * E4; },
    rtp() { return 36 / 37; },
    resolve(at, p) {
      const number = Math.floor(at(0) * 37);
      const stake = this.stakeOf(p);
      let returned = 0;
      for (const b of p.bets) if (ROULETTE_BETS[b.type].wins(number, b.value)) returned += b.amount * ROULETTE_BETS[b.type].returns;
      // Whole-unit chips times whole-number odds: this multiplier reproduces the payout exactly.
      return { multE4: Math.floor((returned * E4) / stake), exactPayout: returned, result: { number, colour: rouletteColour(number) } };
    },
    reveal(at) { const number = Math.floor(at(0) * 37); return { number, colour: rouletteColour(number) }; },
  },

  keno: {
    id: 'keno', name: 'Keno', kind: 'instant',
    blurb: 'Pick up to ten numbers from forty. Ten are drawn.',
    rules: [
      'Choose between one and ten numbers from 1 to 40.',
      'Ten numbers are drawn without repeats. You are paid on how many of yours come up.',
      'The prize table for your number of picks is shown before you play.',
    ],
    defaults: { picks: [] },
    normalize(p) {
      const picks = [...new Set((Array.isArray(p?.picks) ? p.picks : []).map(Number))].sort((a, b) => a - b);
      if (picks.length < 1 || picks.length > KENO_MAX_PICKS) bad('Pick between 1 and 10 numbers.');
      if (picks.some((n) => !isInt(n) || n < 1 || n > KENO_NUMBERS)) bad('Numbers run from 1 to 40.');
      return { picks };
    },
    table(p, cfg) { return kenoTable(p.picks.length, cfg.edgeBp); },
    maxMultE4(p, cfg) { return Math.max(...this.table(p, cfg)); },
    rtp(p, cfg) { return dot(kenoProbs(p.picks.length), this.table(p, cfg)) / E4; },
    draw(at) { return shuffled(KENO_NUMBERS, at).slice(0, KENO_DRAWN).map((i) => i + 1); },
    resolve(at, p, cfg) {
      const drawn = this.draw(at);
      const hits = p.picks.filter((n) => drawn.includes(n));
      return { multE4: this.table(p, cfg)[hits.length], result: { drawn, hits } };
    },
    reveal(at) { return { drawn: this.draw(at).join(', ') }; },
  },

  wheel: {
    id: 'wheel', name: 'Wheel', kind: 'instant',
    blurb: 'Forty segments. Choose how the prizes are spread.',
    rules: [
      'The wheel has 40 segments and stops on one of them, each equally likely.',
      'Low risk has many small prizes and few blanks. High risk is mostly blanks with a few large prizes.',
      'Every segment and what it pays is shown on the wheel before you spin.',
    ],
    defaults: { risk: 'medium' },
    normalize(p) {
      if (!RISKS.includes(p?.risk)) bad('Choose low, medium or high risk.');
      return { risk: p.risk };
    },
    table(p, cfg) { return wheelTable(p.risk, cfg.edgeBp); },
    maxMultE4(p, cfg) { return Math.max(...this.table(p, cfg).segments); },
    rtp(p, cfg) { return this.table(p, cfg).segments.reduce((s, v) => s + v, 0) / WHEEL_SEGMENTS / E4; },
    resolve(at, p, cfg) {
      const segment = Math.floor(at(0) * WHEEL_SEGMENTS);
      return { multE4: this.table(p, cfg).segments[segment], result: { segment } };
    },
    reveal(at) { return { segment: Math.floor(at(0) * WHEEL_SEGMENTS) + 1 }; },
  },

  mines: {
    id: 'mines', name: 'Mines', kind: 'round',
    blurb: 'Turn over safe tiles. Take your return before you hit a mine.',
    rules: [
      'Mines are hidden among 25 tiles. You choose how many, from 1 to 24.',
      'Each safe tile you turn raises your return. Take it whenever you like after the first safe tile.',
      'Turn a mine and the stake is lost. Where the mines were is shown at the end of every round.',
    ],
    defaults: { mines: 3 },
    normalize(p) {
      const mines = Number(p?.mines);
      if (!isInt(mines) || mines < 1 || mines > 24) bad('Choose between 1 and 24 mines.');
      return { mines };
    },
    rtp(p, cfg) { return (10000 - cfg.edgeBp) / 10000; },
    layout(at, p) { return shuffled(MINES_TILES, at).slice(0, p.mines).sort((a, b) => a - b); },
    start(at, p) {
      return { mines: p.mines, picked: [], multE4: E4, nextE4: 0, done: false, outcome: null, stakeUnits: 1, secret: { mines: this.layout(at, p) } };
    },
    actions(s) { return s.done ? [] : s.picked.length ? ['pick', 'cashout'] : ['pick']; },
    act(s, action, at, cfg) {
      if (s.done) throw new GameError('ROUND_OVER', 'That round is finished.');
      if (action.type === 'cashout') {
        if (!s.picked.length) throw new GameError('BAD_ACTION', 'Turn at least one tile first.');
        s.done = true; s.outcome = 'cashed';
        return s;
      }
      if (action.type !== 'pick') throw new GameError('BAD_ACTION', 'Mines takes "pick" or "cashout".');
      const tile = Number(action.tile);
      if (!isInt(tile) || tile < 0 || tile >= MINES_TILES || s.picked.includes(tile)) throw new GameError('BAD_ACTION', 'Choose a tile that is still face down.');
      if (s.secret.mines.includes(tile)) {
        s.done = true; s.outcome = 'bust'; s.multE4 = 0; s.hit = tile;
        return s;
      }
      s.picked.push(tile);
      s.multE4 = minesMultE4(s.mines, s.picked.length, cfg.edgeBp);
      if (s.picked.length === MINES_TILES - s.mines) { s.done = true; s.outcome = 'cleared'; }
      return s;
    },
    view(s, cfg) {
      const { secret, ...pub } = s;
      if (!s.done) pub.nextE4 = minesMultE4(s.mines, s.picked.length + 1, cfg.edgeBp);
      else pub.minesAt = secret.mines;
      return pub;
    },
    reveal(at, p) { return { mines: this.layout(at, p).map((i) => i + 1).join(', ') }; },
  },

  hilo: {
    id: 'hilo', name: 'Hi-Lo', kind: 'round',
    blurb: 'Call the next card higher or lower. Each right call builds the return.',
    rules: [
      'A card is shown. Call whether the next one will be higher or lower. A matching rank counts for both calls, except on an ace or king where "same" is its own call.',
      'Cards come from a full fresh deck every time, so each of the 13 ranks is always equally likely.',
      'Each right call multiplies your return by the fair odds less the house edge. One wrong call loses the stake.',
    ],
    defaults: {},
    normalize() { return {}; },
    rtp(p, cfg) { return (10000 - cfg.edgeBp) / 10000; },
    start(at) {
      return { cards: [cardOf(at(0))], multE4: E4, steps: 0, done: false, outcome: null, stakeUnits: 1, secret: {} };
    },
    actions(s) { return s.done ? [] : s.steps ? ['hi', 'lo', 'cashout'] : ['hi', 'lo']; },
    stepE4(multE4, ranks, edgeBp) { return Number((BigInt(multE4) * BigInt(10000 - edgeBp) * 13n) / (10000n * BigInt(ranks))); },
    act(s, action, at, cfg) {
      if (s.done) throw new GameError('ROUND_OVER', 'That round is finished.');
      if (action.type === 'cashout') {
        if (!s.steps) throw new GameError('BAD_ACTION', 'Make at least one call first.');
        s.done = true; s.outcome = 'cashed';
        return s;
      }
      if (action.type !== 'hi' && action.type !== 'lo') throw new GameError('BAD_ACTION', 'Hi-Lo takes "hi", "lo" or "cashout".');
      if (s.steps >= 40) throw new GameError('BAD_ACTION', 'That is the longest run allowed. Take your return.');
      const from = s.cards[s.cards.length - 1].rank;
      const next = cardOf(at(s.steps + 1));
      s.cards.push(next);
      s.steps += 1;
      if (hiloWins(from, next.rank, action.type)) {
        s.multE4 = this.stepE4(s.multE4, hiloChoices(from)[action.type].ranks, cfg.edgeBp);
      } else {
        s.done = true; s.outcome = 'bust'; s.multE4 = 0;
      }
      return s;
    },
    view(s, cfg) {
      const { secret, ...pub } = s;
      if (!s.done) {
        const c = hiloChoices(s.cards[s.cards.length - 1].rank);
        pub.choices = {
          hi: { ...c.hi, multE4: this.stepE4(s.multE4, c.hi.ranks, cfg.edgeBp) },
          lo: { ...c.lo, multE4: this.stepE4(s.multE4, c.lo.ranks, cfg.edgeBp) },
        };
      }
      return pub;
    },
    reveal(at, p, cfg, n = 12) { return { cards: Array.from({ length: n }, (_, i) => cardLabel(cardOf(at(i)))).join(' ') }; },
  },

  blackjack: {
    id: 'blackjack', name: 'Blackjack', kind: 'round', naturalOdds: true,
    blurb: 'Beat the dealer to 21. Blackjack pays 3 to 2.',
    rules: [
      'Get closer to 21 than the dealer without going over. Face cards count 10, aces count 1 or 11.',
      'Blackjack (an ace with a ten-value card) pays 3 to 2. Other wins pay even money. A tie returns your stake.',
      'The dealer stands on every 17. You may double your stake on your first two cards for exactly one more card. There is no split, insurance or surrender.',
      'Cards come from a full fresh deck every time. The stated return assumes best play.',
    ],
    defaults: {},
    normalize() { return {}; },
    rtp() { return 0.98913; },
    start(at) {
      const player = [cardOf(at(0)), cardOf(at(2))];
      const dealerUp = cardOf(at(1));
      const hole = cardOf(at(3));
      const s = { player, dealer: [dealerUp], cursor: 4, multE4: 0, done: false, outcome: null, stakeUnits: 1, doubled: false, secret: { hole } };
      const playerNatural = isNatural(player);
      const dealerCouldHaveNatural = dealerUp.rank === 1 || dealerUp.rank >= 10;
      const dealerNatural = dealerCouldHaveNatural && isNatural([dealerUp, hole]);
      if (playerNatural || dealerNatural) {
        s.done = true;
        s.dealer = [dealerUp, hole];
        if (playerNatural && dealerNatural) { s.outcome = 'push'; s.multE4 = E4; }
        else if (playerNatural) { s.outcome = 'blackjack'; s.multE4 = 25000; }
        else { s.outcome = 'dealer-blackjack'; s.multE4 = 0; }
      }
      return s;
    },
    actions(s) { return s.done ? [] : s.player.length === 2 ? ['hit', 'stand', 'double'] : ['hit', 'stand']; },
    extraStakeUnits(s, action) { return action.type === 'double' ? 1 : 0; },
    finish(s, at) {
      s.dealer = [s.dealer[0], s.secret.hole];
      while (blackjackTotal(s.dealer).total < 17) s.dealer.push(cardOf(at(s.cursor++)));
      const d = blackjackTotal(s.dealer).total;
      const p = blackjackTotal(s.player).total;
      const units = s.stakeUnits;
      s.done = true;
      if (d > 21 || p > d) { s.outcome = 'win'; s.multE4 = 2 * units * E4; }
      else if (p === d) { s.outcome = 'push'; s.multE4 = units * E4; }
      else { s.outcome = 'lose'; s.multE4 = 0; }
      return s;
    },
    act(s, action, at) {
      if (s.done) throw new GameError('ROUND_OVER', 'That round is finished.');
      if (action.type === 'stand') return this.finish(s, at);
      if (action.type === 'hit' || action.type === 'double') {
        if (action.type === 'double') {
          if (s.player.length !== 2) throw new GameError('BAD_ACTION', 'You can only double on your first two cards.');
          s.doubled = true; s.stakeUnits = 2;
        }
        s.player.push(cardOf(at(s.cursor++)));
        const total = blackjackTotal(s.player).total;
        if (total > 21) {
          s.done = true; s.outcome = 'bust'; s.multE4 = 0;
          s.dealer = [s.dealer[0], s.secret.hole];
          return s;
        }
        if (total === 21 || action.type === 'double') return this.finish(s, at);
        return s;
      }
      throw new GameError('BAD_ACTION', 'Blackjack takes "hit", "stand" or "double".');
    },
    view(s) {
      const { secret, ...pub } = s;
      pub.playerTotal = blackjackTotal(s.player);
      pub.dealerTotal = blackjackTotal(s.dealer);
      return pub;
    },
    reveal(at, p, cfg, n = 12) { return { cards: Array.from({ length: n }, (_, i) => cardLabel(cardOf(at(i)))).join(' '), order: 'you, dealer, you, dealer (face down), then each card drawn' }; },
  },
};

// Crash is a shared round rather than a per-player draw, so it lives in its own engine.
// This entry gives the lobby and the rules page what they need.
export const CRASH = {
  id: 'crash', name: 'Crash', kind: 'shared',
  blurb: 'One shared round. The multiplier climbs until it stops. Leave before it does.',
  rules: [
    'Everyone in the round watches the same multiplier climb from 1.00×.',
    'Take your return at any point and you are paid the multiplier showing. If the round stops first, the stake is lost.',
    'You can set a multiplier to leave at automatically. Each round needs a fresh bet from you.',
    'Every stopping point is fixed in advance by a chain of hashes, published before the run starts and checkable afterwards.',
  ],
  growthPerMs: 0.00006,
  capE2: 100000, // rounds stop at 1,000× at the latest
  minAutoE2: 101,
  rtp: (cfg) => (10000 - cfg.edgeBp) / 10000,
};
export const crashMultiplierE2 = (elapsedMs) => Math.floor(100 * Math.exp(CRASH.growthPerMs * Math.max(0, elapsedMs)));
export const crashDurationMs = (crashE2) => Math.log(crashE2 / 100) / CRASH.growthPerMs;

export const GAME_ORDER = ['dice', 'crash', 'plinko', 'mines', 'roulette', 'blackjack', 'limbo', 'hilo', 'keno', 'wheel'];
export const gameMeta = (id) => (id === 'crash' ? CRASH : GAMES[id]);

export function configFor(id, overrides) {
  return { ...DEFAULT_CONFIG, ...(overrides?.[id] || {}) };
}

// The largest stake a player may place for these settings, so no single bet can return more than the cap.
export function maxStakeFor(id, params, cfg) {
  const game = GAMES[id];
  const top = game?.maxMultE4 ? game.maxMultE4(params, cfg) : 0;
  if (!top) return cfg.maxStake;
  return Math.max(cfg.minStake, Math.min(cfg.maxStake, Math.floor((cfg.maxPayout * E4) / top)));
}

export function checkStake(stake, cfg, max = cfg.maxStake) {
  if (!isInt(stake) || stake <= 0) throw new GameError('BAD_STAKE', 'Enter a stake.');
  if (stake < cfg.minStake) throw new GameError('BAD_STAKE', `The smallest stake here is ${(cfg.minStake / 100).toFixed(2)}.`, { min: cfg.minStake });
  if (stake > max) throw new GameError('BAD_STAKE', `The largest stake for these settings is ${(max / 100).toFixed(2)}.`, { max });
}

// Settle an instant game in one call. Returns what the server stores and the player sees.
export function settleInstant(id, at, rawParams, stake, cfg) {
  const game = GAMES[id];
  if (!game || game.kind !== 'instant') throw new GameError('UNKNOWN_GAME', 'There is no game by that name.');
  const params = game.normalize(rawParams);
  const total = game.stakeOf ? game.stakeOf(params) : stake;
  if (game.stakeOf && stake !== total) throw new GameError('BAD_STAKE', 'The stake does not match the chips on the table.');
  checkStake(total, cfg, maxStakeFor(id, params, cfg));
  const out = game.resolve(at, params, cfg);
  const payout = Math.min(cfg.maxPayout, out.exactPayout ?? payoutOf(total, out.multE4));
  return { params, stake: total, multE4: out.multE4, payout, result: out.result };
}

// What a finished round game pays, given the base stake.
export function roundPayout(state, baseStake, cfg) {
  return Math.min(cfg.maxPayout, payoutOf(baseStake, state.multE4));
}
