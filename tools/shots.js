// Drives the site in a real browser and saves screenshots. Used while building to look at the pages
// and to catch console errors.
//   node tools/shots.js <baseUrl> <outDir> [scenario]

import puppeteer from 'puppeteer-core';
import { mkdir } from 'node:fs/promises';

const [base = 'http://localhost:3200', outDir = 'scratch/shots', scenario = 'tour'] = process.argv.slice(2);
await mkdir(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--disable-component-update', '--disable-background-networking', '--disable-sync', '--no-first-run', '--disable-features=PasswordLeakDetection'] });
const problems = [];

// door: true is a first visit: its own empty storage, so the age question is unanswered. Every other page
// arrives having answered it.
async function openPage({ width, height, dark = false, mobile = true, door = false }) {
  const page = await (door ? await browser.createBrowserContext() : browser).newPage();
  if (!door) await page.evaluateOnNewDocument(() => { try { localStorage.setItem('cf:age-ok', 'true'); } catch { /* no storage */ } });
  await page.setViewport({ width, height, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }]);
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`[console ${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}\n${(e.stack || '').split('\n').slice(0, 4).join('\n')}`));
  page.on('requestfailed', (r) => problems.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/')) problems.push(`[http ${r.status()}] ${r.url()}`); });
  return page;
}
const shot = (page, name, full = false) => page.screenshot({ path: `${outDir}/${name}.png`, fullPage: full });
const goto = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await sleep(450); };
const clickText = async (page, text, selector = 'button, a', exact = true) => {
  const ok = await page.evaluate((t, sel, ex) => {
    const el = [...document.querySelectorAll(sel)].find((e) => (ex ? e.textContent.trim() === t : e.textContent.trim().startsWith(t)) && !e.disabled && e.getAttribute('aria-disabled') !== 'true');
    if (!el) return false;
    el.click();
    return true;
  }, text, selector, exact);
  if (!ok) problems.push(`[missing] no enabled "${text}" on ${await page.evaluate(() => location.hash)}`);
  return ok;
};

// Sportsbook helpers. Play goes on while the run-through works, and a goal pauses the prices on its match
// for a few seconds, so a price picked from a match in play cannot always be placed a moment later.
// The run-through must not depend on that luck. It picks from matches that have not started, latest start
// first, one price from each: nothing happens in those until they kick off. (A match in play is used only
// if too few are waiting to start.) Returns how many prices went on the slip.
const pickQuiet = async (page, count) => {
  const picked = await page.evaluate((n) => {
    const open = (match) => match.querySelector('.price:not([disabled]):not([aria-disabled="true"]):not([aria-pressed="true"])');
    const matches = [...document.querySelectorAll('.match')].filter(open);
    const waiting = matches.filter((m) => /^Starts /.test(m.querySelector('.pill')?.textContent.trim() || '')).reverse();
    const chosen = [...waiting, ...matches.filter((m) => !waiting.includes(m))].slice(0, n);
    for (const match of chosen) open(match).click();
    return chosen.length;
  }, count);
  if (picked < count) problems.push(`[missing] wanted ${count} open prices on ${await page.evaluate(() => location.hash)}, found ${picked}`);
  return picked;
};
// Press "Place bet" in the slip dialog and wait for "Bet placed". The button waits while prices are paused
// and comes back by itself, so give it the length of a pause; a selection that has closed is taken off, as
// the slip asks; and a price that moved is accepted on a second press.
async function placeBet(page) {
  for (let i = 0; i < 60; i++) {
    const saw = await page.evaluate(() => {
      const slip = document.querySelector('.dialog .slip');
      if (!slip) return 'no slip';
      if ([...slip.querySelectorAll('h2, b')].some((e) => e.textContent.trim() === 'Bet placed')) return 'placed';
      const shut = [...slip.querySelectorAll('.leg')].find((leg) => leg.querySelector('.pr')?.textContent.trim() === 'Closed');
      if (shut) { shut.querySelector('button').click(); return 'removed a closed selection'; }
      const go = [...slip.querySelectorAll('button')].find((b) => /^(Place bet|Accept new prices and place bet)$/.test(b.textContent.trim()));
      if (go && !go.disabled && go.getAttribute('aria-disabled') !== 'true') { go.click(); return 'pressed'; }
      return 'waiting';
    });
    if (saw === 'placed') return true;
    if (saw === 'no slip') break;
    await sleep(250);
  }
  problems.push(`[missing] the bet on the slip could not be placed on ${await page.evaluate(() => location.hash)}`);
  return false;
}
// Pause the prices on the event of the slip's first selection, or bring them back (at a new price when one
// is given), the way a goal does: on the engine's own board, and told to the page at once instead of at
// the next tick. Returns the event's name.
const pausePrices = (page, on, priceE3 = null) => page.evaluate(async (paused, price) => {
  const { state } = await import(new URL('app/state.js', document.baseURI).href);
  const { mergeBoard } = await import(new URL('app/views/sports.js', document.baseURI).href);
  const leg = state.slip.legs[0];
  const ev = state.api._board().events.find((e) => e.id === leg.eventId);
  ev.suspended = paused ? 200 : 0;
  if (price) ev.markets.find((m) => m.key === leg.market).selections.find((s) => s.key === leg.selection).priceE3 = price;
  const { model, ...seen } = JSON.parse(JSON.stringify(ev));
  mergeBoard([seen], []);
  return `${ev.home} v ${ev.away}`;
}, on, priceE3);

// Keyboard helpers. The name a screen reader would give the control that has focus; a key press, with
// Control or Shift held when written 'Control+End'; and a walk through a grid of buttons, which checks
// after each key that focus is where the layout on screen says it should be.
const focusName = (page) => page.evaluate(() => { const e = document.activeElement; return e && e !== document.body ? (e.getAttribute('aria-label') || e.textContent.trim()) : 'nothing'; });
const press = async (page, key) => {
  const [held, name] = key.includes('+') ? key.split('+') : [null, key];
  if (held) await page.keyboard.down(held);
  await page.keyboard.press(name);
  if (held) await page.keyboard.up(held);
};
async function walkGrid(page, where, steps) {
  for (const [key, want] of steps) {
    await press(page, key);
    const got = await focusName(page);
    if (!want.test(got)) problems.push(`[keyboard] ${where}: after ${key}, focus should be on ${want}, was on "${got}"`);
    // The cell that has focus is the grid's one tab stop, so Tab away and back returns to it.
    else if (!(await page.evaluate(() => document.activeElement.getAttribute('tabindex') === '0'))) problems.push(`[keyboard] ${where}: after ${key}, "${got}" has focus but is not the grid's tab stop`);
  }
}
const tabStops = (page, grid) => page.evaluate((sel) => document.querySelectorAll(`${sel} button[tabindex="0"]`).length, grid);
const focusInside = (page, grid) => page.evaluate((sel) => !!document.activeElement?.closest(sel), grid);
// Is the control that has focus fully in view, clear of the top bar and of the tabs along the bottom of a phone?
const focusClearOfBars = (page) => page.evaluate(() => {
  const box = document.activeElement.getBoundingClientRect();
  const tabs = document.querySelector('.tabs');
  const floor = tabs && getComputedStyle(tabs).display !== 'none' ? tabs.getBoundingClientRect().top : innerHeight;
  return box.top >= document.querySelector('.topbar').getBoundingClientRect().bottom && box.bottom <= floor;
});

