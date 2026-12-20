// The sportsbook: the board of events, price buttons, and the bet slip.

import { html, useState, useEffect, useRef } from '../../vendor/htm-preact.js';
import { combinedPriceE3, potentialReturn, SLIP_RULES } from '../../shared/sportsmodel.js';
import { fmt, fmtOdds, parseAmount } from '../../shared/money.js';
import { state, set, call, setBalance, bumpSession, readyToPlay, heldByReminder, useStore, useRemembered, toggleLeg, inSlip, patchSlip, syncSlip, go, say } from '../state.js';
import { AmountField, Seg, timeOf, off } from '../ui.js';
import { pausedLine, resumedLine } from '../say.js';

export async function loadBoard() {
  try {
    const board = await call('sports.board');
    set({ board });
    syncSlip();
  } catch { /* the page shows its own empty state */ }
}

// Fold a live update into the board, noting which prices moved and which way.
export function mergeBoard(events, removed) {
  const board = state.board;
  if (!board) return;
  const byId = new Map(board.events.map((e) => [e.id, e]));
  const stamp = Date.now();
  for (const ev of events) {
    const old = byId.get(ev.id);
    if (old) {
      for (const m of ev.markets) for (const sel of m.selections) {
        const before = old.markets.find((x) => x.key === m.key)?.selections.find((x) => x.key === sel.key);
        if (before?.priceE3 && sel.priceE3 && before.priceE3 !== sel.priceE3) { sel.moved = sel.priceE3 > before.priceE3 ? 'up' : 'down'; sel.movedAt = stamp; }
      }
    }
    byId.set(ev.id, ev);
  }
  for (const id of removed || []) byId.delete(id);
  const order = { live: 0, scheduled: 1, finished: 2 };
  const list = [...byId.values()].sort((a, b) => order[a.status] - order[b.status] || a.startsAt - b.startsAt);
  set({ board: { ...board, events: list } });
  syncSlip();
}

// A price on the board. One that is not on offer is switched off. One whose event has its prices paused
// for a moment (after a goal) is back in seconds, so it stays where the keyboard can find it: it is marked
// aria-disabled and ignores presses, and whoever had the keyboard on it still has it when the price returns.
function Price({ ev, m, sel }) {
  const leg = { eventId: ev.id, market: m.key, selection: sel.key };
  const closed = !sel.open || ev.status === 'finished';
  const paused = !closed && ev.suspended > 0;
  const moved = sel.movedAt && Date.now() - sel.movedAt < 3500 ? sel.moved : null;
  const add = () => toggleLeg({ ...leg, priceE3: sel.priceE3, line: m.line, eventName: `${ev.home} v ${ev.away}`, marketName: m.name, selectionName: sel.name, open: true });
  return html`<button type="button" class="price" aria-pressed=${String(inSlip(leg))} disabled=${closed} ...${off(paused, add)}
    aria-label=${`${sel.name}, ${m.name}, ${closed ? 'not available' : paused ? 'prices paused' : fmtOdds(sel.priceE3)}`}>
    <span>${sel.name}</span>
    <b>${closed || paused ? '–' : fmtOdds(sel.priceE3)}${moved && !closed && !paused ? html` <i class=${moved} aria-label=${moved === 'up' ? 'price went up' : 'price went down'}>${moved === 'up' ? '▲' : '▼'}</i>` : null}</b>
  </button>`;
}

function Market({ ev, m, showName }) {
  return html`<div class="mkt">
    ${showName ? html`<span>${m.name}</span>` : null}
    <div class="prices">${m.selections.map((sel) => html`<${Price} key=${sel.key} ev=${ev} m=${m} sel=${sel} />`)}</div>
  </div>`;
}

