// The frame around every page: top bar, session strip, navigation, footer, and the dialogs that sit above them.

import { html, useState, useEffect } from '../vendor/htm-preact.js';
import { fmt, fmtDuration } from '../shared/money.js';
import { GAMES } from '../shared/games.js';
import { state, now, call, applyMe, toast, go, useStore, useTick } from './state.js';
import { Wordmark, Icon, Dialog, Toasts } from './ui.js';
import { Home } from './views/home.js';
import { Sports, Slip } from './views/sports.js';
import { Join, SignIn, Account, Cashier, Limits, RealityCheck } from './views/account.js';
import { Fairness } from './views/fairness.js';
import { Bets, Rules, Operator } from './views/pages.js';
import { Dice, Limbo, Keno, Wheel } from './games/instant.js';
import { Plinko, Roulette } from './games/tables.js';
import { Mines, HiLo, Blackjack } from './games/rounds.js';
import { Crash } from './games/crash.js';

const GAME_PAGES = { dice: Dice, limbo: Limbo, keno: Keno, wheel: Wheel, plinko: Plinko, roulette: Roulette, mines: Mines, hilo: HiLo, blackjack: Blackjack, crash: Crash };
const PAGES = { home: Home, sports: Sports, bets: Bets, cashier: Cashier, limits: Limits, fairness: Fairness, account: Account, rules: Rules, operator: Operator, join: Join, signin: SignIn, ...GAME_PAGES };

function Strip() {
  const s = useStore();
  useTick(1000, !!s.session);
  const { session, config } = s;
  return html`<div class="strip" role="group" aria-label="Session">
    ${session ? html`<span>This session <b>${fmtDuration(now() - session.startedAt)}</b></span><span>Net <b class=${session.net > 0 ? 'gain' : ''}>${fmt(session.net, { sign: true })}</b></span>`
      : html`<span>Demo build. Credits have no cash value.</span>`}
    <span class="tag">${config.mode === 'preview' ? 'Preview, demo credits' : 'Demo credits'}</span>
  </div>`;
}

function Footer() {
  const s = useStore();
  const { config } = s;
  const { helpline } = config.profile.support;
  const reset = async () => {
    try { applyMe(await call('preview.reset')); toast('The preview has been reset.'); go('home'); } catch (err) { toast(err.message, 'bad'); }
  };
  return html`<footer class="foot">
    <p><strong>Demo build.</strong> ${config.brand.name} deals only in demo credits here. They have no cash value and nothing can be won or lost in money. This build is not licensed and offers no real-money gambling.</p>
    ${config.licence ? html`<p>Licensed by ${config.licence.regulator}, account ${config.licence.account}.</p>` : null}
    <p><strong>${config.profile.minAge}+ only.</strong> ${helpline.name}: <span class="num">${helpline.phone}</span>. ${helpline.hours}.</p>
    <p><a href="#rules">House rules</a>${'  '}<a href="#fairness">Fairness</a>${'  '}<a href="#limits">Limits and breaks</a></p>
    ${config.mode === 'preview' ? html`<p>This preview runs entirely in your browser. Nothing you do here leaves your device. <button type="button" class="linkish" onClick=${reset}>Reset the preview</button></p>` : null}
  </footer>`;
}

export function App() {
  const s = useStore();
  const [slipOpen, setSlipOpen] = useState(false);
  // The slip closes when the page changes, so it never sits over a page the player has just been sent to.
  useEffect(() => { setSlipOpen(false); }, [s.route]);
  const { user, config } = s;
  const hidden = config.mode === 'preview' && (s.route === 'join' || s.route === 'signin'); // the preview has one built-in player
  const route = PAGES[s.route] && !hidden ? s.route : 'home';
  const View = PAGES[route];
  const inCasino = route === 'home' || route in GAME_PAGES;
  const legs = s.slip.legs.length;
  const cur = (on) => (on ? 'page' : undefined);

  const link = (href, icon, text, on) => html`<a href=${`#${href}`} aria-current=${cur(on)}><${Icon} name=${icon} />${text}</a>`;
  const slipButton = html`<button type="button" onClick=${() => setSlipOpen(true)} aria-label=${`Bet slip, ${legs} ${legs === 1 ? 'selection' : 'selections'}`}>
    <${Icon} name="slip" />Slip${legs ? html`<span class="count">${legs}</span>` : null}
  </button>`;

  return html`<div class="frame">
    <header class="topbar">
      <${Wordmark} name=${config.brand.name} />
      <span class="spacer"></span>
      ${user
        ? html`<a class="purse" href="#cashier" aria-label=${`Balance ${fmt(user.balance)} ${config.currency.name}. Open the cashier`}><b>${fmt(user.balance)}</b><span>${config.currency.unit}</span></a>`
        : html`<a class="btn quiet slim" href="#signin">Sign in</a><a class="btn slim" href="#join">Join</a>`}
    </header>
    <${Strip} />
    <div class="body">
      <nav class="rail" aria-label="Sections">
        ${link('home', 'casino', 'Casino', inCasino)}
        ${link('sports', 'sports', 'Sports', route === 'sports')}
        ${slipButton}
        ${link('bets', 'bets', 'My bets', route === 'bets')}
        <span class="group">Your account</span>
        ${link('cashier', 'cashier', 'Cashier', route === 'cashier')}
        ${link('limits', 'limits', 'Limits and breaks', route === 'limits')}
        ${link('fairness', 'fair', 'Fairness', route === 'fairness')}
        ${link('rules', 'rules', 'House rules', route === 'rules')}
        ${link('account', 'account', 'Account', route === 'account')}
        ${user?.role === 'admin' ? link('operator', 'desk', 'Operator desk', route === 'operator') : null}
      </nav>
      <div style="min-width:0">
        <main class="content" id="main"><${View} key=${route} /></main>
        <${Footer} />
      </div>
    </div>
    <nav class="tabs" aria-label="Sections">
      ${link('home', 'casino', 'Casino', inCasino)}
      ${link('sports', 'sports', 'Sports', route === 'sports')}
      ${slipButton}
      ${link('bets', 'bets', 'My bets', route === 'bets')}
      ${link('account', 'more', 'More', ['account', 'cashier', 'limits', 'fairness', 'rules', 'operator'].includes(route))}
    </nav>
    ${slipOpen ? html`<${Dialog} title="Your bet slip" onClose=${() => setSlipOpen(false)}>
      <${Slip} heading=${false} onDone=${() => setSlipOpen(false)} />
      <button type="button" class="btn quiet" onClick=${() => setSlipOpen(false)}>Close</button>
    <//>` : null}
    <${RealityCheck} />
    <${Toasts} />
    <p class="sr" id="said" role="status">${s.said}</p>
  </div>`;
}

export const isGameRoute = (route) => route in GAMES || route === 'crash';