// Dialogs. A dialog takes the keyboard when it opens, keeps it while it is open, and gives it back to the
// control it came from when it closes. The newest dialog is the last one in the page.
const flag = (ok, what) => { if (!ok) problems.push(`[dialog] ${what}`); };
const dialogUp = (page, title) => page.evaluate((t) => [...document.querySelectorAll('.dialog h2')].some((h) => h.textContent.trim().startsWith(t)), title);
const focusInDialog = (page) => page.evaluate(() => { const top = [...document.querySelectorAll('.dialog')].pop(); return !!top && top.contains(document.activeElement); });
const focusOnTitle = (page, title) => page.evaluate((t) => document.activeElement.matches('.dialog h2') && document.activeElement.textContent.trim() === t, title);
// The controls behind the newest dialog that could still be reached: there should be none.
const reachableBehind = (page) => page.evaluate(() => {
  const top = [...document.querySelectorAll('.dialog')].pop();
  return [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')].filter((e) => !top.contains(e) && !e.closest('[inert]')).map((e) => e.getAttribute('aria-label') || e.textContent.trim() || e.id).slice(0, 4).join(', ');
});
const liveRegionsOn = (page) => page.evaluate(() => !document.querySelector('#said').closest('[inert]') && !document.querySelector('.toasts').closest('[inert]'));
const leftSwitchedOff = (page) => page.evaluate(() => document.querySelectorAll('[inert]').length);
// Make the reminder due now. It normally arrives after the interval the player chose. The preview engine
// is told first, because it holds play from the moment a reminder is due, and then the page. With
// tellPage: false the page is left to find out from the engine's refusal, as it does when a press reaches
// the engine before the page's own timer has gone off. (Against a server only the page can be told.)
const remindNow = (page, { tellPage = true } = {}) => page.evaluate(async (tell) => {
  const { state, set } = await import(new URL('app/state.js', document.baseURI).href);
  const session = state.api._session?.();
  if (session) session.realityAt = 0;
  if (tell) set({ session: { ...state.session, realityDueAt: 0 } });
}, tellPage);
// Tab until focus comes back to where it began, noting every stop that was not inside the newest dialog.
async function tabRound(page, where, key = 'Tab') {
  const began = await focusName(page);
  for (let i = 1; i <= 24; i++) {
    await press(page, key);
    if (!(await focusInDialog(page))) flag(false, `${where}: ${key} number ${i} left the dialog for "${await focusName(page)}"`);
    if (await focusName(page) === began) return i;
  }
  flag(false, `${where}: ${key} never came back round to "${began}"`);
  return 0;
}

if (scenario === 'tour') {
  // The door: a first visit is asked its age before anything else shows, and the answer is remembered.
  const inside = (p) => p.evaluate(() => !!document.querySelector('.frame'));
  const first = await openPage({ width: 390, height: 844, door: true });
  await first.goto(base, { waitUntil: 'networkidle0' });
  await sleep(500);
  await shot(first, 'm-door');
  if (await inside(first)) problems.push('[door] the site showed before the age question was answered');
  await clickText(first, 'I am under 18');
  await sleep(300);
  await shot(first, 'm-door-under');
  if (await inside(first) || await first.evaluate(() => !!document.querySelector('.door button'))) problems.push('[door] an under-18 answer still left a way in');
  await first.reload({ waitUntil: 'networkidle0' });
  await sleep(400);
  await clickText(first, 'I am 18 or over');
  await sleep(500);
  if (!(await inside(first))) problems.push('[door] the site did not open after the age was confirmed');
  await first.reload({ waitUntil: 'networkidle0' });
  await sleep(500);
  if (!(await inside(first))) problems.push('[door] the answer was not remembered on the next visit');
  await first.close();
  for (const [name, opts] of [['m-dark-door', { width: 390, height: 844, dark: true }], ['d-door', { width: 1280, height: 860, mobile: false }]]) {
    const p = await openPage({ ...opts, door: true });
    await p.goto(base, { waitUntil: 'networkidle0' });
    await sleep(400);
    await shot(p, name);
    if (await inside(p)) problems.push(`[door] ${name} opened without the age question`);
    await p.close();
  }

  const page = await openPage({ width: 390, height: 844 });
  await page.goto(base, { waitUntil: 'networkidle0' });
  await sleep(600);
  await shot(page, 'm-home', true);

  await goto(page, 'dice');
  await shot(page, 'm-dice-before');
  await clickText(page, 'Roll');
  await sleep(1500);
  await shot(page, 'm-dice-after', true);

  await goto(page, 'plinko');
  await sleep(5200);
  await clickText(page, 'Drop the ball');
  await sleep(2600);
  await shot(page, 'm-plinko', true);

  await goto(page, 'mines');
  await sleep(5200);
  await clickText(page, 'Start a round');
  await sleep(500);
  await page.evaluate(() => document.querySelectorAll('.minefield button')[7].click());
  await sleep(400);
  await page.evaluate(() => document.querySelectorAll('.minefield button:not([disabled])')[2]?.click());
  await sleep(400);
  await shot(page, 'm-mines');
  // Hitting a mine ends the round with nothing to take. That is a fair result, not a missing control.
  if (await page.evaluate(() => !!document.querySelector('.minefield button:not([disabled])'))) await clickText(page, 'Take', 'button', false);
  await sleep(500);

  await goto(page, 'roulette');
  await sleep(5200);
  await page.evaluate(() => { const cells = document.querySelectorAll('.felt .nums .cell'); cells[16].click(); cells[4].click(); });
  await clickText(page, 'Red', '.felt .cell');
  await clickText(page, 'Spin');
  await sleep(3400);
  await shot(page, 'm-roulette', true);

  await goto(page, 'blackjack');
  await sleep(5200);
  await clickText(page, 'Deal');
  await sleep(600);
  await shot(page, 'm-blackjack');
  for (let i = 0; i < 6; i++) { if (!(await page.evaluate(() => [...document.querySelectorAll('.moves .btn')].some((b) => b.textContent.trim() === 'Stand' && !b.disabled && b.getAttribute('aria-disabled') !== 'true')))) break; await clickText(page, 'Stand'); await sleep(500); }

  await goto(page, 'crash');
  await sleep(1500);
  await shot(page, 'm-crash');

  await goto(page, 'sports');
  await sleep(800);
  await pickQuiet(page, 2);
  await sleep(300);
  await shot(page, 'm-sports', true);
  await clickText(page, 'Slip', '.tabs button', false);
  await sleep(400);
  await shot(page, 'm-slip');
  await placeBet(page);
  await sleep(300);
  await shot(page, 'm-slip-placed');
  await clickText(page, 'See my bets', '.dialog button');
  await sleep(700);
  await clickText(page, 'Sports', '.subtabs button');
  await sleep(500);
  await shot(page, 'm-bets', true);

  for (const name of ['cashier', 'limits', 'fairness', 'account', 'rules', 'operator']) {
    await goto(page, name);
    await sleep(700);
    await shot(page, `m-${name}`, true);
  }
  await page.close();

  const dark = await openPage({ width: 390, height: 844, dark: true });
  await dark.goto(base, { waitUntil: 'networkidle0' });
  await sleep(600);
  await shot(dark, 'm-dark-home', true);
  // The dark theme under the keyboard: the focus ring on a picked number, and the line saying which keys work.
  await goto(dark, 'keno');
  await dark.evaluate(() => document.querySelector('.keno button[tabindex="0"]')?.focus());
  await walkGrid(dark, 'keno in the dark theme', [['ArrowDown', /^9$/], ['ArrowRight', /^10$/], ['ArrowDown', /^18$/]]);
  if (await dark.evaluate(() => getComputedStyle(document.querySelector('#keno-keys')).display === 'none')) problems.push('[keyboard] keno in the dark theme: the line saying which keys work should show while the numbers have keyboard focus');
  await shot(dark, 'm-dark-keys-keno');
  await goto(dark, 'hilo');
  await clickText(dark, 'Deal');
  await sleep(600);
  await shot(dark, 'm-dark-hilo');
  // The reminder in the dark theme, with the keyboard on its title.
  await dark.keyboard.press('Tab');
  await remindNow(dark);
  await sleep(400);
  flag(await focusOnTitle(dark, 'A moment to check in'), `the reminder in the dark theme should open with the keyboard on its title, it was on "${await focusName(dark)}"`);
  await shot(dark, 'm-dark-reminder');
  await dark.close();

  const desk = await openPage({ width: 1280, height: 860, mobile: false });
  await desk.goto(base, { waitUntil: 'networkidle0' });
  await sleep(600);
  await shot(desk, 'd-home', true);
  for (const name of ['wheel', 'keno', 'limbo', 'sports', 'roulette', 'operator']) {
    await goto(desk, name);
    await sleep(900);
    await shot(desk, `d-${name}`);
  }
  // On a desk the roulette numbers are twelve across with the six even-money bets in one row, and the arrow keys follow that.
  await goto(desk, 'roulette');
  await sleep(500);
  await desk.evaluate(() => document.querySelector('.felt button[tabindex="0"]')?.focus());
  if (!/^0 green$/.test(await focusName(desk))) problems.push(`[keyboard] roulette at desk width: the table's tab stop should start on the zero, was "${await focusName(desk)}"`);
  await walkGrid(desk, 'roulette at desk width', [['ArrowDown', /^6 /], ['ArrowDown', /^18 /], ['ArrowDown', /^30 /], ['ArrowDown', /^13 to 24$/], ['ArrowDown', /^2, 5, 8 to 35$/], ['ArrowDown', /^Red$/], ['ArrowDown', /^Red$/], ['ArrowRight', /^Black$/], ['End', /^19 to 36$/], ['Home', /^1 to 18$/], ['ArrowUp', /^1, 4, 7 to 34$/], ['ArrowUp', /^1 to 12$/], ['ArrowUp', /^26 /]]);
  await shot(desk, 'd-keys-roulette');
  if (await desk.evaluate(() => document.querySelectorAll('.felt .chip').length)) problems.push('[keyboard] roulette at desk width: moving with the arrow keys put a chip down');
  // On a desk the slip opens from the rail, and closing it gives the keyboard back to the rail.
  await desk.focus('.rail button');
  await desk.keyboard.press('Enter');
  await sleep(300);
  flag(await dialogUp(desk, 'Your bet slip') && await focusInDialog(desk), `desk: Enter on Slip in the rail should open the slip and put the keyboard in it, it was on "${await focusName(desk)}"`);
  flag(!(await reachableBehind(desk)), `desk: behind the slip these could still be reached: ${await reachableBehind(desk)}`);
  await tabRound(desk, 'the slip at desk width');
  await shot(desk, 'd-slip');
  await desk.keyboard.press('Escape');
  await sleep(300);
  flag(!(await dialogUp(desk, 'Your bet slip')), 'desk: Escape should close the slip');
  flag(await desk.evaluate(() => document.activeElement === document.querySelector('.rail button')), `desk: when the slip closes the keyboard should go back to Slip in the rail, it went to "${await focusName(desk)}"`);
  flag(await leftSwitchedOff(desk) === 0, 'desk: part of the page was left switched off after the slip closed');
  await desk.close();
}


if (scenario === 'flows') {
  // Preview mode: the fairness check, a full crash round, the remaining games, limits and the operator desk.
  const page = await openPage({ width: 390, height: 844 });
  await page.goto(base, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { try { localStorage.clear(); } catch {} });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  // Reminders. A new player is on the shortest interval on offer, and the page says what it is. A choice
  // applies at once and is kept when the page is opened again. A player stored before the default moved,
  // with an hour and nothing to say they chose it, is put on the shortest.
  const remind = (ok, what) => { if (!ok) problems.push(`[reminders] ${what}`); };
  const gap = () => page.evaluate(() => [...document.querySelectorAll('[aria-label="Reminder interval"] button[aria-pressed="true"]')].map((b) => b.textContent.trim()).join(' and ') || 'nothing');
  const dueAfter = () => page.evaluate(async () => {
    const { state } = await import(new URL('app/state.js', document.baseURI).href);
    return Math.round((state.session.realityDueAt - state.session.startedAt) / 60000);
  });
  await goto(page, 'limits');
  await sleep(500);
  remind(await gap() === '15 min' && await dueAfter() === 15, `a new player should be on 15 min, the shortest: the page showed ${await gap()}, and the first reminder was due after ${await dueAfter()} minutes`);
  remind(await page.evaluate(() => document.body.textContent.includes('A reminder comes every 15 minutes unless you choose another interval.')), 'the page should say how often a reminder comes unless the player chooses another interval');
  await clickText(page, '1 h', '[aria-label="Reminder interval"] button');
  await sleep(600);
  remind(await gap() === '1 h' && await dueAfter() === 60, `choosing 1 h should apply at once: the page showed ${await gap()}, due after ${await dueAfter()} minutes`);
  remind(await page.evaluate(() => document.querySelector('.toasts').textContent.includes('A reminder will come every hour.')), 'choosing an interval should be confirmed in a message');
  await page.evaluate(() => document.querySelector('[aria-label="Reminder interval"]').scrollIntoView({ block: 'center' }));
  await shot(page, 'f-reminder-interval');
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(600);
  remind(await gap() === '1 h' && await dueAfter() === 60, `a choice should be kept when the page is opened again: it showed ${await gap()}, due after ${await dueAfter()} minutes`);
  await page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('cf:preview:v1'));
    delete stored.user.reminderChoice;
    stored.user.realityMinutes = 60;
    localStorage.setItem('cf:preview:v1', JSON.stringify(stored));
  });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(600);
  remind(await gap() === '15 min' && await dueAfter() === 15, `a player stored with the old default of an hour should be put on 15 min: the page showed ${await gap()}, due after ${await dueAfter()} minutes`);
  await page.evaluate(() => { try { localStorage.clear(); } catch {} });
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(500);

  await goto(page, 'dice');
  await clickText(page, 'Roll');
  await sleep(1400);
  await clickText(page, 'Check this result');
  await sleep(700);
  await shot(page, 'f-check-secret');
  await clickText(page, 'Start a new pair and reveal the old seed');
  await sleep(900);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, 'f-check-revealed', true);
  const verdict = await page.evaluate(() => document.querySelector('.note b')?.textContent || '');
  if (!/matches the hash/.test(verdict)) problems.push(`[fairness] expected a match, saw: ${verdict}`);
  const same = await page.evaluate(() => [...document.querySelectorAll('.note span')].some((e) => /the same as recorded/.test(e.textContent)));
  if (!same) problems.push('[fairness] re-derived return did not match the record');

  for (const [route, button, wait] of [['limbo', 'Draw', 1500], ['keno', 'Draw ten numbers', 2600], ['wheel', 'Spin', 3400]]) {
    await goto(page, route);
    await sleep(4800);
    await clickText(page, button);
    await sleep(wait);
    await shot(page, `f-${route}`);
    const stubs = await page.evaluate(() => document.querySelectorAll('.stub').length);
    if (!stubs) problems.push(`[${route}] no counterfoil after playing`);
  }

  await goto(page, 'hilo');
  await sleep(4800);
  await clickText(page, 'Deal');
  await sleep(600);
  await page.evaluate(() => document.querySelector('.moves .btn')?.click());
  await sleep(600);
  await shot(page, 'f-hilo');
  await page.evaluate(() => { const b = [...document.querySelectorAll('.controls .btn')].find((e) => /^Take /.test(e.textContent.trim()) && !e.disabled && e.getAttribute('aria-disabled') !== 'true'); b?.click(); });
  await sleep(500);

  await goto(page, 'crash');
  let placed = false;
  // A round already in flight can run for close to two minutes (it stops at 1,000× at the latest), so wait that long for betting to open.
  for (let i = 0; i < 900 && !placed; i++) {
    placed = await page.evaluate(() => { const b = [...document.querySelectorAll('.controls .btn')].find((e) => /^Bet on round/.test(e.textContent.trim()) && !e.disabled && e.getAttribute('aria-disabled') !== 'true'); if (b) { b.click(); return true; } return false; });
    await sleep(150);
  }
  if (!placed) problems.push('[crash] never managed to place a bet');
  await sleep(400);
  await shot(page, 'f-crash-in');
  let took = false;
  for (let i = 0; i < 160 && !took; i++) {
    took = await page.evaluate(() => { const b = [...document.querySelectorAll('.controls .btn')].find((e) => /^Take /.test(e.textContent.trim()) && !e.disabled && e.getAttribute('aria-disabled') !== 'true'); if (b && /Take \d/.test(b.textContent)) { b.click(); return true; } return false; });
    const ended = await page.evaluate(() => /stopped here/.test(document.querySelector('.readout')?.textContent || ''));
    if (ended) break;
    await sleep(100);
  }
  await sleep(500);
  await shot(page, 'f-crash-after');
  await sleep(2500);
  await shot(page, 'f-crash-later', true);

  // Keyboard and screen reader. Focus stays on the control that was pressed, each result goes to the one
  // live region once, and a key held down never starts a second game.
  const at = () => page.evaluate(() => { const e = document.activeElement; return e && e !== document.body ? `${e.closest('.minefield') ? 'tile' : e.closest('.moves') ? 'move' : ''}:${e.textContent.trim()}` : 'nothing'; });
  const said = () => page.evaluate(() => document.querySelector('#said')?.textContent || '');
  const stubCount = () => page.evaluate(() => document.querySelectorAll('.stub').length);
  const focusButton = (text) => page.evaluate((t) => [...document.querySelectorAll('.controls .btn')].find((b) => b.textContent.trim().startsWith(t))?.focus(), text);
  const expect = (ok, what) => { if (!ok) problems.push(`[keyboard] ${what}`); };
  const liveRegions = await page.evaluate(() => document.querySelectorAll('.frame [role="status"]').length);
  expect(liveRegions === 1, `expected one status region in the frame, found ${liveRegions}`);

  await goto(page, 'dice');
  await sleep(5200);
  const before = await stubCount();
  await focusButton('Roll');
  await page.keyboard.press('Enter');
  await sleep(1500);
  expect(/:Roll$/.test(await at()), `dice: focus should stay on Roll after a result, was on ${await at()}`);
  expect(/^Rolled [\d.]+, needing (over|under) [\d.]+\. (No return on this one|Returned [\d.,]+ (on a|of your) [\d.,]+ stake)\. Session net [+−]?[\d.,]+\.$/.test(await said()), `dice: the result was not read out as expected: "${await said()}"`);
  expect(await stubCount() === before + 1, 'dice: one press should play one game');
  await page.keyboard.press('Enter');
  await sleep(300);
  expect(/^The next game can start in \d seconds?\.$/.test(await said()), `dice: a press inside the pause should say how long is left: "${await said()}"`);
  await shot(page, 'f-keys-dice');
  await sleep(3600);
  expect(await stubCount() === before + 1, 'dice: a press inside the pause started a game');
  await page.keyboard.down('Enter');
  for (let i = 0; i < 65; i++) { await sleep(100); await page.keyboard.down('Enter'); }
  await page.keyboard.up('Enter');
  await sleep(1200);
  expect(await stubCount() === before + 2, `dice: holding Enter down played ${(await stubCount()) - before - 1} games where one press should play one`);
  // A press that begins inside the pause and is let go after it starts nothing either.
  await page.keyboard.press('Enter');
  await sleep(1500);
  expect(await stubCount() === before + 3, 'dice: a fresh press after the pause should play a game');
  await page.keyboard.down('Space');
  await sleep(4300);
  await page.keyboard.up('Space');
  await sleep(1200);
  expect(await stubCount() === before + 3, 'dice: a press that began inside the pause started a game when it was let go');

  await goto(page, 'blackjack');
  await sleep(700);
  await focusButton('Deal');
  await page.keyboard.press('Enter');
  await sleep(900);
  if (/^move:/.test(await at())) {
    expect(/^You have the .+ The dealer shows the /.test(await said()), `blackjack: the deal was not read out: "${await said()}"`);
    await page.keyboard.press('Tab');
    expect(/^move:Stand$/.test(await at()), `blackjack: Tab from Hit should reach Stand, reached ${await at()}`);
    await page.keyboard.press('Enter');
    await sleep(900);
  }
  expect(/:Deal$/.test(await at()), `blackjack: focus should be on Deal once the hand is over, was on ${await at()}`);
  expect(/(No return on this one|Returned [\d.,]+ (on a|of your) [\d.,]+ stake)\. Session net /.test(await said()), `blackjack: the result was not read out: "${await said()}"`);

  await goto(page, 'mines');
  await sleep(5200);
  await focusButton('Start a round');
  await page.keyboard.press('Enter');
  await sleep(800);
  expect((await at()) === 'tile:', `mines: focus should move to the first tile when a round starts, was on ${await at()}`);
  expect(/^\d+ mines? (is|are) hidden under 25 tiles\. Turn a tile to begin\.$/.test(await said()), `mines: the start was not read out: "${await said()}"`);
  // The tiles are one tab stop. The arrow keys, Home and End move around the five-by-five grid and turn nothing.
  expect(await tabStops(page, '.minefield') === 1, `mines: the tiles should be one tab stop, found ${await tabStops(page, '.minefield')}`);
  await walkGrid(page, 'mines', [['ArrowRight', /^Tile 2,/], ['ArrowDown', /^Tile 7,/], ['End', /^Tile 10,/], ['ArrowRight', /^Tile 11,/], ['ArrowLeft', /^Tile 10,/], ['Home', /^Tile 6,/], ['Control+End', /^Tile 25,/], ['ArrowDown', /^Tile 25,/], ['ArrowUp', /^Tile 20,/], ['Control+Home', /^Tile 1,/], ['ArrowUp', /^Tile 1,/]]);
  // An arrow key held down keeps moving, and still turns nothing.
  await page.keyboard.down('ArrowRight');
  for (let i = 0; i < 5; i++) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  expect(/^Tile 7,/.test(await focusName(page)), `mines: holding the right arrow for six moves should reach tile 7, reached "${await focusName(page)}"`);
  expect(await page.evaluate(() => document.querySelectorAll('.minefield .safe, .minefield .mine').length) === 0, 'mines: moving with the arrow keys turned a tile');
  expect(await tabStops(page, '.minefield') === 1, `mines: after moving, the tiles should still be one tab stop, found ${await tabStops(page, '.minefield')}`);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#mines-keys')).display !== 'none'), 'mines: the line saying which keys work should show while the tiles have keyboard focus');
  await shot(page, 'f-keys-mines-move');
  await press(page, 'Control+Home');
  await page.keyboard.press('Enter');
  await sleep(800);
  await shot(page, 'f-keys-mines');
  if (/^Tile 1 is safe\. Worth [\d.,]+ now\.$/.test(await said())) {
    expect((await at()) === 'tile:●', `mines: a turned tile should keep focus, focus was on ${await at()}`);
    await page.keyboard.press('Tab');
    expect(!(await focusInside(page, '.minefield')), `mines: Tab should leave the tiles, focus was on "${await focusName(page)}"`);
    await press(page, 'Shift+Tab');
    expect(/^Tile 1, safe$/.test(await focusName(page)), `mines: Shift+Tab should come back to the tile last used, came to "${await focusName(page)}"`);
    await focusButton('Take');
    await page.keyboard.press('Enter');
    await sleep(800);
    expect(/^Returned [\d.,]+ on a [\d.,]+ stake\. Session net /.test(await said()), `mines: taking the return was not read out: "${await said()}"`);
  } else {
    expect(/^Tile 1 was a mine\. No return on this one\. Session net /.test(await said()), `mines: the first tile was not read out: "${await said()}"`);
  }
  expect(/:Start a round$/.test(await at()), `mines: focus should be on Start a round once the round is over, was on ${await at()}`);

  // Keno: the forty numbers are one tab stop, eight across. Moving picks nothing; Space or Enter does.
  await goto(page, 'keno');
  await sleep(600);
  const picked = () => page.evaluate(() => [...document.querySelectorAll('.keno button[aria-pressed="true"]')].map((b) => b.textContent.trim()).join(' '));
  const picksBefore = await picked();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('#keno-keys')).display === 'none'), 'keno: the line saying which keys work should stay hidden until the numbers have keyboard focus');
  await page.focus('.purse');
  await page.keyboard.press('Tab');
  expect(/^1$/.test(await focusName(page)) && await focusInside(page, '.keno'), `keno: Tab from the top bar should land on number 1, landed on "${await focusName(page)}"`);
  await walkGrid(page, 'keno', [['ArrowRight', /^2$/], ['ArrowRight', /^3$/], ['ArrowDown', /^11$/], ['ArrowDown', /^19$/]]);
  await shot(page, 'f-keys-keno');
  await walkGrid(page, 'keno', [['End', /^24$/], ['ArrowRight', /^25$/], ['Home', /^25$/], ['ArrowLeft', /^24$/], ['Control+End', /^40$/], ['ArrowRight', /^40$/], ['ArrowDown', /^40$/], ['ArrowUp', /^32$/], ['Control+Home', /^1$/], ['ArrowLeft', /^1$/]]);
  expect(await picked() === picksBefore, `keno: moving with the arrow keys changed the picks from "${picksBefore}" to "${await picked()}"`);
  expect(await tabStops(page, '.keno') === 1, `keno: the numbers should be one tab stop, found ${await tabStops(page, '.keno')}`);
  await page.keyboard.press('Space');
  await sleep(200);
  expect(await picked() === `1 ${picksBefore}`, `keno: Space should pick the number that has focus, picks were "${await picked()}"`);
  expect(/^1$/.test(await focusName(page)), `keno: a number should keep focus when it is picked, focus was on "${await focusName(page)}"`);
  // Holding Enter is still one press: the number is dropped once, not picked and dropped over and over.
  await page.keyboard.down('Enter');
  for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await sleep(200);
  expect(await picked() === picksBefore, `keno: holding Enter should drop the number once, picks were "${await picked()}"`);
  await page.keyboard.press('Tab');
  expect(!(await focusInside(page, '.keno')), `keno: Tab should leave the numbers, focus was on "${await focusName(page)}"`);
  await press(page, 'Shift+Tab');
  expect(/^1$/.test(await focusName(page)), `keno: Shift+Tab should come back to the number last used, came to "${await focusName(page)}"`);

  // Roulette: the whole table is one tab stop. On a phone the numbers are six across, with the dozens and
  // columns under two numbers each and the six even-money bets in two rows of three. Moving stakes nothing.
  await goto(page, 'roulette');
  await sleep(600);
  await page.focus('.purse');
  await page.keyboard.press('Tab');
  expect(/^0 green$/.test(await focusName(page)), `roulette: Tab from the top bar should land on the zero, landed on "${await focusName(page)}"`);
  expect(await focusClearOfBars(page), 'roulette: the zero took focus but is hidden behind a bar');
  await walkGrid(page, 'roulette', [['ArrowDown', /^3 /], ['ArrowDown', /^9 /], ['ArrowRight', /^10 /], ['End', /^12 /], ['ArrowRight', /^13 /], ['Control+End', /^19 to 36$/]]);
  expect(await focusClearOfBars(page), 'roulette: the last cell took focus but is hidden behind a bar');
  await walkGrid(page, 'roulette', [['ArrowDown', /^19 to 36$/], ['ArrowUp', /^Red$/], ['ArrowUp', /^3, 6, 9 to 36$/], ['ArrowUp', /^25 to 36$/], ['ArrowUp', /^35 /], ['Control+Home', /^0 green$/]]);
  expect(await focusClearOfBars(page), 'roulette: back on the zero, it is hidden behind a bar');
  await walkGrid(page, 'roulette', [['Control+End', /^19 to 36$/], ['ArrowUp', /^Red$/], ['ArrowUp', /^3, 6, 9 to 36$/], ['ArrowUp', /^25 to 36$/], ['ArrowUp', /^35 /]]);
  const chips = () => page.evaluate(() => document.querySelectorAll('.felt .chip').length);
  expect(await chips() === 0, 'roulette: moving with the arrow keys put a chip down');
  expect(await tabStops(page, '.felt') === 1, `roulette: the table should be one tab stop, found ${await tabStops(page, '.felt')}`);
  await page.keyboard.press('Enter');
  await sleep(200);
  expect(await chips() === 1, `roulette: Enter should put one chip on the cell that has focus, found ${await chips()}`);
  expect(/^35 (red|black), 1\.00 on it$/.test(await focusName(page)), `roulette: the cell should keep focus and say what is on it, focus was on "${await focusName(page)}"`);
  expect(/^1\.00 on 35 (red|black)\. 1\.00 on the table\.$/.test(await said()), `roulette: the chip was not read out: "${await said()}"`);
  await shot(page, 'f-keys-roulette');

  await goto(page, 'limits');
  await sleep(600);
  await page.type('#limit-loss-day', '25');
  await page.evaluate(() => document.querySelector('#limit-loss-day').closest('.edit').querySelector('button').click());
  await sleep(500);
  // The question before a break. Enter held down on "24 hours" opens it and answers nothing in it.
  const focusText = (text) => page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t)?.focus(), text);
  const onBreak = () => page.evaluate(() => !!document.querySelector('.note.alert'));
  await focusText('24 hours');
  await page.keyboard.down('Enter');
  await sleep(300);
  for (let i = 0; i < 6; i++) { await page.keyboard.down('Enter'); await sleep(50); }
  await page.keyboard.up('Enter');
  await sleep(300);
  flag(await dialogUp(page, 'Take a break for 24 hours?') && !(await onBreak()), 'break: Enter held down on "24 hours" should open the question and answer nothing in it');
  flag(/^Start my break$/.test(await focusName(page)), `break: the question should open with the keyboard on its first answer, it was on "${await focusName(page)}"`);
  flag(await page.evaluate(() => { const d = document.querySelector('.dialog'); return /cannot be undone/.test(document.getElementById(d.getAttribute('aria-describedby'))?.textContent || '') && document.getElementById(d.getAttribute('aria-labelledby'))?.textContent === 'Take a break for 24 hours?'; }), 'break: the question should be named by its title and described by what a break does');
  flag(!(await reachableBehind(page)), `break: behind the question these could still be reached: ${await reachableBehind(page)}`);
  flag(await liveRegionsOn(page), 'break: messages and spoken lines should stay on while a dialog is open');
  const round = [];
  for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); round.push(await focusName(page)); }
  flag(round.join(' | ') === 'Go back | Start my break | Go back | Start my break', `break: Tab should go round the two answers, it went ${round.join(' | ')}`);
  await press(page, 'Shift+Tab');
  flag(/^Go back$/.test(await focusName(page)), `break: Shift+Tab on the first answer should go to the last, it went to "${await focusName(page)}"`);
  await shot(page, 'f-break-confirm');
  await page.keyboard.press('Escape');
  await sleep(300);
  flag(!(await dialogUp(page, 'Take a break')) && !(await onBreak()), 'break: Escape should close the question and start nothing');
  flag(/^24 hours$/.test(await focusName(page)), `break: when the question closes the keyboard should go back to "24 hours", it went to "${await focusName(page)}"`);
  flag(await leftSwitchedOff(page) === 0, 'break: part of the page was left switched off after the question closed');
  await page.keyboard.press('Enter');
  await sleep(300);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await sleep(300);
  flag(!(await dialogUp(page, 'Take a break')) && !(await onBreak()) && /^24 hours$/.test(await focusName(page)), `break: "Go back" should close the question and give the keyboard back to "24 hours", it went to "${await focusName(page)}"`);

  // The reminder arrives unasked while Roll has the keyboard. It opens on its title, so a key already on
  // its way presses nothing; it cannot be closed without an answer; and no game can be played behind it.
  await goto(page, 'dice');
  await sleep(5200);
  const played = await stubCount();
  await focusButton('Roll');
  await remindNow(page);
  await sleep(300);
  flag(await focusOnTitle(page, 'A moment to check in'), `reminder: it should open with the keyboard on its title, it was on "${await focusName(page)}"`);
  flag(await page.evaluate(() => /^You have been signed in for /.test(document.getElementById(document.querySelector('.dialog').getAttribute('aria-describedby'))?.textContent || '')), 'reminder: it should be described by the time signed in');
  await shot(page, 'f-reminder');
  await page.keyboard.press('Enter');
  await page.keyboard.down('Enter');
  for (let i = 0; i < 6; i++) { await page.keyboard.down('Enter'); await sleep(50); }
  await page.keyboard.up('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await page.mouse.click(8, 8);
  await sleep(300);
  flag(await dialogUp(page, 'A moment to check in'), 'reminder: Enter, Space, Escape and a press on the dimmed page should all leave it up');
  flag(await focusInDialog(page), `reminder: a press on the dimmed page took the keyboard out of it, to "${await focusName(page)}"`);
  flag(!(await reachableBehind(page)), `reminder: behind it these could still be reached: ${await reachableBehind(page)}`);
  flag(await stubCount() === played, 'reminder: a game was played behind it');
  const answers = [];
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); answers.push(await focusName(page)); }
  flag(answers.join(' | ') === 'Keep playing | Limits and breaks | Keep playing', `reminder: Tab should go round its answers, it went ${answers.join(' | ')}`);
  await press(page, 'Shift+Tab');
  flag(/^Limits and breaks$/.test(await focusName(page)), `reminder: Shift+Tab on the first answer should go to the last, it went to "${await focusName(page)}"`);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await sleep(500);
  flag(!(await dialogUp(page, 'A moment to check in')), 'reminder: "Keep playing" should answer it');
  flag(/:Roll$/.test(await at()), `reminder: once answered the keyboard should go back to Roll, it went to ${await at()}`);
  flag(await leftSwitchedOff(page) === 0, 'reminder: part of the page was left switched off after it was answered');
  flag(await stubCount() === played, 'reminder: answering it played a game');

  // The hold is not the page's alone: from the moment a reminder is due, the engine takes no stake on a
  // new game or bet until it is answered. Here the reminder falls due in the engine and the page has not
  // caught up, as when a press beats the page's timer. Roll plays nothing and charges nothing, the
  // reminder comes up at once, and it is the whole message: no refusal is left under the controls.
  const hold = (ok, what) => { if (!ok) problems.push(`[reminder hold] ${what}`); };
  const purse = () => page.evaluate(() => document.querySelector('.purse b')?.textContent.trim());
  const refusalShown = () => page.evaluate(() => document.querySelector('.controls [role="alert"]')?.textContent.trim() || '');
  const balanceBefore = await purse();
  await remindNow(page, { tellPage: false });
  hold(!(await dialogUp(page, 'A moment to check in')), 'the page should not know yet that the reminder is due');
  await page.keyboard.press('Enter');
  await sleep(400);
  hold(await focusOnTitle(page, 'A moment to check in'), `a Roll sent while a reminder was due should bring the reminder up, with the keyboard on its title: the keyboard was on "${await focusName(page)}"`);
  hold(await stubCount() === played && await purse() === balanceBefore, `a Roll sent while a reminder was due should play nothing and charge nothing: ${(await stubCount()) - played} played, balance ${balanceBefore} then ${await purse()}`);
  hold(!(await refusalShown()), `the reminder says it for itself, but the game also showed "${await refusalShown()}"`);
  // While it waits the engine refuses a stake however it is sent. These are the calls a page makes, sent by hand.
  const sent = await page.evaluate(async () => {
    const { state } = await import(new URL('app/state.js', document.baseURI).href);
    const send = (name, body) => state.api.call(name, body).then(() => 'taken', (err) => err.code);
    return [await send('casino.play', { game: 'dice', stake: 100, params: { target: 50, direction: 'over' } }), await send('casino.start', { game: 'mines', stake: 100, params: { mines: 3 } })].join(' and ');
  });
  hold(sent === 'REMINDER_DUE and REMINDER_DUE', `with a reminder waiting, a dice game and a Mines round sent straight to the engine should both be refused as REMINDER_DUE: ${sent}`);
  hold(await stubCount() === played && await purse() === balanceBefore, 'a stake sent straight to the engine while a reminder waited was taken');
  await shot(page, 'f-reminder-hold');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await sleep(500);
  hold(!(await dialogUp(page, 'A moment to check in')) && /:Roll$/.test(await at()), `"Keep playing" should answer the reminder and give the keyboard back to Roll, it went to ${await at()}`);
  hold(!(await refusalShown()), `once the reminder is answered nothing should be left under the controls, but there was "${await refusalShown()}"`);
  await page.keyboard.press('Enter');
  await sleep(1500);
  hold(await stubCount() === played + 1, 'once the reminder is answered, Roll should play a game');

  // The bet slip on a phone opens from the tabs. The reminder can arrive on top of it: then only the
  // reminder has the keyboard, and the slip gets it back afterwards.
  await goto(page, 'sports');
  await sleep(800);
  await pickQuiet(page, 1);
  await sleep(300);
  // Prices pause on an event for a few seconds after a goal. On the board a paused price is dimmed and
  // ignores presses, but it is not switched off: whoever has the keyboard on it keeps it through the pause.
  const paused = (ok, what) => { if (!ok) problems.push(`[paused prices] ${what}`); };
  const pickedPrice = () => page.evaluate(() => { const b = document.querySelector('.price[aria-pressed="true"]'); return b ? { name: b.getAttribute('aria-label'), off: b.getAttribute('aria-disabled') === 'true', gone: b.disabled, focus: document.activeElement === b } : null; });
  await page.focus('.price[aria-pressed="true"]');
  const match = await pausePrices(page, true);
  await sleep(200);
  let onBoard = await pickedPrice();
  paused(onBoard?.off && !onBoard.gone && onBoard.focus, `board: a paused price should be dimmed, not switched off, and keep the keyboard: ${JSON.stringify(onBoard)}`);
  paused(/, prices paused$/.test(onBoard?.name || ''), `board: a paused price should be named as paused, it was named "${onBoard?.name}"`);
  paused(await page.evaluate(() => [...document.querySelectorAll('.match .meta .warn')].some((e) => e.textContent.trim() === 'Prices paused')), 'board: the match should say "Prices paused"');
  await page.keyboard.press('Enter');
  await sleep(200);
  paused(await page.evaluate(async () => (await import(new URL('app/state.js', document.baseURI).href)).state.slip.legs.length) === 1, 'board: pressing a paused price should change nothing on the slip');
  await pausePrices(page, false);
  await sleep(200);
  onBoard = await pickedPrice();
  paused(onBoard && !onBoard.off && !onBoard.gone && onBoard.focus && /, \d+\.\d\d$/.test(onBoard.name), `board: when prices are back the price should be live again with the keyboard still on it: ${JSON.stringify(onBoard)}`);
  await page.focus('.tabs button');
  await page.keyboard.press('Enter');
  await sleep(300);
  flag(await dialogUp(page, 'Your bet slip') && await focusInDialog(page), `slip: Enter on Slip in the tabs should open it and put the keyboard in it, it was on "${await focusName(page)}"`);
  flag(!(await reachableBehind(page)), `slip: behind it these could still be reached: ${await reachableBehind(page)}`);
  const inSlip = await focusName(page);
  flag(await tabRound(page, 'the slip') > 2, 'slip: Tab should go round several controls');
  await tabRound(page, 'the slip', 'Shift+Tab');
  await remindNow(page);
  await sleep(300);
  flag(await focusOnTitle(page, 'A moment to check in'), `reminder over the slip: the keyboard should move to the reminder's title, it was on "${await focusName(page)}"`);
  await page.keyboard.press('Escape');
  await sleep(300);
  flag(await dialogUp(page, 'Your bet slip') && await dialogUp(page, 'A moment to check in'), 'reminder over the slip: Escape should close neither');
  flag(!(await reachableBehind(page)), `reminder over the slip: these could still be reached under it: ${await reachableBehind(page)}`);
  await shot(page, 'f-reminder-over-slip');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await sleep(500);
  flag(!(await dialogUp(page, 'A moment to check in')) && await dialogUp(page, 'Your bet slip'), 'reminder over the slip: answering it should leave the slip open');
  flag(await focusInDialog(page) && await focusName(page) === inSlip, `reminder over the slip: the keyboard should go back to "${inSlip}" in the slip, it went to "${await focusName(page)}"`);
  flag(!(await reachableBehind(page)), `slip: after the reminder, these could be reached behind it: ${await reachableBehind(page)}`);

  // The same pause, seen from the slip. It says prices are paused and on which match, keeps the selection
  // and waits: it does not call the selection closed or say to remove it, and it quotes no return it cannot
  // stand behind. "Place bet" waits too, without leaving the tab order, and pressing it places nothing.
  // When prices are back the slip shows the new price and the bet can be placed, with nothing to dismiss.
  // A screen reader hears the pause once and its end once, and "Place bet" is described by the reason it waits.
  const slipSays = () => page.evaluate(() => {
    const go = [...document.querySelectorAll('.dialog .slip button')].find((b) => b.textContent.trim() === 'Place bet');
    return {
      price: document.querySelector('.dialog .leg .pr')?.textContent.trim(),
      waiting: document.querySelector('.dialog .slip .waiting')?.textContent.trim() || '',
      said: document.querySelector('#said').textContent,
      alert: [...document.querySelectorAll('.dialog [role="alert"]')].map((e) => e.textContent.trim()).join(' '),
      returns: [...document.querySelectorAll('.dialog .kv dd')].pop()?.textContent.trim(),
      button: go ? { off: go.getAttribute('aria-disabled') === 'true', gone: go.disabled, focus: document.activeElement === go, because: document.getElementById(go.getAttribute('aria-describedby'))?.textContent.trim() || '' } : null,
      legs: document.querySelectorAll('.dialog .leg').length,
    };
  });
  // "Place bet" sent while a reminder is due. Nothing is placed, the reminder comes up over the slip, and
  // the slip is left as it was, with no refusal on it, ready to be placed once the reminder is answered.
  await remindNow(page, { tellPage: false });
  await page.evaluate(() => [...document.querySelectorAll('.dialog .slip button')].find((b) => b.textContent.trim() === 'Place bet')?.click());
  await sleep(400);
  hold(await dialogUp(page, 'A moment to check in') && await dialogUp(page, 'Your bet slip'), '"Place bet" sent while a reminder was due should bring the reminder up over the slip');
  let heldSlip = await slipSays();
  hold(heldSlip.legs === 1 && !heldSlip.alert && !(await page.evaluate(() => /Bet placed/.test(document.querySelector('.dialog .slip').textContent))), `a bet sent while a reminder was due should not be placed, and the slip should show no refusal: ${JSON.stringify(heldSlip)}`);
  await shot(page, 'f-reminder-hold-slip');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await sleep(500);
  heldSlip = await slipSays();
  hold(!(await dialogUp(page, 'A moment to check in')) && await focusInDialog(page), `once the reminder is answered the keyboard should be back in the slip, it was on "${await focusName(page)}"`);
  hold(heldSlip.legs === 1 && !heldSlip.alert && heldSlip.button && !heldSlip.button.off && !heldSlip.button.gone, `once the reminder is answered the slip should be as it was, ready to place: ${JSON.stringify(heldSlip)}`);

  const quoted = await slipSays();
  paused(/^\d+\.\d\d$/.test(quoted.price || '') && quoted.button && !quoted.button.off && !quoted.button.gone && !quoted.button.because, `slip: before the pause it should show a price and a live "Place bet": ${JSON.stringify(quoted)}`);
  await page.evaluate(() => [...document.querySelectorAll('.dialog .slip button')].find((b) => b.textContent.trim() === 'Place bet')?.focus());
  await pausePrices(page, true);
  await sleep(200);
  const pausedWords = `Prices are paused on ${match} while they are worked out again. You can place this slip when they are back.`;
  let slip = await slipSays();
  paused(slip.price === 'Paused', `slip: a paused selection should show "Paused" where its price was, it showed "${slip.price}"`);
  paused(slip.waiting === pausedWords, `slip: it should say which match is paused and what happens next, it said "${slip.waiting}"`);
  paused(slip.said === pausedWords, `slip: the pause should be read out, what was read out was "${slip.said}"`);
  paused(!slip.alert && !(await page.evaluate(() => /closed|Remove it/.test(document.querySelector('.dialog .slip').textContent))), `slip: a paused selection is not closed and need not be removed, but the slip said "${slip.alert}"`);
  paused(slip.returns === '–', `slip: no return should be quoted while a price is paused, it showed "${slip.returns}"`);
  paused(slip.button?.off && !slip.button.gone && slip.button.focus && slip.button.because === pausedWords, `slip: "Place bet" should wait where the keyboard can find it, keep the keyboard, and be described by why it waits: ${JSON.stringify(slip.button)}`);
  await page.keyboard.press('Enter');
  await sleep(400);
  slip = await slipSays();
  paused(slip.legs === 1 && slip.price === 'Paused' && !slip.alert, `slip: pressing "Place bet" while prices are paused should place nothing and refuse nothing: ${JSON.stringify(slip)}`);
  await shot(page, 'f-slip-paused');
  const back = Math.round(Number(quoted.price) * 1000) + 500;
  await pausePrices(page, false, back);
  await sleep(200);
  slip = await slipSays();
  paused(slip.price === (back / 1000).toFixed(2), `slip: when prices are back it should show the new price ${(back / 1000).toFixed(2)}, it showed "${slip.price}"`);
  paused(!slip.waiting && !slip.alert && slip.returns !== '–', `slip: when prices are back there should be nothing left to read or dismiss: ${JSON.stringify(slip)}`);
  paused(new RegExp(`^Prices are back\\. .+ is now ${(back / 1000).toFixed(2).replace('.', '\\.')}\\.$`).test(slip.said), `slip: the new price should be read out when prices are back, what was read out was "${slip.said}"`);
  paused(slip.button && !slip.button.off && !slip.button.gone && slip.button.focus && !slip.button.because, `slip: when prices are back "Place bet" should be live again with the keyboard still on it: ${JSON.stringify(slip.button)}`);
  await shot(page, 'f-slip-back');
  await page.keyboard.press('Escape');
  await sleep(300);
  flag(!(await dialogUp(page, 'Your bet slip')), 'slip: Escape should close it');
  flag(await page.evaluate(() => document.activeElement === document.querySelector('.tabs button')), `slip: when it closes the keyboard should go back to Slip in the tabs, it went to "${await focusName(page)}"`);
  flag(await leftSwitchedOff(page) === 0, 'slip: part of the page was left switched off after it closed');

  await goto(page, 'operator');
  await sleep(600);
  await clickText(page, 'Games', '.subtabs button');
  await sleep(600);
  await shot(page, 'f-operator-games', true);
  await clickText(page, 'Audit trail', '.subtabs button');
  await sleep(600);
  await shot(page, 'f-operator-audit');
  await goto(page, 'rules');
  await sleep(500);
  await shot(page, 'f-rules', true);
  await page.close();
}

