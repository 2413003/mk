// Shared interface pieces.

import { html, useLayoutEffect, useRef, useState } from '../vendor/htm-preact.js';
import { fmt, fmtMult, fmtOdds } from '../shared/money.js';
import { gameMeta, cardLabel } from '../shared/games.js';
import { state, set, now, say, useTick, useStore, go } from './state.js';
import { describeBet, verdictText, cardName, waitLine } from './say.js';
import { nextCell } from './grid.js';
import { tabTo, outside } from './modal.js';

export { describeBet };

export const Money = ({ v, sign }) => html`<span class="num">${fmt(v, { sign })}</span>`;
export const unit = () => state.config?.currency?.unit || '';
export const timeOf = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export const dateOf = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function Field({ id, label, hint, error, children }) {
  return html`<div class="field">
    <label for=${id}>${label}</label>
    ${children}
    ${error ? html`<span class="err" role="alert">${error}</span>` : hint ? html`<span class="hint">${hint}</span>` : null}
  </div>`;
}

export function Seg({ label, value, options, onChange }) {
  return html`<div class="seg" role="group" aria-label=${label}>
    ${options.map(([v, text]) => html`<button type="button" key=${v} aria-pressed=${String(v === value)} onClick=${() => onChange(v)}>${text}</button>`)}
  </div>`;
}

// A control that is unavailable for a moment stays where the keyboard can find it. It is marked
// aria-disabled and ignores presses, instead of leaving the tab order and dropping the player's focus.
export const off = (when, onClick) => ({ 'aria-disabled': when ? 'true' : undefined, onClick: when ? undefined : onClick });

// One press, one action. A key held down repeats; the repeats are thrown away, so continued contact
// with a key never starts the next game, makes a second move or stacks another chip. Steppers only set
// a number, so they may repeat.
export const onePress = (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target.closest?.('button') && !e.target.closest('.stepper')) e.preventDefault(); };

// One tab stop for a grid of buttons: the Mines tiles, the Keno numbers, the roulette table. Tab reaches
// the cell last used and Tab again leaves the grid; the arrow keys, Home and End move between cells,
// following the grid as it is drawn at this width (nextCell). Moving only moves: nothing is turned,
// picked or staked until Enter or Space is pressed, and each of those is one press (onePress).
// Spread `keys` on the element around the buttons and give each button tabindex=${tab(i)}, where i is
// its place among the grid's buttons in page order.
export function useGridKeys() {
  const [at, setAt] = useState(0);
  const cellsOf = (box) => [...box.querySelectorAll('button')];
  const onKeyDown = (e) => {
    const cells = cellsOf(e.currentTarget);
    const from = cells.indexOf(document.activeElement);
    if (from < 0) return;
    const to = nextCell(cells.map((cell) => cell.getBoundingClientRect()), from, e.key, e);
    if (to === null) return;
    e.preventDefault(); // inside the grid these keys move focus and never scroll the page
    if (to !== from && !cells[to].disabled) cells[to].focus();
  };
  // Whatever way focus arrives (Tab, an arrow, a tap, the game moving it), that cell becomes the tab stop.
  const onFocusCapture = (e) => { const i = cellsOf(e.currentTarget).indexOf(e.target); if (i >= 0) setAt(i); };
  return { tab: (i) => (i === at ? 0 : -1), keys: { onKeyDown, onFocusCapture } };
}

// The line under a grid saying which keys work in it. It shows only while the grid has keyboard focus
// (see .keyhint in games.css), and it is the grid's description for screen readers: give the grid
// aria-describedby with the same id.
export const KeyHint = ({ id, children }) => html`<p class="keyhint small muted" id=${id}>${children}</p>`;

export function Stepper({ label, value, min, max, onChange, format = (v) => v }) {
  return html`<div class="stepper" role="group" aria-label=${label}>
    <button type="button" aria-label=${`Fewer: ${label}`} ...${off(value <= min, () => onChange(Math.max(min, value - 1)))}>−</button>
    <output aria-live="polite">${format(value)}</output>
    <button type="button" aria-label=${`More: ${label}`} ...${off(value >= max, () => onChange(Math.min(max, value + 1)))}>+</button>
  </div>`;
}

