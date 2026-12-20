// What every casino game page shares: the stake, the calls to the server, pacing, and the page frame.

import { html, useState, useEffect, useRef } from '../../vendor/htm-preact.js';
import { parseAmount, fmt, fmtPct } from '../../shared/money.js';
import { gameMeta, GAMES } from '../../shared/games.js';
import { state, set, call, now, say, setBalance, bumpSession, readyToPlay, heldByReminder, useStore, useRemembered } from '../state.js';
import { Stub, checkBet, AmountField, onePress } from '../ui.js';
import { resultLine, roundLine } from '../say.js';

export function useCasino(gameId) {
  const s = useStore();
  const cfg = s.config.games[gameId];
  const [stakeText, setStakeText] = useRemembered(`stake:${gameId}`, '1.00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [history, setHistory] = useState([]);
  const pending = useRef(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    if (s.user) call('casino.history', { game: gameId, limit: 6 }).then((h) => alive.current && setHistory(h)).catch(() => {});
    return () => { alive.current = false; pending.current?.(); };
  }, [gameId, s.user?.id]);

  const stake = parseAmount(stakeText);
  const stakeError = Number.isNaN(stake) ? 'Enter an amount such as 1.50.' : null;

  function fail(err) {
    if (heldByReminder(err)) return; // the reminder is on screen, and says it for itself
    if (err.code === 'TOO_SOON' && err.waitMs) set({ nextAt: now() + err.waitMs });
    if (err.code === 'ROUND_OPEN' && err.game) set({ openRound: err.game });
    setError(err.message);
  }

  const record = (bet) => { if (alive.current) setHistory((h) => [bet, ...h.filter((x) => x.id !== bet.id)].slice(0, 6)); };

  // Instant games: the server answers at once, but the balance and the counterfoil only update when
  // the game calls reveal(), after its animation has played. Nothing lets the player skip that.
  async function play(params, stakeOverride) {
    if (busy || !readyToPlay()) return null;
    setBusy(true); setError(null); say('');
    try {
      const out = await call('casino.play', { game: gameId, stake: stakeOverride ?? stake, params });
      set({ nextAt: out.nextAt });
      showStage();
      let done = false;
      const reveal = () => {
        if (done) return;
        done = true; pending.current = null;
        setBalance(out.balance);
        bumpSession(out.bet.stake, out.bet.payout);
        record(out.bet);
        if (alive.current) { setBusy(false); say(resultLine(out.bet, state.session)); }
      };
      pending.current = reveal;
      return { ...out, reveal };
    } catch (err) {
      fail(err);
      setBusy(false);
      return null;
    }
  }

  const finished = (round) => {
    bumpSession(0, round.payout);
    record({ id: round.id, game: gameId, stake: round.stake, payout: round.payout, multE4: round.state.multE4, result: round.state, params: {}, createdAt: round.createdAt });
  };

  async function start(params) {
    if (busy || !readyToPlay()) return null;
    setBusy(true); setError(null); say('');
    try {
      const out = await call('casino.start', { game: gameId, stake, params });
      set({ nextAt: out.nextAt, openRound: null });
      showStage();
      setBalance(out.balance);
      bumpSession(out.round.stake, 0);
      if (out.round.status === 'settled') finished(out.round);
      say(roundLine(out.round, null, state.session));
      return out.round;
    } catch (err) {
      fail(err);
      return null;
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function act(round, action) {
    if (busy) return null;
    setBusy(true); setError(null);
    try {
      const out = await call('casino.act', { roundId: round.id, action });
      setBalance(out.balance);
      if (out.round.stake > round.stake) bumpSession(out.round.stake - round.stake, 0);
      if (out.round.status === 'settled') finished(out.round);
      say(roundLine(out.round, action, state.session));
      return out.round;
    } catch (err) {
      fail(err);
      return null;
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  // Pick up a round left open earlier (a closed tab, a dropped connection).
  async function resume() {
    if (!state.user) return null;
    try {
      const { round } = await call('casino.open');
      if (round && round.game !== gameId) set({ openRound: round.game });
      return round && round.game === gameId ? round : null;
    } catch { return null; }
  }

  return { cfg, stake, stakeText, setStakeText, stakeError, busy, error, setError, history, play, start, act, resume, record };
}

export function StakeField({ c, disabled, max }) {
  const hint = `From ${fmt(c.cfg.minStake)} to ${fmt(max ?? c.cfg.maxStake)}`;
  return html`<${AmountField} id="stake" label="Stake" value=${c.stakeText} onInput=${c.setStakeText} shortcuts=${true} disabled=${disabled} hint=${hint} error=${c.stakeError} />`;
}

export function GamePage({ id, c, rtp, stage, controls, children }) {
  const s = useStore();
  const meta = gameMeta(id);
  const cfg = s.config.games[id];
  const other = s.openRound && s.openRound !== id ? gameMeta(s.openRound) : null;
  return html`<div class="game" onKeyDown=${onePress}>
    <div class="titlebar">
      <h1>${meta.name}</h1>
      <span class="pill" title="Theoretical return to player">Returns ${fmtPct(rtp)}</span>
    </div>
    ${cfg.enabled ? null : html`<p class="note alert">${meta.name} is switched off at the moment.</p>`}
    ${other ? html`<p class="note">You have an unfinished ${other.name} round. <a href=${`#${other.id}`}>Finish it</a> before starting another game.</p>` : null}
    <div class="layout">
      <div class="stagecol">${stage}</div>
      <div class="controls">
        ${controls}
        ${c?.error ? html`<p class="err small warn" role="alert">${c.error}</p>` : null}
      </div>
    </div>
    ${children}
    <section class="section">
      <h2>Your last counterfoils</h2>
      ${c?.history.length
        ? html`<div class="stubs two">${c.history.map((bet) => html`<${Stub} key=${bet.id} bet=${bet} onCheck=${id === 'crash' ? null : checkBet} />`)}</div>`
        : html`<p class="empty">Every bet you place here leaves a counterfoil: stake, result, and what you need to check it.</p>`}
    </section>
    <details class="more">
      <summary>How ${meta.name} works</summary>
      <div class="inner">
        <ul>${meta.rules.map((r) => html`<li>${r}</li>`)}</ul>
        <p>Stakes run from ${fmt(cfg.minStake)} to ${fmt(cfg.maxStake)}. The most one bet can return is ${fmt(cfg.maxPayout)}.
          ${GAMES[id]?.naturalOdds ? ' This game pays its natural odds; there is no added house edge.' : ` The house edge is ${(cfg.edgeBp / 100).toFixed(2)}%.`}
          Each game takes at least ${Math.round(s.config.profile.casino.minCycleMs / 1000)} seconds before the next can start, and there is no autoplay.</p>
      </div>
    </details>
  </div>`;
}

// Runs fn every animation frame until it returns false or the component unmounts.
export function useFrames() {
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return (fn) => {
    cancelAnimationFrame(raf.current);
    const start = performance.now();
    const loop = (t) => { if (fn(Math.max(0, t - start)) !== false) raf.current = requestAnimationFrame(loop); };
    raf.current = requestAnimationFrame(loop);
  };
}

// Bring the stage back into view when a game starts, so the result is never off screen.
export function showStage() {
  const el = document.querySelector('.stagecol');
  if (!el) return;
  const top = el.getBoundingClientRect().top;
  if (top < 90 || top > window.innerHeight * 0.45) window.scrollTo({ top: window.scrollY + top - 100, behavior: reducedMotion() ? 'auto' : 'smooth' });
}

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