export function Match({ ev, expanded, onToggle }) {
  const live = ev.status === 'live';
  const tennis = ev.sport === 'tennis';
  const set0 = tennis ? ev.score.sets[ev.score.sets.length - 1] : null;
  const score = (side, i) => (ev.status === 'scheduled' ? '' : tennis ? html`${ev.score[side]} <small class="muted">${set0[i]}</small>` : ev.score[side]);
  return html`<li class="match">
    <div class="meta">
      ${live ? html`<span class="pill live">${ev.clock.label}</span>` : ev.status === 'finished' ? html`<span class="pill">${ev.clock.label}</span>` : html`<span class="pill">Starts ${timeOf(ev.startsAt)}</span>`}
      <span>${ev.league}</span>
      ${tennis && ev.status !== 'scheduled' ? html`<span>sets, then games in this set</span>` : null}
      ${ev.suspended > 0 ? html`<span class="warn">Prices paused</span>` : null}
    </div>
    <div class="sides">
      <span>${ev.home}</span><span class="sc">${score('home', 0)}</span>
      <span>${ev.away}</span><span class="sc">${score('away', 1)}</span>
    </div>
    ${ev.markets.length ? html`<${Market} ev=${ev} m=${ev.markets[0]} showName=${expanded} />` : null}
    ${expanded ? ev.markets.slice(1).map((m) => html`<${Market} key=${m.key} ev=${ev} m=${m} showName=${true} />`) : null}
    ${onToggle && ev.markets.length > 1 && ev.status !== 'finished'
      ? html`<button type="button" class="linkish small" style="justify-self:start" aria-expanded=${String(!!expanded)} onClick=${onToggle}>${expanded ? 'Fewer markets' : `${ev.markets.length - 1} more markets`}</button>` : null}
  </li>`;
}

