// Dice, Limbo, Keno and Wheel: one press, one result.

import { html, useState, useRef, useEffect } from '../../vendor/htm-preact.js';
import { GAMES, E4, maxStakeFor, kenoTable, wheelTable, KENO_NUMBERS, KENO_MAX_PICKS, WHEEL_SEGMENTS, payoutOf } from '../../shared/games.js';
import { fmt, fmtMult, fmtPct } from '../../shared/money.js';
import { useRemembered } from '../state.js';
import { Field, Seg, PaceButton, Verdict, KeyHint, off, useGridKeys } from '../ui.js';
import { useCasino, GamePage, StakeField, useFrames, reducedMotion } from './shell.js';

const RISK_OPTIONS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function Facts({ rows }) {
  return html`<div class="facts">${rows.map(([label, value]) => html`<div key=${label}><span>${label}</span><b>${value}</b></div>`)}</div>`;
}

// ---- Dice ----
export function Dice() {
  const c = useCasino('dice');
  const [target, setTarget] = useRemembered('dice:line', 50.5);
  const [direction, setDirection] = useRemembered('dice:way', 'over');
  const [marker, setMarker] = useState(null);
  const [bet, setBet] = useState(null);
  const p = { target: clamp(Math.round(Number(target) * 100) / 100 || 50.5, 2, 98), direction };
  const G = GAMES.dice;
  const multE4 = G.multE4(p, c.cfg);
  const max = maxStakeFor('dice', p, c.cfg);
  const zone = direction === 'over' ? { left: p.target, width: 100 - p.target } : { left: 0, width: p.target };

  async function roll() {
    const out = await c.play(p);
    if (!out) return;
    setBet(null);
    setMarker({ roll: out.bet.result.roll, win: out.bet.result.win });
    setTimeout(() => { out.reveal(); setBet(out.bet); }, reducedMotion() ? 0 : 800);
  }

  const stage = html`<div class="stage">
    <div class="scale">
      <div class="track"></div>
      <div class="zone" style=${`left:${zone.left}%;width:${zone.width}%`}></div>
      <div class="line" style=${`left:${p.target}%`}></div>
      ${marker ? html`<div class=${`roll num ${bet && marker.win ? 'win' : ''}`} style=${`left:${marker.roll}%`}>${marker.roll.toFixed(2)}</div>` : null}
      <div class="ticks"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
      <input type="range" min="2" max="98" step="0.5" value=${p.target} aria-label="Line to roll against" disabled=${c.busy} onInput=${(e) => setTarget(Number(e.target.value))} />
    </div>
    <p class="small muted" style="text-align:center">The shaded part of the scale wins. Drag the line to move it.</p>
    <${Verdict} bet=${bet} />
  </div>`;

  const controls = html`
    <${StakeField} c=${c} max=${max} disabled=${c.busy} />
    <${Field} id="dice-line" label="Line" hint="Between 2 and 98">
      <input id="dice-line" class="input fig" inputmode="decimal" value=${p.target} disabled=${c.busy} onChange=${(e) => setTarget(clamp(Number(e.target.value) || 50.5, 2, 98))} />
    <//>
    <${Seg} label="Direction" value=${direction} onChange=${setDirection} options=${[['over', 'Roll over'], ['under', 'Roll under']]} />
    <${Facts} rows=${[['Chance', fmtPct(G.chance(p))], ['Pays', fmtMult(multE4, 4)], ['Returns if it wins', Number.isNaN(c.stake) ? '–' : fmt(payoutOf(c.stake, multE4))]]} />
    <${PaceButton} onClick=${roll} disabled=${c.busy || !!c.stakeError}>Roll<//>`;

  return html`<${GamePage} id="dice" c=${c} rtp=${G.rtp(p, c.cfg)} stage=${stage} controls=${controls} />`;
}

