// Start-up: pick the engine (server or in-page preview), load the player, wire live events, draw.

import { html, render, useState } from '../vendor/htm-preact.js';
import config from '../config.js';
import { fmt } from '../shared/money.js';
import { state, set, applyMe, setBalance, bumpSession, toast } from './state.js';
import { createHttpApi } from './api.js';
import { App } from './shell.js';
import { Entry, hasConfirmedAge } from './views/entry.js';
import { mergeBoard } from './views/sports.js';
import { settleCrashBet } from './games/crash.js';

function onEvent(msg) {
  switch (msg.type) {
    case 'hello':
      if (state.api.mode === 'server' && msg.now) set({ skew: msg.now - Date.now() });
      break;
    case 'crash': {
      const prev = state.crash;
      const same = prev?.round?.id === msg.round?.id;
      set({ crash: { round: msg.round, history: msg.history, myBet: same ? prev.myBet : null } });
      break;
    }
    case 'crash-settled':
      settleCrashBet(msg.bet, msg.balance);
      break;
    case 'sports':
      mergeBoard(msg.events, msg.removed);
      break;
    case 'bet-settled':
      if (msg.balance != null) setBalance(msg.balance);
      bumpSession(0, msg.bet.payout || 0);
      set({ betsStamp: Date.now() });
      toast(msg.bet.status === 'won' ? `Your bet won. ${fmt(msg.bet.payout)} returned.` : msg.bet.status === 'void' ? 'A bet was void. Your stake is back in your balance.' : 'A bet settled with no return.');
      break;
    default:
  }
}

// The preview has no accounts, so no age check at sign-up: it asks at the door instead (see views/entry.js).
function Root() {
  const [inside, setInside] = useState(() => config.mode !== 'preview' || hasConfirmedAge());
  return inside ? html`<${App} />` : html`<${Entry} onEnter=${() => setInside(true)} />`;
}

async function start(saved) {
  const root = document.getElementById('app');
  try {
    const api = config.mode === 'preview' ? (await import('../local/engine.js')).createLocalApi(saved) : createHttpApi();
    set({ api });
    applyMe(await api.call('auth.me'));
    state.stream = api.subscribe(onEvent);
    const route = () => { set({ route: location.hash.slice(1) || 'home', said: '' }); window.scrollTo(0, 0); };
    addEventListener('hashchange', route);
    route();
    root.textContent = '';
    render(html`<${Root} />`, root);
    // Keep the preview's state across a new version of the page being published.
    if (api.snapshot) window.claude?.hot?.snapshot?.(() => api.snapshot());
  } catch (err) {
    console.error(err);
    root.textContent = '';
    const p = document.createElement('p');
    p.className = 'boot';
    p.textContent = `Counterfoil could not start: ${err.message}. Reload the page to try again.`;
    root.append(p);
  }
}

const hot = window.claude?.hot;
if (hot?.ready) hot.ready((data) => start(data)); else start(hot?.data ?? null);
