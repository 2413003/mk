// Plinko and Roulette.

import { html, useState, useRef, useEffect } from '../../vendor/htm-preact.js';
import { GAMES, E4, maxStakeFor, plinkoTable, plinkoProbs, PLINKO_ROWS, ROULETTE_WHEEL_ORDER, rouletteColour } from '../../shared/games.js';
import { fmt, fmtMult, fmtPct } from '../../shared/money.js';
import { useRemembered, useStore, say } from '../state.js';
import { Seg, Stepper, PaceButton, Verdict, KeyHint, off, useGridKeys } from '../ui.js';
import { useCasino, GamePage, StakeField, useFrames, reducedMotion, cssVar } from './shell.js';
import { Facts, RISK_OPTIONS } from './instant.js';

// ---- Plinko ----
const BOARD = { w: 520, h: 300, top: 22, bottom: 14 };

function boardGeometry(rows) {
  const dx = Math.min(34, (BOARD.w - 24) / (rows + 1));
  const dy = (BOARD.h - BOARD.top - BOARD.bottom) / rows;
  const peg = (r, k) => ({ x: BOARD.w / 2 + (k - r / 2) * dx, y: BOARD.top + r * dy });
  return { dx, dy, peg };
}

export function Plinko() {
  const c = useCasino('plinko');
  const s = useStore();
  const [rows, setRows] = useRemembered('plinko:rows', 12);
  const [risk, setRisk] = useRemembered('plinko:risk', 'medium');
  const [hit, setHit] = useState(null);
  const [bet, setBet] = useState(null);
  const canvas = useRef(null);
  const frames = useFrames();
  const G = GAMES.plinko;
  const p = { rows, risk };
  const table = plinkoTable(rows, risk, c.cfg.edgeBp);
  const probs = plinkoProbs(rows);
  const max = maxStakeFor('plinko', p, c.cfg);

  function paint(ball) {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== BOARD.w * dpr) { cv.width = BOARD.w * dpr; cv.height = BOARD.h * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, BOARD.w, BOARD.h);
    const { peg } = boardGeometry(rows);
    ctx.fillStyle = cssVar('--ink-2');
    for (let r = 0; r < rows; r++) for (let k = 0; k <= r; k++) {
      const { x, y } = peg(r, k);
      ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
    }
    if (ball) {
      ctx.fillStyle = cssVar('--stamp');
      ctx.beginPath(); ctx.arc(ball.x, ball.y, 6, 0, Math.PI * 2); ctx.fill();
    }
  }
  useEffect(() => { paint(null); }, [rows, s.route]);

  async function drop() {
    const out = await c.play(p);
    if (!out) return;
    setBet(null); setHit(null);
    const { peg, dy } = boardGeometry(rows);
    const path = out.bet.result.path;
    const points = [{ x: BOARD.w / 2, y: BOARD.top - 16 }];
    let k = 0;
    for (let r = 0; r < rows; r++) { const q = peg(r, k); points.push({ x: q.x, y: q.y - 9 }); k += path[r]; }
    const last = peg(rows, k);
    points.push({ x: last.x, y: Math.min(BOARD.h - 8, last.y - dy / 2 + 12) });
    const stepMs = reducedMotion() ? 1 : 130;
    frames((ms) => {
      const f = ms / stepMs;
      const i = Math.floor(f);
      if (i >= points.length - 1) {
        paint(points[points.length - 1]);
        setHit(out.bet.result.slot);
        out.reveal();
        setBet(out.bet);
        return false;
      }
      const t = f - i, a = points[i], b = points[i + 1];
      paint({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t * t - Math.sin(Math.PI * t) * 5 });
      return true;
    });
  }

  const label = (m) => (m >= 100 * E4 ? Math.round(m / E4) : m / E4);
  const { dx, peg } = boardGeometry(rows);
  const stagger = rows >= 12; // too many slots to label side by side: alternate between two rows
  const slotStyle = (i) => {
    const width = stagger ? dx * 2 - 4 : dx - 3;
    const centre = peg(rows, i).x;
    return `left:${(((centre - width / 2) / BOARD.w) * 100).toFixed(3)}%;width:${((width / BOARD.w) * 100).toFixed(3)}%;top:${stagger && i % 2 ? 26 : 0}px`;
  };
  const stage = html`<div class="stage">
    <div class="plinko">
      <canvas ref=${canvas} width=${BOARD.w} height=${BOARD.h} role="img" aria-label=${`Plinko board with ${rows} rows of pegs`}></canvas>
      <div class=${`slots ${stagger ? 'stagger' : ''}`} aria-label="What each slot pays, left to right">
        ${table.map((m, i) => html`<span key=${i} style=${slotStyle(i)} class=${hit === i ? 'hit' : m >= 2 * E4 ? 'high' : ''} title=${`${fmtMult(m)}, chance ${fmtPct(probs[i], 3)}`}>${label(m)}</span>`)}
      </div>
    </div>
    <${Verdict} bet=${bet} />
  </div>`;

  const controls = html`
    <${StakeField} c=${c} max=${max} disabled=${c.busy} />
    <div class="field"><span class="label">Rows</span><${Stepper} label="Rows of pegs" value=${rows} min=${PLINKO_ROWS[0]} max=${PLINKO_ROWS[PLINKO_ROWS.length - 1]} onChange=${(v) => { if (!c.busy) { setRows(v); setHit(null); setBet(null); } }} /></div>
    <div class="field"><span class="label">Risk</span><${Seg} label="Risk" value=${risk} onChange=${(v) => { if (!c.busy) { setRisk(v); setHit(null); setBet(null); } }} options=${RISK_OPTIONS} /></div>
    <${Facts} rows=${[['Edge slots pay', fmtMult(table[0])], ['Chance of an edge slot', fmtPct(probs[0] * 2, 3)], ['Centre pays', fmtMult(table[Math.floor(rows / 2)])], ['Chance of the centre', fmtPct(rows % 2 ? probs[Math.floor(rows / 2)] * 2 : probs[rows / 2], 1)]]} />
    <${PaceButton} onClick=${drop} disabled=${c.busy || !!c.stakeError}>Drop the ball<//>`;

  return html`<${GamePage} id="plinko" c=${c} rtp=${G.rtp(p, c.cfg)} stage=${stage} controls=${controls} />`;
}