// ---- Limbo ----
export function Limbo() {
  const c = useCasino('limbo');
  const [targetText, setTargetText] = useRemembered('limbo:target', '2.00');
  const [shown, setShown] = useState(null);
  const [bet, setBet] = useState(null);
  const frames = useFrames();
  const target = Number(targetText);
  const valid = target >= 1.01 && target <= 1000000;
  const G = GAMES.limbo;
  const p = { target: valid ? Math.round(target * 100) / 100 : 2 };
  const max = maxStakeFor('limbo', p, c.cfg);

  async function draw() {
    const out = await c.play(p);
    if (!out) return;
    setBet(null);
    const landed = out.bet.result.landed;
    const duration = reducedMotion() ? 1 : 900;
    frames((ms) => {
      const k = Math.min(1, ms / duration);
      setShown(Math.exp(Math.log(landed) * (1 - (1 - k) ** 3)));
      if (k < 1) return true;
      setShown(landed);
      out.reveal();
      setBet(out.bet);
      return false;
    });
  }

  const stage = html`<div class="stage">
    <p class="muted small" style="text-align:center">Target ${p.target.toFixed(2)}×</p>
    <p class=${`bigfig ${bet ? (bet.result.win ? 'win' : 'lost') : ''}`}>${(shown ?? 1).toFixed(2)}×</p>
    <${Verdict} bet=${bet} />
  </div>`;

  const controls = html`
    <${StakeField} c=${c} max=${max} disabled=${c.busy} />
    <${Field} id="limbo-target" label="Target multiplier" hint="1.01× or more" error=${valid ? null : 'Enter a target of 1.01 or more.'}>
      <div class="withunit"><input id="limbo-target" class="input fig" inputmode="decimal" value=${targetText} disabled=${c.busy} onInput=${(e) => setTargetText(e.target.value)} /><span class="unit">×</span></div>
    <//>
    <${Facts} rows=${[['Chance', fmtPct(G.chance(p, c.cfg))], ['Returns if it wins', Number.isNaN(c.stake) ? '–' : fmt(payoutOf(c.stake, G.multE4(p)))]]} />
    <${PaceButton} onClick=${draw} disabled=${c.busy || !valid || !!c.stakeError}>Draw<//>`;

  return html`<${GamePage} id="limbo" c=${c} rtp=${G.rtp(p, c.cfg)} stage=${stage} controls=${controls} />`;
}

// ---- Keno ----
export function Keno() {
  const c = useCasino('keno');
  const [picks, setPicks] = useRemembered('keno:picks', [4, 11, 18, 27, 33]);
  const [drawn, setDrawn] = useState([]);
  const [bet, setBet] = useState(null);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const grid = useGridKeys();
  const G = GAMES.keno;
  const table = picks.length ? kenoTable(picks.length, c.cfg.edgeBp) : [];
  const p = { picks };
  const max = picks.length ? maxStakeFor('keno', p, c.cfg) : c.cfg.maxStake;
  const hits = picks.filter((n) => drawn.includes(n)).length;

  const toggle = (n) => {
    if (c.busy) return;
    setDrawn([]); setBet(null);
    setPicks(picks.includes(n) ? picks.filter((x) => x !== n) : picks.length < KENO_MAX_PICKS ? [...picks, n].sort((a, b) => a - b) : picks);
  };
  const quick = () => {
    const count = picks.length || 5;
    const pool = Array.from({ length: KENO_NUMBERS }, (_, i) => i + 1);
    const out = [];
    while (out.length < count) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    setDrawn([]); setBet(null); setPicks(out.sort((a, b) => a - b));
  };

  async function draw() {
    const out = await c.play(p);
    if (!out) return;
    setBet(null); setDrawn([]);
    const all = out.bet.result.drawn;
    let i = 0;
    const step = () => {
      i += 1;
      setDrawn(all.slice(0, i));
      if (i < all.length) timer.current = setTimeout(step, reducedMotion() ? 0 : 170);
      else { out.reveal(); setBet(out.bet); }
    };
    step();
  }

  const stage = html`<div class="stage">
    <div class="keno" role="group" aria-label="Numbers 1 to 40" aria-describedby="keno-keys" ...${grid.keys}>
      ${Array.from({ length: KENO_NUMBERS }, (_, i) => i + 1).map((n) => {
        const picked = picks.includes(n), out = drawn.includes(n);
        return html`<button type="button" key=${n} tabindex=${grid.tab(n - 1)} aria-pressed=${String(picked)} class=${picked && out ? 'hit' : out ? 'drawn' : ''} onClick=${() => toggle(n)}>${n}</button>`;
      })}
    </div>
    <${KeyHint} id="keno-keys">Arrow keys move between numbers. Enter or Space picks one, or drops it.<//>
    <div class="prizes" aria-label="Prize table">
      ${table.map((m, h) => (m ? html`<span key=${h} class=${bet && h === hits ? 'on' : ''}>${h} ${h === 1 ? 'hit pays' : 'hits pay'} ${fmtMult(m)}</span>` : null))}
    </div>
    <${Verdict} bet=${bet} />
  </div>`;

  const controls = html`
    <${StakeField} c=${c} max=${max} disabled=${c.busy} />
    <${Facts} rows=${[['Your numbers', `${picks.length} of ${KENO_MAX_PICKS}`], ['Top prize', picks.length ? fmtMult(Math.max(...table)) : '–']]} />
    <div class="choices">
      <button type="button" class="btn quiet slim" disabled=${c.busy} onClick=${quick}>Pick for me</button>
      <button type="button" class="btn quiet slim" ...${off(c.busy || !picks.length, () => { setPicks([]); setDrawn([]); setBet(null); })}>Clear</button>
    </div>
    <${PaceButton} onClick=${draw} disabled=${c.busy || !picks.length || !!c.stakeError}>Draw ten numbers<//>`;

  return html`<${GamePage} id="keno" c=${c} rtp=${picks.length ? G.rtp(p, c.cfg) : 0.99} stage=${stage} controls=${controls} />`;
}

