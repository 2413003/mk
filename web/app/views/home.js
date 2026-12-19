// The lobby. Signed out: what this place is. Signed in: your session so far, the games, and what is in play.

import { html } from '../../vendor/htm-preact.js';
import { GAMES, GAME_ORDER, CRASH, gameMeta, PLINKO_ROWS, RISKS } from '../../shared/games.js';
import { fmt, fmtPct, fmtDuration } from '../../shared/money.js';
import { now, useStore, useTick } from '../state.js';
import { GameGlyph, Stub } from '../ui.js';
import { LiveNow } from './sports.js';

// The lowest and highest theoretical return a game can have across its settings.
export function returnRange(id, cfg) {
  const picks = (n) => ({ picks: Array.from({ length: n }, (_, i) => i + 1) });
  let values;
  if (id === 'crash') values = [CRASH.rtp(cfg)];
  else if (id === 'plinko') values = PLINKO_ROWS.flatMap((rows) => RISKS.map((risk) => GAMES.plinko.rtp({ rows, risk }, cfg)));
  else if (id === 'keno') values = Array.from({ length: 10 }, (_, i) => GAMES.keno.rtp(picks(i + 1), cfg));
  else if (id === 'wheel') values = RISKS.map((risk) => GAMES.wheel.rtp({ risk }, cfg));
  else if (id === 'dice') values = [GAMES.dice.rtp({ target: 50.5, direction: 'over' }, cfg)];
  else if (id === 'limbo') values = [GAMES.limbo.rtp({ target: 2 }, cfg)];
  else values = [GAMES[id].rtp({}, cfg)];
  return [Math.min(...values), Math.max(...values)];
}
export function returnText(id, cfg) {
  const [lo, hi] = returnRange(id, cfg);
  return hi - lo < 0.00005 ? fmtPct(hi) : `${(lo * 100).toFixed(2)} to ${fmtPct(hi)}`;
}

const SAMPLE = {
  id: 'sample-48C21F', game: 'dice', stake: 200, payout: 396, multE4: 19800, createdAt: Date.UTC(2026, 0, 1, 20, 14),
  params: { target: 50, direction: 'over' }, result: { roll: 73.21, win: true },
};

function GameList() {
  const s = useStore();
  return html`<ul class="gamelist ruled">
    ${GAME_ORDER.map((id) => {
      const meta = gameMeta(id);
      const cfg = s.config.games[id];
      return html`<li key=${id}><a href=${`#${id}`}>
        <${GameGlyph} id=${id} />
        <span><span class="name">${meta.name}</span><br /><span class="what">${meta.blurb}</span></span>
        <span class="ret">Returns<b>${returnText(id, cfg)}</b></span>
      </a></li>`;
    })}
  </ul>`;
}

function SessionBook() {
  const s = useStore();
  useTick(1000, !!s.session);
  const ses = s.session;
  if (!ses) return null;
  return html`<section class="book" aria-label="This session">
    <h2>Your book this session</h2>
    <div class="figs">
      <div><span>Time</span><b>${fmtDuration(now() - ses.startedAt)}</b></div>
      <div><span>Staked</span><b>${fmt(ses.staked)}</b></div>
      <div><span>Returned</span><b>${fmt(ses.returned)}</b></div>
      <div><span>Net</span><b class=${ses.net > 0 ? 'gain' : ''}>${fmt(ses.net, { sign: true })}</b></div>
    </div>
  </section>`;
}

export function Home() {
  const s = useStore();
  const { user, config } = s;
  const edgeGames = GAME_ORDER.map((id) => returnRange(id, config.games[id]));
  const lowest = Math.min(...edgeGames.map((r) => r[0]));
  const highest = Math.max(...edgeGames.map((r) => r[1]));
  const pace = Math.round(config.profile.casino.minCycleMs / 1000);

  return html`
    ${user ? null : html`<section class="opener">
      <div class="col">
        <h1>Every bet leaves a counterfoil.</h1>
        <p class="lede">${config.brand.name} is a casino and sportsbook that shows its working. Each bet gives you a receipt: what you staked, what came back, and the numbers you need to check the result yourself.</p>
        <div class="cta"><a class="btn" href="#join">Open an account</a><a class="btn quiet" href="#signin">Sign in</a></div>
      </div>
      <div class="col">
        <div><${Stub} bet=${SAMPLE} /><p class="xs muted" style="margin-top:6px">A sample counterfoil</p></div>
        <ul class="promises ruled">
          <li><b>${(lowest * 100).toFixed(1)}–${(highest * 100).toFixed(0)}%</b><span>of stakes comes back over time, depending on the game. The exact figure is printed on each one.</span></li>
          <li><b>${pace} seconds</b><span>is the least any casino game takes. There is no autoplay and no fast mode.</span></li>
          <li><b>Demo only</b><span>This build runs on demo credits. They have no cash value.</span></li>
        </ul>
      </div>
    </section>`}

    ${user ? html`<${SessionBook} />` : null}
    ${user && config.profile.verifyBeforePlay && user.kycStatus !== 'verified' ? html`<p class="note alert"><b>Confirm who you are to start playing.</b> We check age and identity before any deposit or bet. <a href="#account">Confirm now</a></p>` : null}
    ${user?.block ? html`<p class="note alert"><b>${user.block.message}</b> <a href="#limits">See your settings</a></p>` : null}

    <section class="section">
      <div class="bar"><h2>Casino</h2><a class="small" href="#rules">House rules and returns</a></div>
      <${GameList} />
    </section>

    <section class="section">
      <div class="bar"><h2>In play now</h2><a class="small" href="#sports">All sports</a></div>
      <${LiveNow} />
    </section>`;
}