// An amount of money as text, with halve and double shortcuts where a stake is being set.
export function AmountField({ id, label, value, onInput, hint, error, shortcuts = false, disabled = false }) {
  const scale = (f) => {
    const n = Number(String(value).replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) onInput((Math.max(0.1, Math.round(n * f * 100) / 100)).toFixed(2));
  };
  return html`<${Field} id=${id} label=${label} hint=${hint} error=${error}>
    <div class="withunit">
      <input id=${id} class="input fig" inputmode="decimal" autocomplete="off" value=${value} disabled=${disabled} onInput=${(e) => onInput(e.target.value)} />
      ${shortcuts ? html`<button type="button" aria-label="Halve the stake" disabled=${disabled} onClick=${() => scale(0.5)}>½</button>
        <button type="button" aria-label="Double the stake" disabled=${disabled} onClick=${() => scale(2)}>2×</button>` : null}
      <span class="unit">${unit()}</span>
    </div>
  <//>`;
}

// A dialog is modal: while it is open it is the only part of the page that can be used.
// - It takes the keyboard when it opens: its first control, or its title when it arrives unasked
//   (startAt="title", the reminder), so that a key already on its way presses nothing.
// - Tab and Shift+Tab go round its controls and never leave (tabTo). The page behind it is switched off:
//   out of reach of the pointer, the keyboard and a screen reader (outside). The live regions stay on,
//   so a message or a spoken line is still heard.
// - Escape, or a press on the dimmed page, closes it when it has an onClose. One that must be answered
//   has none, and stays until it is answered.
// - A key held down presses nothing in it (onePress), so the press that opened it cannot also answer it.
// - When it closes, the keyboard goes back to the control it came from. Give returnTo (a ref) when that
//   control is switched off while it waits, and so has lost focus before the dialog opens.
// Dialogs can sit one on another: the reminder can arrive over the bet slip. The one in front is the one
// drawn last, which is the last in the page. Only that one has the keyboard; one behind it is switched
// off with the rest of the page, and gets the keyboard back when the one in front closes.
const TAB_STOPS = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const LIVE_REGIONS = '[aria-live], [role="status"], [role="alert"]';
const openDialogs = []; // { el, wake } for each dialog on screen
let dialogCount = 0;
const follows = (a, b) => !!(a.compareDocumentPosition(b) & 4); // b comes after a in the page
const inFront = () => openDialogs.reduce((front, d) => (!front || follows(front.el, d.el) ? d : front), null);
const takesFocus = (el) => !!el && el.isConnected && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length > 0;

export function Dialog({ title, children, onClose, describedBy, startAt = 'first', returnTo }) {
  const box = useRef(null);
  const heading = useRef(null);
  const switchedOff = useRef([]);
  const latest = useRef(null);
  latest.current = { onClose, returnTo };
  const [id] = useState(() => `dialog-${++dialogCount}`);
  const isInFront = () => inFront()?.el === box.current;
  const stops = () => [...box.current.querySelectorAll(TAB_STOPS)].filter((c) => c.getClientRects().length > 0);
  const takeKeyboard = () => ((startAt === 'title' ? null : stops()[0]) || heading.current).focus();
  const switchOffTheRest = () => {
    if (!isInFront()) return;
    const scrim = box.current.parentElement;
    // Never a dialog drawn in front of this one, even one so new that it has not opened yet.
    const holdsOneInFront = (el) => [el, ...el.querySelectorAll('.scrim')].some((x) => x.classList.contains('scrim') && follows(scrim, x));
    for (const el of outside(scrim, document.body)) {
      if (!el.inert && !el.matches(LIVE_REGIONS) && !holdsOneInFront(el)) { el.inert = true; switchedOff.current.push(el); }
    }
  };

  useLayoutEffect(() => {
    const el = box.current;
    const active = document.activeElement;
    const me = { el, wake: () => { switchOffTheRest(); if (!el.contains(document.activeElement)) takeKeyboard(); } };
    openDialogs.push(me);
    // One that opens behind another waits: it takes the keyboard when the one in front closes (wake).
    const cameFrom = isInFront() && active && active !== document.body ? active : null;
    if (isInFront()) { switchOffTheRest(); takeKeyboard(); }

    const onKey = (e) => {
      if (!isInFront()) return;
      onePress(e);
      if (e.key === 'Escape') { latest.current.onClose?.(); return; }
      if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
      const list = stops();
      const to = tabTo(list.length, list.indexOf(document.activeElement), e.shiftKey);
      if (to === null) return;
      e.preventDefault();
      (list[to] || heading.current).focus();
    };
    document.addEventListener('keydown', onKey);
    // A control that is switched off or taken away while it has focus would drop the keyboard onto the
    // page behind. It goes to the title instead, where it presses nothing.
    const keep = new MutationObserver(() => {
      const at = document.activeElement;
      if (isInFront() && (!el.contains(at) || at.matches(':disabled'))) heading.current.focus();
    });
    keep.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });

    return () => {
      keep.disconnect();
      document.removeEventListener('keydown', onKey);
      openDialogs.splice(openDialogs.indexOf(me), 1);
      for (const other of switchedOff.current) other.inert = false;
      switchedOff.current = [];
      const asked = latest.current.returnTo?.current || null;
      const back = [cameFrom, asked].find(takesFocus);
      const next = inFront();
      if (next) {
        if (back && next.el.contains(back)) back.focus();
        next.wake();
      } else if (back) back.focus();
      else if (cameFrom || asked) {
        // The control it came from has gone: the top of the page is the next best place.
        const top = document.querySelector('#main h1');
        if (top) { top.tabIndex = -1; top.focus(); }
      }
    };
  }, []);
  // Anything drawn behind the dialog after it opened is switched off as well.
  useLayoutEffect(switchOffTheRest);

  const onScrim = (e) => e.target === e.currentTarget;
  return html`<div class="scrim" onMouseDown=${(e) => { if (onScrim(e)) e.preventDefault(); }} onClick=${(e) => { if (onScrim(e) && onClose) onClose(); }}>
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby=${`${id}-title`} aria-describedby=${describedBy} tabindex="-1" ref=${box}>
      <h2 id=${`${id}-title`} tabindex="-1" ref=${heading}>${title}</h2>
      ${children}
    </div>
  </div>`;
}

