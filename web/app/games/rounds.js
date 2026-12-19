// Mines, Hi-Lo and Blackjack: games played over several moves. The server holds each round's state;
// this file only shows it and sends the player's moves.

import { html, useState, useEffect, useRef } from '../../vendor/htm-preact.js';
import { GAMES, MINES_TILES, minesMultE4 } from '../../shared/games.js';
import { fmt, fmtMult, fmtPct } from '../../shared/money.js';
import { useRemembered } from '../state.js';
import { Stepper, PaceButton, Verdict, Card, KeyHint, off, useGridKeys } from '../ui.js';
import { BLACKJACK_OUTCOME as OUTCOME } from '../say.js';
import { useCasino, GamePage, StakeField } from './shell.js';
import { Facts } from './instant.js';

function useRound(c) {
  const [round, setRound] = useState(null);
  useEffect(() => { c.resume().then((r) => r && setRound(r)); }, []);
  const open = round?.status === 'open';
  const acted = useRef(false); // focus is only ever moved after the player has pressed something here
  // When the control just pressed leaves the page (Deal gives way to Hit and Stand, or the round ends),
  // focus goes to the next thing to press instead of falling back to the top of the page.
  // A control that has just been switched off (a Mines tile when the round ends on a mine) still holds
  // focus for a moment before the browser lets go of it: that counts as having lost it.
  useEffect(() => {
    const at = document.activeElement;
    if (!acted.current || (at && at !== document.body && !at.matches(':disabled'))) return;
    document.querySelector(open ? '.minefield button:not(.safe), .moves .btn' : '.controls .go .btn')?.focus({ preventScroll: true });
  }, [round]);
  const start = async (params) => { acted.current = true; const r = await c.start(params); if (r) setRound(r); };
  const move = async (action) => { if (!open) return; acted.current = true; const r = await c.act(round, action); if (r) setRound(r); };
  const settled = round && !open ? { stake: round.stake, payout: round.payout } : null;
  return { round, open, start, move, settled };
}

// ---- Mines ----
export function Mines() {
  const c = useCasino('mines');
  const [mines, setMines] = useRemembered('mines:count', 3);
  const { round, open, start, move, settled } = useRound(c);
  const grid = useGridKeys();
  const st = round?.state;
  const count = open ? st.mines : mines;

  const tile = (i) => {
    const turned = st?.picked.includes(i);
    const mine = st?.minesAt?.includes(i);
    const cls = turned ? 'safe' : mine ? `mine ${st.hit === i ? 'hit' : ''}` : st?.done ? 'dim' : '';
    const label = turned ? `Tile ${i + 1}, safe` : mine ? `Tile ${i + 1}, mine` : `Tile ${i + 1}, face down`;
    return html`<button type="button" key=${i} tabindex=${grid.tab(i)} class=${cls} aria-label=${label} disabled=${!open} ...${off(turned || c.busy, () => move({ type: 'pick', tile: i }))}>${turned ? '●' : mine ? '✕' : ''}</button>`;
  };

  const stage = html`<div class="stage">
    <div class="minefield" role="group" aria-label="Twenty-five tiles" aria-describedby="mines-keys" ...${grid.keys}>${Array.from({ length: MINES_TILES }, (_, i) => tile(i))}</div>
    <${KeyHint} id="mines-keys">Arrow keys move between tiles. Enter or Space turns one.<//>
    ${open ? html`<p class="verdict">${st.picked.length ? `Worth ${fmt(round.cashValue)} now` : 'Turn a tile to begin'}</p>` : html`<${Verdict} bet=${settled} />`}
  </div>`;

  const controls = html`
    <${StakeField} c=${c} disabled=${open || c.busy} />
    <div class="field"><span class="label">Mines</span><${Stepper} label="Number of mines" value=${count} min=${1} max=${24} onChange=${(v) => { if (!open) setMines(v); }} /></div>
    <${Facts} rows=${open
      ? [['Multiplier now', fmtMult(st.multE4)], ['Next safe tile makes it', fmtMult(st.nextE4)], ['Safe tiles left', MINES_TILES - st.mines - st.picked.length], ['Chance next is safe', fmtPct((MINES_TILES - st.mines - st.picked.length) / (MINES_TILES - st.picked.length), 1)]]
      : [['First safe tile pays', fmtMult(minesMultE4(mines, 1, c.cfg.edgeBp))], ['Chance it is safe', fmtPct((MINES_TILES - mines) / MINES_TILES, 1)]]} />
    ${open
      ? html`<div class="go"><button type="button" class="btn wide" ...${off(c.busy || !st.picked.length, () => move({ type: 'cashout' }))}>Take ${fmt(round.cashValue)}</button></div>`
      : html`<${PaceButton} onClick=${() => start({ mines })} disabled=${c.busy || !!c.stakeError}>Start a round<//>`}`;

  return html`<${GamePage} id="mines" c=${c} rtp=${GAMES.mines.rtp({}, c.cfg)} stage=${stage} controls=${controls} />`;
}

