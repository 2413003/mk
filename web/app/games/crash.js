// Crash: the shared round. Round state arrives over the live stream; this page draws it and places bets.

import { html, useState, useEffect, useRef } from '../../vendor/htm-preact.js';
import { CRASH, crashMultiplierE2, checkStake } from '../../shared/games.js';
import { fmt, parseAmount } from '../../shared/money.js';
import { state, set, call, now, say, setBalance, bumpSession, readyToPlay, heldByReminder, useStore, useRemembered, useTick } from '../state.js';
import { AmountField, Field, PaceButton, Verdict } from '../ui.js';
import { GamePage, cssVar } from './shell.js';
import { Facts } from './instant.js';
import { resultLine } from '../say.js';

// A crash bet can be settled by the player's own request or by the server (automatic exit, or the
// round stopping). Both paths land here, and only the first one counts.
export function settleCrashBet(bet, balance) {
  const crash = state.crash;
  if (!crash?.myBet || crash.myBet.id !== bet.id || crash.myBet.status !== 'open') return;
  set({ crash: { ...crash, myBet: bet, settledAt: Date.now() } });
  if (balance != null) setBalance(balance);
  bumpSession(0, bet.payout || 0);
  say(resultLine({ ...bet, game: 'crash', payout: bet.payout || 0 }, state.session));
}