export function Toasts() {
  const s = useStore();
  return html`<div class="toasts" aria-live="polite">${s.toasts.map((t) => html`<div class=${`toast ${t.kind === 'bad' ? 'bad' : ''}`} key=${t.id}>${t.text}</div>`)}</div>`;
}

// The button that starts a casino game. It waits out the pause the rules require between games,
// showing how long is left rather than silently refusing. While it waits it keeps keyboard focus
// (aria-disabled, not disabled): pressed early, it says how long is left and starts nothing.
// Each game needs its own press, begun once the button is ready: a key held down is ignored until it is
// released (see onePress), and so is a press that began during the pause and is let go after it.
export function PaceButton({ onClick, disabled, children, paced = true }) {
  const s = useStore();
  const wait = paced ? Math.max(0, s.nextAt - now()) : 0;
  useTick(100, wait > 0);
  const total = s.config.profile.casino.minCycleMs || 1;
  const notReady = !!disabled || wait > 0;
  const early = useRef(false); // the press under way began before the button was ready
  const down = () => { early.current = notReady; };
  const press = () => {
    const began = early.current;
    early.current = false;
    if (wait > 0) say(waitLine(wait));
    else if (!began && !disabled && onClick) onClick();
  };
  const keyDown = (e) => { onePress(e); if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) down(); };
  return html`<div class="go">
    <button type="button" class="btn wide" aria-disabled=${notReady ? 'true' : undefined} onClick=${press} onPointerDown=${down} onKeyDown=${keyDown} onBlur=${() => { early.current = false; }}>
      ${children}
      ${wait > 0 ? html`<span class="pace" style=${`width:${Math.min(100, 100 - (wait / total) * 100)}%`}></span>` : null}
    </button>
    <span class="wait">${wait > 0 ? waitLine(wait) : ''}</span>
  </div>`;
}

export function Stub({ bet, onCheck }) {
  const meta = gameMeta(bet.game);
  const won = bet.payout > bet.stake;
  const mult = bet.game === 'crash' ? (bet.cashedE2 ? `${(bet.cashedE2 / 100).toFixed(2)}×` : '0.00×') : fmtMult(bet.multE4 || 0);
  return html`<article class="stub" aria-label=${`${meta?.name} bet ${bet.id.slice(-6)}`}>
    <div class="tab"><small>No.</small><span class="serial">${bet.id.slice(-6).toUpperCase()}</span><small>${timeOf(bet.createdAt || Date.now())}</small></div>
    <div class="main">
      <header><span>${meta?.name}</span><span class=${won ? 'won' : ''}>${won ? 'Paid' : bet.payout > 0 ? 'Part returned' : 'No return'}</span></header>
      <dl>
        <div><dt>Stake</dt><dd>${fmt(bet.stake)}</dd></div>
        <div><dt>Multiplier</dt><dd>${mult}</dd></div>
        <div><dt>Returned</dt><dd class=${won ? 'won' : ''}>${fmt(bet.payout)}</dd></div>
      </dl>
      <p>${describeBet(bet)}</p>
      ${onCheck ? html`<button type="button" class="linkish" onClick=${() => onCheck(bet)}>Check this result</button>` : null}
    </div>
  </article>`;
}