if (scenario === 'server') {
  // Server mode: the real backend. Join, confirm identity, first-deposit limit prompt, play, then the operator.
  const fs = await import('node:fs/promises');
  const creds = JSON.parse(await fs.readFile(process.env.TEST_CREDS, 'utf8'));
  const page = await openPage({ width: 390, height: 844 });
  await page.goto(base, { waitUntil: 'networkidle2' });
  await sleep(600);
  await shot(page, 's-landing', true);
  await goto(page, 'join');
  await page.type('#join-email', creds.player.email);
  await page.type('#join-name', 'Test Player');
  await page.evaluate(() => { const el = document.querySelector('#join-dob'); el.value = '1990-05-01'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.type('#join-secret', creds.player.password);
  await page.click('#join-terms');
  await shot(page, 's-join', true);
  await clickText(page, 'Open account');
  await sleep(900);
  await shot(page, 's-account-unverified', true);
  await page.type('#kyc-name', 'Test Player');
  await page.type('#kyc-post', 'TE5 7ST');
  await page.type('#kyc-addr', '1 Test Street');
  await clickText(page, 'Confirm identity');
  await sleep(700);
  await goto(page, 'cashier');
  await sleep(500);
  // The first deposit is met by the limit prompt. It has to be answered, so Escape leaves it up. Once it
  // is answered the keyboard goes back to "Add credits", which was switched off while the server replied.
  const focusNamed = (text, within = '') => page.evaluate((t, w) => [...document.querySelectorAll(`${w} button`)].find((b) => b.textContent.trim() === t)?.focus(), text, within);
  await focusNamed('Add credits');
  await page.keyboard.press('Enter');
  await sleep(600);
  flag(await dialogUp(page, 'Set a deposit limit first') && await focusInDialog(page), `limit prompt: it should open with the keyboard inside it, it was on "${await focusName(page)}"`);
  flag(!(await reachableBehind(page)), `limit prompt: behind it these could still be reached: ${await reachableBehind(page)}`);
  await page.keyboard.press('Escape');
  await page.mouse.click(8, 8);
  await sleep(300);
  flag(await dialogUp(page, 'Set a deposit limit first') && await focusInDialog(page), 'limit prompt: Escape and a press on the dimmed page should leave it up, with the keyboard in it');
  await tabRound(page, 'the limit prompt');
  await shot(page, 's-limit-prompt');
  await page.type('#first-limit', '200');
  await focusNamed('Save this limit', '.dialog');
  await page.keyboard.press('Enter');
  await sleep(700);
  flag(!(await dialogUp(page, 'Set a deposit limit first')), 'limit prompt: saving a limit should close it');
  flag(/^Add credits$/.test(await focusName(page)), `limit prompt: once answered the keyboard should go back to "Add credits", it went to "${await focusName(page)}"`);
  flag(await leftSwitchedOff(page) === 0, 'limit prompt: part of the page was left switched off after it closed');
  await clickText(page, 'Add credits');
  await sleep(700);
  await shot(page, 's-cashier', true);
  await goto(page, 'dice');
  await clickText(page, 'Roll');
  await sleep(1500);
  await shot(page, 's-dice', true);
  const bal = await page.evaluate(() => document.querySelector('.purse b')?.textContent);
  if (!bal || bal === '50.00') problems.push(`[server] balance did not move after a roll: ${bal}`);
  await goto(page, 'mines');
  await sleep(5200);
  await clickText(page, 'Start a round');
  await sleep(600);
  await page.evaluate(() => document.querySelectorAll('.minefield button')[12].click());
  await sleep(500);
  await shot(page, 's-mines');
  await page.evaluate(() => { const b = [...document.querySelectorAll('.controls .btn')].find((e) => /^Take /.test(e.textContent.trim()) && !e.disabled && e.getAttribute('aria-disabled') !== 'true'); b?.click(); });
  await sleep(500);
  await goto(page, 'sports');
  await sleep(900);
  await pickQuiet(page, 1);
  await clickText(page, 'Slip', '.tabs button', false);
  await sleep(400);
  await placeBet(page);
  await sleep(400);
  await shot(page, 's-bet-placed');
  await clickText(page, 'Keep browsing', '.dialog button');
  await goto(page, 'crash');
  await sleep(2500);
  await shot(page, 's-crash');
  await goto(page, 'account');
  await sleep(400);
  await clickText(page, 'Sign out');
  await sleep(700);
  await goto(page, 'signin');
  await page.type('#in-email', creds.admin.email);
  await page.type('#in-secret', creds.admin.password);
  await clickText(page, 'Sign in', 'button[type="submit"]');
  await sleep(900);
  await goto(page, 'operator');
  await sleep(900);
  await shot(page, 's-operator', true);
  await clickText(page, 'Players', '.subtabs button');
  await sleep(700);
  await shot(page, 's-operator-players');
  await page.close();
}

await browser.close();
console.log(problems.length ? `PROBLEMS (${problems.length}):\n${[...new Set(problems)].join('\n')}` : 'No console errors, failed requests or missing controls.');
if (problems.length) process.exitCode = 1;