export function Slip({ onDone, heading = true }) {
  const s = useStore();
  const { legs, kind, stake } = s.slip;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [placed, setPlaced] = useState(null);
  const [confirmMoved, setConfirmMoved] = useState(false);
  const stakeMinor = parseAmount(stake);
  const canAcca = legs.length >= 2 && new Set(legs.map((l) => l.eventId)).size === legs.length;
  const useKind = canAcca ? kind : 'single';
  const live = legs.filter((l) => l.open !== false);
  const moved = confirmMoved && legs.some((l) => l.was);
  // A selection that has closed has to come off the slip. One that is paused is only waiting for its
  // event's prices to come back (a few seconds after a goal): the slip keeps it and says so, and the
  // button waits with it, where the keyboard can still find it (off).
  const closed = legs.some((l) => l.open === false && !l.paused);
  const waiting = pausedLine(legs);
  const held = closed || !!waiting; // no price to quote for the slip as it stands
  // Screen readers hear a pause once when it begins and once when it ends, through the frame's live region.
  // The line on the slip has no role of its own, so it is not read twice; "Place bet" is described by it.
  const before = useRef(legs);
  useEffect(() => {
    const line = closed ? '' : waiting || resumedLine(before.current, legs);
    before.current = legs;
    if (line) say(line);
  }, [legs]);
  const waitingId = heading ? 'slip-waiting' : 'slip-waiting-dialog';
  const price = useKind === 'acca' ? combinedPriceE3(live) : null;
  const total = Number.isNaN(stakeMinor) ? 0 : useKind === 'acca' ? stakeMinor : stakeMinor * legs.length;
  const returns = Number.isNaN(stakeMinor) ? 0 : useKind === 'acca' ? potentialReturn(stakeMinor, price) : live.reduce((sum, l) => sum + potentialReturn(stakeMinor, l.priceE3), 0);

  async function place() {
    if (busy || waiting || !readyToPlay()) return;
    setBusy(true); setError(null);
    try {
      const out = await call('sports.place', {
        kind: useKind, stake: stakeMinor, acceptChanges: confirmMoved,
        legs: legs.map((l) => ({ eventId: l.eventId, market: l.market, selection: l.selection, priceE3: l.priceE3, line: l.line })),
      });
      setBalance(out.balance);
      bumpSession(total, 0);
      setPlaced(out.bets);
      setConfirmMoved(false);
      patchSlip({ legs: [] });
      set({ betsStamp: Date.now() });
    } catch (err) {
      if (err.code === 'PRICE_CHANGED' && err.quotes) {
        patchSlip({ legs: legs.map((l, i) => ({ ...l, was: err.quotes[i].priceE3 !== l.priceE3 ? l.priceE3 : undefined, priceE3: err.quotes[i].priceE3, line: err.quotes[i].line, selectionName: err.quotes[i].selectionName })) });
        setConfirmMoved(true);
      }
      if (err.code === 'SELECTION_CLOSED' && err.closed) {
        patchSlip({ legs: legs.map((l, i) => (err.closed.includes(i) ? { ...l, open: false, paused: false } : l)) });
      }
      // Prices were paused when the bet arrived: nothing was placed. The slip says so for itself, for as
      // long as the pause lasts, so the refusal is not left on screen after it.
      const pausedNow = err.code === 'SELECTION_PAUSED' && err.paused;
      if (pausedNow) patchSlip({ legs: legs.map((l, i) => (err.paused.includes(i) ? { ...l, open: false, paused: true } : l)) });
      // A reminder was waiting: nothing was placed, and the reminder is on screen over the slip. The
      // slip is as it was, ready to be placed once the reminder is answered.
      else if (!heldByReminder(err)) setError(err.message);
    } finally { setBusy(false); }
  }

  if (placed) {
    return html`<div class="slip">
      ${heading ? html`<h2>Bet placed</h2>` : html`<p><b>Bet placed</b></p>`}
      ${placed.map((b) => html`<div class="leg" key=${b.id}>
        <b>${b.legs.length > 1 ? `Accumulator of ${b.legs.length}` : b.legs[0].selectionName}</b><span class="pr">${fmtOdds(b.priceE3)}</span>
        <span>${b.legs.length > 1 ? b.legs.map((l) => l.selectionName).join(', ') : `${b.legs[0].marketName}, ${b.legs[0].eventName}`}</span><span></span>
        <span>Stake ${fmt(b.stake)}, returns ${fmt(b.potential)} if it wins</span><span></span>
      </div>`)}
      <div class="choices">
        <button type="button" class="btn slim" onClick=${() => { setPlaced(null); onDone?.(); go('bets'); }}>See my bets</button>
        <button type="button" class="btn quiet slim" onClick=${() => { setPlaced(null); onDone?.(); }}>Keep browsing</button>
      </div>
    </div>`;
  }

  if (!legs.length) return html`<div class="slip">${heading ? html`<h2>Bet slip</h2>` : null}<p class="empty">Tap a price to add it here. Add two or more from different events to build an accumulator.</p></div>`;

  return html`<div class="slip">
    <div class="bar" style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
      ${heading ? html`<h2>Bet slip</h2>` : html`<span class="muted small">${legs.length} ${legs.length === 1 ? 'selection' : 'selections'}</span>`}
      <button type="button" class="linkish small" onClick=${() => { setConfirmMoved(false); patchSlip({ legs: [] }); }}>Clear</button>
    </div>
    ${legs.map((l, i) => html`<div class="leg" key=${`${l.eventId}${l.market}${l.selection}`}>
      <b>${l.selectionName}</b>
      <span class="pr">${l.paused ? 'Paused' : l.open === false ? 'Closed' : html`${confirmMoved && l.was ? html`<span class="was">${fmtOdds(l.was)}</span>` : null}${fmtOdds(l.priceE3)}`}</span>
      <span>${l.marketName}, ${l.eventName}</span>
      <button type="button" class="linkish small" aria-label=${`Remove ${l.selectionName}`} onClick=${() => patchSlip({ legs: legs.filter((_, j) => j !== i) })}>Remove</button>
    </div>`)}
    ${canAcca ? html`<${Seg} label="Bet type" value=${useKind} onChange=${(v) => patchSlip({ kind: v })} options=${[['single', `${legs.length} singles`], ['acca', 'Accumulator']]} />` : null}
    <${AmountField} id="slip-stake" label=${useKind === 'single' && legs.length > 1 ? 'Stake on each' : 'Stake'} value=${stake} onInput=${(v) => patchSlip({ stake: v })}
      hint=${`From ${fmt(SLIP_RULES.minStake)} to ${fmt(SLIP_RULES.maxStake)}`} error=${Number.isNaN(stakeMinor) ? 'Enter an amount such as 5.00.' : null} />
    <dl class="kv">
      ${useKind === 'acca' ? html`<dt>Combined price</dt><dd>${held ? '–' : fmtOdds(price)}</dd>` : null}
      <dt>Total stake</dt><dd>${fmt(total)}</dd>
      <dt>Returns if ${useKind === 'acca' || legs.length === 1 ? 'it wins' : 'all win'}</dt><dd>${held ? '–' : fmt(returns)}</dd>
    </dl>
    ${closed ? html`<p class="small warn" role="alert">A selection has closed. Remove it to place the rest.</p>` : null}
    ${waiting && !closed ? html`<p class="small waiting" id=${waitingId}>${waiting}</p>` : null}
    ${moved && !closed ? html`<p class="small" role="status">A price moved as you placed the bet. The new price is shown beside the old one.</p>` : null}
    ${error ? html`<p class="small warn" role="alert">${error}</p>` : null}
    <button type="button" class="btn wide" disabled=${busy || closed || Number.isNaN(stakeMinor)} aria-describedby=${waiting && !closed ? waitingId : undefined} ...${off(!!waiting, place)}>${moved ? 'Accept new prices and place bet' : 'Place bet'}</button>
  </div>`;
}

