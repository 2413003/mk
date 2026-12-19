// The door. The browser-only preview has no accounts, so it has none of the age and identity checks the
// server makes when an account is opened. Before it opens, it says what it is and asks the visitor's age.
// The answer is kept on the device; if storage is unavailable the question is simply asked again.

import { html, useState } from '../../vendor/htm-preact.js';
import { useStore, remember } from '../state.js';
import { Wordmark } from '../ui.js';

const KEY = 'age-ok';

export const hasConfirmedAge = () => remember.get(KEY, false) === true;

export function Entry({ onEnter }) {
  const { config } = useStore();
  const [under, setUnder] = useState(false);
  const age = config.profile.minAge;
  const { helpline } = config.profile.support;
  const enter = () => { remember.set(KEY, true); onEnter(); };

  return html`<div class="door">
    <header class="topbar"><${Wordmark} name=${config.brand.name} /></header>
    <main class="content" id="main">
      ${under
        ? html`<section class="ask" role="status">
            <h1>${config.brand.name} is for adults only.</h1>
            <p>You need to be ${age} or over to come in. You can close this page.</p>
          </section>`
        : html`<section class="ask">
            <h1>Adults only.</h1>
            <p>${config.brand.name} is a demo of a casino and sportsbook. It runs on demo credits, which have no cash value. No money goes in and none comes out.</p>
            <p>Gambling is for people aged ${age} or over. Which are you?</p>
            <div class="answers">
              <button type="button" class="btn" onClick=${enter}>I am ${age} or over</button>
              <button type="button" class="btn quiet" onClick=${() => setUnder(true)}>I am under ${age}</button>
            </div>
          </section>`}
      <p class="xs muted">${helpline.name}: <span class="num">${helpline.phone}</span>. ${helpline.hours}.</p>
    </main>
  </div>`;
}