export function Crash() {
  const s = useStore();
  const cfg = s.config.games.crash;
  const [stakeText, setStakeText] = useRemembered('stake:crash', '1.00');
  const [autoText, setAutoText] = useRemembered('crash:auto', '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [history, setHistory] = useState([]);
  const canvas = useRef(null);
  const figure = useRef(null);
  const take = useRef(null);

  const crash = s.crash;
  const round = crash?.round;
  const mine = crash?.myBet;
  const stake = parseAmount(stakeText);
  const auto = autoText.trim() === '' ? null : Math.round(Number(autoText) * 100);
  const autoBad = auto !== null && !(auto >= CRASH.minAutoE2 && auto <= CRASH.capE2);
  useTick(200, round?.phase === 'betting');

  const loadHistory = () => { if (state.user) call('crash.history').then((rows) => setHistory(rows.map((r) => ({ ...r, game: 'crash' })))).catch(() => {}); };
  useEffect(() => {
    call('crash.state').then((st) => set({ crash: { round: st.round, history: st.history, myBet: st.myBet } })).catch(() => {});
    loadHistory();
  }, [s.user?.id]);
  useEffect(() => { if (mine && mine.status !== 'open') loadHistory(); }, [mine?.status, mine?.id]);

  // Draw the curve and keep the big number and the "Take" button current, every frame.
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const r = state.crash?.round;
      const cv = canvas.current;
      if (!cv) return;
      const w = cv.clientWidth, h = cv.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      let e2 = 100, elapsed = 0;
      if (r?.phase === 'running') { elapsed = Math.max(0, now() - r.startedAt); e2 = crashMultiplierE2(elapsed); }
      if (r?.phase === 'ended') { e2 = r.crashE2; elapsed = Math.log(e2 / 100) / CRASH.growthPerMs; }
      if (r && r.phase !== 'betting') {
        const span = Math.max(6000, elapsed * 1.15);
        const top = Math.max(1.6, (e2 / 100) * 1.12);
        const x = (t) => 8 + (t / span) * (w - 16);
        const y = (m) => h - 10 - ((m - 1) / (top - 1)) * (h - 28);
        ctx.strokeStyle = cssVar(r.phase === 'ended' ? '--ink-2' : '--ink');
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (let t = 0; t <= elapsed; t += Math.max(30, elapsed / 120)) {
          const m = Math.exp(CRASH.growthPerMs * t);
          if (t === 0) ctx.moveTo(x(t), y(m)); else ctx.lineTo(x(t), y(m));
        }
        ctx.lineTo(x(elapsed), y(e2 / 100));
        ctx.stroke();
        ctx.fillStyle = cssVar(r.phase === 'ended' ? '--stamp' : '--ink');
        ctx.beginPath(); ctx.arc(x(elapsed), y(e2 / 100), 5, 0, Math.PI * 2); ctx.fill();
      }
      if (figure.current && r?.phase === 'running') figure.current.textContent = `${(e2 / 100).toFixed(2)}×`;
      const bet = state.crash?.myBet;
      if (take.current && bet?.status === 'open' && r?.phase === 'running') {
        const exit = bet.autoE2 && bet.autoE2 <= e2 ? bet.autoE2 : e2;
        take.current.textContent = `Take ${fmt(Math.floor((bet.stake * exit) / 100))}`;
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  async function place() {
    if (busy || !readyToPlay()) return;
    setError(null);
    try { checkStake(stake, cfg); } catch (err) { setError(err.message); return; }
    setBusy(true);
    try {
      const out = await call('crash.bet', { stake, autoE2: auto });
      set({ crash: { ...state.crash, myBet: out.bet }, nextAt: now() + s.config.profile.casino.minCycleMs });
      setBalance(out.balance);
      bumpSession(stake, 0);
      say(`You are in round ${out.bet.roundId} for ${fmt(stake)}.`);
    } catch (err) {
      if (err.code === 'TOO_SOON' && err.waitMs) set({ nextAt: now() + err.waitMs });
      if (!heldByReminder(err)) setError(err.message); // a waiting reminder is on screen and says it for itself
    } finally { setBusy(false); }
  }

  async function leave() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const out = await call('crash.cashout');
      settleCrashBet(out.bet, out.balance);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }

  const inThis = mine && round && mine.roundId === round.id;
  let headline = 'Joining the round';
  let sub = '';
  let figureClass = '';
  if (round?.phase === 'betting') {
    headline = `${Math.max(0, (round.bettingEndsAt - now()) / 1000).toFixed(1)}s`;
    sub = `Round ${round.id} starts when the count reaches zero`;
  } else if (round?.phase === 'running') {
    headline = '1.00×';
    sub = inThis && mine.status === 'open' ? `You are in for ${fmt(mine.stake)}` : inThis && mine.status === 'won' ? `You left at ${(mine.cashedE2 / 100).toFixed(2)}×` : `Round ${round.id} in flight`;
  } else if (round?.phase === 'ended') {
    headline = `${(round.crashE2 / 100).toFixed(2)}×`;
    sub = `Round ${round.id} stopped here`;
    figureClass = 'lost';
  }
  const settled = inThis && mine.status !== 'open' ? { stake: mine.stake, payout: mine.payout } : null;

  const stage = html`<div class="stage crash" style="padding:0">
    <canvas ref=${canvas} role="img" aria-label="Multiplier over time"></canvas>
    <div class="readout">
      <span class=${`bigfig ${figureClass}`} ref=${figure} aria-live="off">${headline}</span>
      <p>${sub}</p>
      ${settled ? html`<${Verdict} bet=${settled} />` : null}
    </div>
  </div>`;

  // One button from betting to flight, so keyboard focus stays on it while its job changes.
  let act = { text: 'Betting opens with the next round', off: true };
  if (round?.phase === 'running' && inThis && mine.status === 'open') act = { text: html`<span ref=${take}>Take your return</span>`, press: leave, off: busy };
  else if (round?.phase === 'betting' && inThis) act = { text: `You are in for ${fmt(mine.stake)}`, off: true };
  else if (round?.phase === 'betting') act = { text: `Bet on round ${round.id}`, press: place, off: busy || Number.isNaN(stake) || autoBad, paced: true };
  const action = html`<${PaceButton} onClick=${act.press} disabled=${act.off} paced=${!!act.paced}>${act.text}<//>`;

  const locked = busy || (inThis && mine.status === 'open');
  const controls = html`
    <${AmountField} id="stake" label="Stake" value=${stakeText} onInput=${setStakeText} shortcuts=${true} disabled=${locked}
      hint=${`From ${fmt(cfg.minStake)} to ${fmt(cfg.maxStake)}`} error=${Number.isNaN(stake) ? 'Enter an amount such as 1.50.' : null} />
    <${Field} id="crash-auto" label="Leave automatically at" hint="Optional. Applies to this bet only." error=${autoBad ? 'Enter a multiplier from 1.01 to 1,000, or leave this empty.' : null}>
      <div class="withunit"><input id="crash-auto" class="input fig" inputmode="decimal" placeholder="Not set" value=${autoText} disabled=${locked} onInput=${(e) => setAutoText(e.target.value)} /><span class="unit">×</span></div>
    <//>
    <${Facts} rows=${[['In this round', round ? `${round.players} ${round.players === 1 ? 'bet' : 'bets'}` : '–'], ['Rounds stop by', '1,000×']]} />
    ${action}`;

  return html`<${GamePage} id="crash" c=${{ history, error }} rtp=${CRASH.rtp(cfg)} stage=${stage} controls=${controls}>
    <section class="section">
      <h2>Where the last rounds stopped</h2>
      ${crash?.history?.length
        ? html`<div class="pastrounds">${crash.history.map((r) => html`<span key=${r.id} class=${r.crashE2 >= 200 ? 'hi' : ''} title=${`Round ${r.id}`}>${(r.crashE2 / 100).toFixed(2)}×</span>`)}</div>`
        : html`<p class="empty">Finished rounds appear here with the seed that fixed them.</p>`}
      <p class="small muted">Each stopping point was fixed before betting opened. The <a href="#fairness">fairness page</a> shows how to check one.</p>
    </section>
  <//>`;
}