// ---- Wheel ----
const TIER_FILL = ['var(--sheet)', 'var(--wash)', 'var(--slip)', 'var(--ink)'];

export function Wheel() {
  const c = useCasino('wheel');
  const [risk, setRisk] = useRemembered('wheel:risk', 'medium');
  const [angle, setAngle] = useState(0);
  const [bet, setBet] = useState(null);
  const G = GAMES.wheel;
  const p = { risk };
  const table = wheelTable(risk, c.cfg.edgeBp);
  const values = [...new Set(table.segments)].sort((a, b) => a - b);
  const step = 360 / WHEEL_SEGMENTS;
  const max = maxStakeFor('wheel', p, c.cfg);

  async function spin() {
    const out = await c.play(p);
    if (!out) return;
    setBet(null);
    const seg = out.bet.result.segment;
    setAngle(Math.floor(angle / 360) * 360 - 1440 - (seg * step + step / 2));
    setTimeout(() => { out.reveal(); setBet(out.bet); }, reducedMotion() ? 0 : 2900);
  }

  const wedge = (i) => {
    const a0 = ((i * step - 90) * Math.PI) / 180, a1 = (((i + 1) * step - 90) * Math.PI) / 180;
    const pt = (a, r) => `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`;
    return `M${pt(a0, 46)} L${pt(a0, 96)} A96 96 0 0 1 ${pt(a1, 96)} L${pt(a1, 46)} A46 46 0 0 0 ${pt(a0, 46)}Z`;
  };

  const stage = html`<div class="stage">
    <div class="wheelbox">
      <svg viewBox="-100 -100 200 200" role="img" aria-label=${`Wheel with ${WHEEL_SEGMENTS} segments`}>
        <g class="spin" style=${`transform:rotate(${angle}deg)`}>
          ${table.segments.map((m, i) => html`<path key=${i} d=${wedge(i)} fill=${TIER_FILL[values.indexOf(m)]} stroke="var(--ink-2)" stroke-width="0.6" />`)}
        </g>
        <circle r="45" fill="var(--paper)" stroke="var(--rule)" />
        <text y="8" text-anchor="middle" font-size="22" font-weight="700" fill=${bet && bet.payout > bet.stake ? 'var(--gain)' : 'var(--ink)'}>${bet ? fmtMult(bet.multE4) : ''}</text>
      </svg>
      <span class="pointer" aria-hidden="true"></span>
    </div>
    <div class="legend">
      ${table.tiers.map((t) => html`<span key=${t.multE4}><i style=${`background:${TIER_FILL[values.indexOf(t.multE4)]}`}></i>${t.count} ${t.multE4 ? `pay ${fmtMult(t.multE4)}` : 'blank'}</span>`)}
    </div>
    <${Verdict} bet=${bet} />
  </div>`;

  const controls = html`
    <${StakeField} c=${c} max=${max} disabled=${c.busy} />
    <div class="field"><span class="label">Risk</span><${Seg} label="Risk" value=${risk} onChange=${(v) => { if (!c.busy) { setRisk(v); setBet(null); } }} options=${RISK_OPTIONS} /></div>
    <${Facts} rows=${[['Top prize', fmtMult(Math.max(...table.segments))], ['Blank segments', `${table.segments.filter((m) => m === 0).length} of ${WHEEL_SEGMENTS}`]]} />
    <${PaceButton} onClick=${spin} disabled=${c.busy || !!c.stakeError}>Spin<//>`;

  return html`<${GamePage} id="wheel" c=${c} rtp=${G.rtp(p, c.cfg)} stage=${stage} controls=${controls} />`;
}

export { Facts, RISK_OPTIONS, E4 };