export function LiveNow({ limit = 3 }) {
  const s = useStore();
  useEffect(() => { if (!s.board) loadBoard(); }, []);
  const live = (s.board?.events || []).filter((e) => e.status === 'live').slice(0, limit);
  if (!live.length) return html`<p class="empty">Nothing is in play this minute. The next events start shortly.</p>`;
  return html`<ul class="ruled">${live.map((ev) => html`<${Match} key=${ev.id} ev=${ev} />`)}</ul>`;
}

export function Sports() {
  const s = useStore();
  const [sport, setSport] = useRemembered('sports:tab', 'football');
  const [liveOnly, setLiveOnly] = useState(false);
  const [openId, setOpenId] = useState(null);
  useEffect(() => { loadBoard(); }, []);
  const board = s.board;
  const events = (board?.events || []).filter((e) => e.sport === sport && (!liveOnly || e.status === 'live'));

  return html`<div class="head">
      <h1>Sports</h1>
      <p>Prices move as play goes on. Add any price to your slip.</p>
    </div>
    <p class="note"><b>Simulated fixtures.</b> These teams, players and matches are invented and played out by a model, so the sportsbook can be tried end to end. A licensed data feed replaces them before launch.</p>
    <div class="sportsgrid">
      <section class="section">
        <div class="sportsbar">
          <${Seg} label="Sport" value=${sport} onChange=${(v) => { setSport(v); setOpenId(null); }} options=${(board?.sports || []).map((x) => [x.id, x.name])} />
          <label class="check"><input type="checkbox" id="live-only" checked=${liveOnly} onChange=${(e) => setLiveOnly(e.target.checked)} /> In play only</label>
        </div>
        ${!board ? html`<p class="empty">Loading the board.</p>`
          : events.length ? html`<ul class="ruled">${events.map((ev) => html`<${Match} key=${ev.id} ev=${ev} expanded=${openId === ev.id} onToggle=${() => setOpenId(openId === ev.id ? null : ev.id)} />`)}</ul>`
          : html`<p class="empty">No ${liveOnly ? 'events in play' : 'events'} for this sport right now.</p>`}
      </section>
      <aside class="slipcol inline" aria-label="Bet slip"><${Slip} /></aside>
    </div>`;
}