// ---- Hi-Lo ----
export function HiLo() {
  const c = useCasino('hilo');
  const { round, open, start, move, settled } = useRound(c);
  const st = round?.state;
  const cards = st?.cards || [];
  const current = cards[cards.length - 1];

  const stage = html`<div class="stage">
    <div class="hand" aria-label="Earlier cards">${cards.slice(0, -1).slice(-7).map((card, i) => html`<${Card} key=${i} card=${card} size="small" />`)}</div>
    <div class="hand">${current ? html`<${Card} card=${current} size="big" />` : html`<${Card} size="big" />`}</div>
    ${open
      ? html`<p class="verdict">${st.steps ? `${st.steps} right, worth ${fmt(round.cashValue)} now` : 'Call the next card'}</p>`
      : round ? html`<${Verdict} bet=${settled} />` : html`<p class="verdict muted">Deal to see your first card</p>`}
  </div>`;

  const choice = (key) => {
    const ch = st.choices[key];
    return html`<button type="button" class="btn" ...${off(c.busy, () => move({ type: key }))}>
      ${ch.label}<small>${fmtPct(ch.ranks / 13, 0)} chance, makes it ${fmtMult(ch.multE4)}</small>
    </button>`;
  };

  const controls = html`
    <${StakeField} c=${c} disabled=${open || c.busy} />
    ${open ? html`<div class="go">
      <div class="moves" style="grid-auto-flow:row">${choice('hi')}${choice('lo')}</div>
      <button type="button" class="btn quiet wide" ...${off(c.busy || !st.steps, () => move({ type: 'cashout' }))}>Take ${fmt(round.cashValue)}</button></div>`
    : html`<${Facts} rows=${[['Ace is', 'low'], ['King is', 'high']]} />
      <${PaceButton} onClick=${() => start({})} disabled=${c.busy || !!c.stakeError}>Deal<//>`}`;

  return html`<${GamePage} id="hilo" c=${c} rtp=${GAMES.hilo.rtp({}, c.cfg)} stage=${stage} controls=${controls} />`;
}

// ---- Blackjack ----
export function Blackjack() {
  const c = useCasino('blackjack');
  const { round, open, start, move, settled } = useRound(c);
  const st = round?.state;
  const total = (t) => (t ? `${t.total}${t.soft && t.total < 21 ? ' (soft)' : ''}` : '');

  const stage = html`<div class="stage">
    <p class="handlabel">Dealer <b>${st ? total(st.dealerTotal) : ''}</b></p>
    <div class="hand">
      ${st ? st.dealer.map((card, i) => html`<${Card} key=${i} card=${card} />`) : html`<${Card} /><${Card} />`}
      ${st && !st.done ? html`<${Card} />` : null}
    </div>
    <div class="hand">${st ? st.player.map((card, i) => html`<${Card} key=${i} card=${card} />`) : html`<${Card} /><${Card} />`}</div>
    <p class="handlabel">You <b>${st ? total(st.playerTotal) : ''}</b></p>
    ${round && !open ? html`<p class="verdict">${OUTCOME[st.outcome]}</p><${Verdict} bet=${settled} />` : html`<p class="verdict">${open ? 'Your move' : ''}</p>`}
  </div>`;

  const can = (a) => round?.actions.includes(a);
  const controls = html`
    <${StakeField} c=${c} disabled=${open || c.busy} />
    ${open ? html`<div class="go">
      <div class="moves">
        <button type="button" class="btn" ...${off(c.busy, () => move({ type: 'hit' }))}>Hit</button>
        <button type="button" class="btn" ...${off(c.busy, () => move({ type: 'stand' }))}>Stand</button>
      </div>
      <button type="button" class="btn quiet wide" ...${off(c.busy || !can('double'), () => move({ type: 'double' }))}>Double for ${fmt(round.baseStake)} more</button></div>`
    : html`<${Facts} rows=${[['Blackjack pays', '3 to 2'], ['Dealer stands on', '17']]} />
      <${PaceButton} onClick=${() => start({})} disabled=${c.busy || !!c.stakeError}>Deal<//>`}`;

  return html`<${GamePage} id="blackjack" c=${c} rtp=${GAMES.blackjack.rtp()} stage=${stage} controls=${controls} />`;
}