export function checkBet(bet) {
  set({ verify: { id: bet.id, game: bet.game } });
  go('fairness');
}

// The line under a game's stage after a result. A return of the stake or less is stated, not celebrated.
// Screen readers hear the result once, through the frame's live region (say), so this line has no role.
export function Verdict({ bet }) {
  if (!bet) return html`<p class="verdict"></p>`;
  return html`<p class=${`verdict ${bet.payout > bet.stake ? 'win' : ''}`}>${verdictText(bet)}</p>`;
}

export function Card({ card, size = '' }) {
  if (!card) return html`<div class=${`card back ${size}`} role="img" aria-label="Face-down card"></div>`;
  const red = card.suit === 1 || card.suit === 2;
  const label = cardLabel(card);
  return html`<div class=${`card ${red ? 'red' : ''} ${size}`} role="img" aria-label=${cardName(card)}><span>${label.slice(0, -1)}</span><span aria-hidden="true">${label.slice(-1)}</span></div>`;
}

export const Odds = ({ e3 }) => html`<b class="num">${fmtOdds(e3)}</b>`;

const ICONS = {
  casino: 'M4 5h16v14H4zM4 10h16M9 5v14',
  sports: 'M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  slip: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  bets: 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  cashier: 'M3 7h18v10H3zM3 11h18M7 15h3',
  limits: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  fair: 'M12 4v16M5 8h14M5 8l-2 6h4zM19 8l-2 6h4zM8 20h8',
  account: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 20c1-4 4-6 8-6s7 2 8 6',
  rules: 'M6 3h9l3 3v15H6zM9 9h6M9 13h6M9 17h4',
  desk: 'M4 6h16v9H4zM2 19h20M9 15v4M15 15v4',
};
export const Icon = ({ name }) => html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${ICONS[name]} /></svg>`;

// One small ink drawing per game, used in the lobby list.
const GLYPHS = {
  dice: html`<path d="M5 26h30M9 22v8M20 22v8M31 22v8" /><path d="M24 8l4 8 4-8z" fill="currentColor" />`,
  crash: html`<path d="M5 33h30M5 33V7" /><path d="M5 31c10-1 20-6 27-22" /><path d="M32 9l3 5" />`,
  plinko: html`<circle cx="20" cy="8" r="1.6" /><circle cx="14" cy="16" r="1.6" /><circle cx="26" cy="16" r="1.6" /><circle cx="8" cy="24" r="1.6" /><circle cx="20" cy="24" r="1.6" /><circle cx="32" cy="24" r="1.6" /><path d="M4 33h7M16.5 33h7M29 33h7" />`,
  mines: html`<path d="M6 6h28v28H6zM15.3 6v28M24.6 6v28M6 15.3h28M6 24.6h28" /><path d="M18 18l4 4M22 18l-4 4" />`,
  roulette: html`<circle cx="20" cy="20" r="14" /><circle cx="20" cy="20" r="5" /><path d="M20 6v9M20 25v9M6 20h9M25 20h9" />`,
  blackjack: html`<rect x="7" y="9" width="16" height="23" rx="2" /><rect x="17" y="7" width="16" height="23" rx="2" fill="var(--paper)" /><path d="M25 14v9M21 18.500h8" />`,
  limbo: html`<path d="M5 30h30" stroke-dasharray="3 3" /><path d="M5 14h30" /><path d="M20 30V18M15 22l5-5 5 5" />`,
  hilo: html`<rect x="11" y="6" width="18" height="28" rx="2" /><path d="M20 12l-4 5h8zM20 28l-4-5h8z" fill="currentColor" />`,
  keno: html`<circle cx="10" cy="11" r="4" /><circle cx="22" cy="11" r="4" fill="currentColor" /><circle cx="33" cy="11" r="3" /><circle cx="10" cy="24" r="4" fill="currentColor" /><circle cx="22" cy="24" r="4" /><circle cx="16" cy="34" r="3" />`,
  wheel: html`<circle cx="20" cy="21" r="13" /><path d="M20 8v26M7 21h26M10.800 11.800l18.400 18.400M29.200 11.800L10.800 30.200" /><path d="M17 3h6l-3 5z" fill="currentColor" />`,
};
export const GameGlyph = ({ id }) => html`<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPHS[id]}</svg>`;

export function Wordmark({ name }) {
  if (name === 'Counterfoil') return html`<a class="wordmark" href="#home" aria-label="Counterfoil, home">Counter<span class="perf" aria-hidden="true"></span>foil</a>`;
  return html`<a class="wordmark" href="#home">${name}</a>`;
}