// ---- Roulette ----
const CHIPS = [10, 50, 100, 500, 1000];
const chipText = (v) => (v % 100 === 0 ? String(v / 100) : (v / 100).toFixed(2));
const POCKET_FILL = { red: 'var(--slip)', black: 'var(--ink)', green: 'var(--gain)' };
const POCKET_TEXT = { red: 'var(--slip-ink)', black: 'var(--on-ink)', green: 'var(--paper)' };

export function Roulette() {
  const c = useCasino('roulette');
  const [chip, setChip] = useRemembered('roulette:chip', 100);
  const [bets, setBets] = useState({});
  const [angle, setAngle] = useState(0);
  const [bet, setBet] = useState(null);
  const [winner, setWinner] = useState(null);
  const grid = useGridKeys();
  const G = GAMES.roulette;
  const total = Object.values(bets).reduce((sum, v) => sum + v, 0);
  const step = 360 / 37;

  const put = (type, value, name) => {
    if (c.busy) return;
    const key = `${type}:${value ?? ''}`;
    if (total + chip > c.cfg.maxStake) { c.setError(`The table takes up to ${fmt(c.cfg.maxStake)} a spin.`); return; }
    c.setError(null); setBet(null); setWinner(null);
    setBets({ ...bets, [key]: (bets[key] || 0) + chip });
    say(`${fmt((bets[key] || 0) + chip)} on ${name}. ${fmt(total + chip)} on the table.`);
  };
  const on = (type, value) => bets[`${type}:${value ?? ''}`];
  // A cell's name for screen readers says what is riding on it, which the chip shows everyone else.
  const named = (name, type, value) => (on(type, value) ? `${name}, ${fmt(on(type, value))} on it` : name);
  const Chip = ({ type, value }) => (on(type, value) ? html`<span class="chip">${chipText(on(type, value))}</span>` : null);

  async function spin() {
    const list = Object.entries(bets).map(([key, amount]) => {
      const [type, v] = key.split(':');
      return { type, value: v === '' ? undefined : Number(v), amount };
    });
    const out = await c.play({ bets: list }, total);
    if (!out) return;
    setBet(null); setWinner(null);
    const n = out.bet.result.number;
    const i = ROULETTE_WHEEL_ORDER.indexOf(n);
    setAngle(Math.floor(angle / 360) * 360 - 1440 - (i * step + step / 2));
    setTimeout(() => { out.reveal(); setBet(out.bet); setWinner(n); }, reducedMotion() ? 0 : 2900);
  }

  const wedge = (i) => {
    const a0 = ((i * step - 90) * Math.PI) / 180, a1 = (((i + 1) * step - 90) * Math.PI) / 180;
    const pt = (a, r) => `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`;
    return `M${pt(a0, 62)} L${pt(a0, 96)} A96 96 0 0 1 ${pt(a1, 96)} L${pt(a1, 62)} A62 62 0 0 0 ${pt(a0, 62)}Z`;
  };

  // The table is one tab stop (useGridKeys). Each cell's place counts through the table in page order:
  // zero is 0, the numbers are 1 to 36, then the dozens, the columns and the six even-money bets.
  const cell = (n) => html`<button type="button" key=${n} tabindex=${grid.tab(n)} class=${`cell ${rouletteColour(n)} ${winner === n ? 'winner' : ''}`} aria-label=${named(`${n} ${rouletteColour(n)}`, 'straight', n)} onClick=${() => put('straight', n, `${n} ${rouletteColour(n)}`)}>${n}<${Chip} type="straight" value=${n} /></button>`;
  const outside = (place, type, value, text) => html`<button type="button" key=${`${type}${value ?? ''}`} tabindex=${grid.tab(place)} class="cell" aria-label=${named(text, type, value)} onClick=${() => put(type, value, text)}>${text}<${Chip} type=${type} value=${value} /></button>`;

  const stage = html`<div class="stage">
    <div class="wheelbox" style="width:min(100%,260px)">
      <svg viewBox="-100 -100 200 200" role="img" aria-label="Single-zero roulette wheel">
        <g class="spin" style=${`transform:rotate(${angle}deg)`}>
          ${ROULETTE_WHEEL_ORDER.map((n, i) => {
            const colour = rouletteColour(n);
            const mid = i * step + step / 2;
            return html`<g key=${n}>
              <path d=${wedge(i)} fill=${POCKET_FILL[colour]} stroke="var(--paper)" stroke-width="0.5" />
              <text transform=${`rotate(${mid}) translate(0 -77)`} text-anchor="middle" font-size="8" font-weight="700" fill=${POCKET_TEXT[colour]}>${n}</text>
            </g>`;
          })}
        </g>
        <circle r="61" fill="var(--paper)" stroke="var(--rule)" />
        <text y="12" text-anchor="middle" font-size="36" font-weight="700" fill="var(--ink)">${winner ?? ''}</text>
      </svg>
      <span class="pointer" aria-hidden="true"></span>
    </div>
    <${Verdict} bet=${bet} />
    <div class="felt" role="group" aria-label="Roulette table" aria-describedby="roulette-keys" ...${grid.keys}>
      <button type="button" tabindex=${grid.tab(0)} class=${`cell green ${winner === 0 ? 'winner' : ''}`} aria-label=${named('0 green', 'straight', 0)} onClick=${() => put('straight', 0, '0 green')}>0<${Chip} type="straight" value=${0} /></button>
      <div class="nums">${Array.from({ length: 36 }, (_, i) => cell(i + 1))}</div>
      <div class="outside">${[1, 2, 3].map((d) => outside(36 + d, 'dozen', d, `${d * 12 - 11} to ${d * 12}`))}</div>
      <div class="outside">${[1, 2, 3].map((d) => outside(39 + d, 'column', d, `${d}, ${d + 3}, ${d + 6} to ${d + 33}`))}</div>
      <div class="outside six">${[outside(43, 'low', undefined, '1 to 18'), outside(44, 'even', undefined, 'Even'), outside(45, 'red', undefined, 'Red'), outside(46, 'black', undefined, 'Black'), outside(47, 'odd', undefined, 'Odd'), outside(48, 'high', undefined, '19 to 36')]}</div>
    </div>
    <${KeyHint} id="roulette-keys">Arrow keys move around the table. Enter or Space puts a chip down.<//>
  </div>`;

  const controls = html`
    <div class="field"><span class="label">Chip</span><${Seg} label="Chip value" value=${chip} onChange=${setChip} options=${CHIPS.map((v) => [v, chipText(v)])} /></div>
    <p class="small muted">Tap the table to place a chip. Tap again to add another.</p>
    <${Facts} rows=${[['On the table', fmt(total)], ['Table maximum', fmt(c.cfg.maxStake)]]} />
    <button type="button" class="btn quiet slim" ...${off(c.busy || !total, () => { setBets({}); setBet(null); setWinner(null); })}>Clear the table</button>
    <${PaceButton} onClick=${spin} disabled=${c.busy || !total}>Spin<//>`;

  return html`<${GamePage} id="roulette" c=${c} rtp=${G.rtp()} stage=${stage} controls=${controls} />`;
}
