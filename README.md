# Counterfoil

An original online casino and sportsbook platform: frontend, backend, operator desk.
"Counterfoil" is a working title. The brand, look, game tables, copy and fixtures are all its own.

**This build deals only in demo credits.** Credits have no cash value, no payment details are taken anywhere,
and nothing here is licensed. Real-money operation needs a licence and the licensed providers listed under
[Before real money](#before-real-money). Nothing in this file is legal advice.

## Where this lives

Branch `counterfoil` of `2413003/mk`. `IMPROVEMENTS.md` holds the standing rules, the backlog and the log of changes.

**Seeing it.** `npm run preview` serves the browser-only preview on your own machine, and Galen has the same
preview as a private page. It runs entirely in the browser: one built-in player, demo credits, nothing sent
anywhere. It asks the visitor's age before it opens, and the page asks search engines not to list it.
The server is not deployed anywhere.

**Not on GitHub Pages.** `main` of the same repository is a different project, the public MK Beta website,
which GitHub Pages serves. `npm run publish:site` can put the preview there as one folder, `counterfoil/`
(it would be served at https://2413003.github.io/mk/counterfoil/), touching nothing else. It has not been run:
it changes a live site, so it waits for Galen's go-ahead. Counterfoil is not an MK service: it has no tile on
the MK Beta page, is not in its sitemap and is not linked from any MK page.

## Run it

```bash
npm install
npm start            # http://localhost:3000, embedded Postgres under ./data/pg
npm test             # game maths, rules, and end-to-end tests over real HTTP
npm run check        # the tests, then a run-through of the site in a real browser
npm run preview      # browser-only preview at http://localhost:3200 (no server, one built-in player)
npm run build:preview  # writes the same preview as a static site to ./dist-preview
npm run publish:site   # copies that static site to main for GitHub Pages. Only on Galen's go-ahead
```

To create the operator account, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (see `.env.example`) and restart.
Sign in with that account and open **Operator desk**.

Node 20 or later.

## What is in it

**Casino.** Ten games: Dice, Crash, Plinko, Mines, Roulette, Blackjack, Limbo, Hi-Lo, Keno, Wheel.
Every result is settled on the server. The return to player is printed on each game and on the House rules page.

**Sportsbook.** A live board with in-play prices, singles and accumulators, a bet slip that asks before
accepting a moved price, and settlement at full time. Fixtures come from a simulation with invented teams.

**Paused prices.** A goal pauses the prices on its match until the next tick of the feed. That is a pause,
not a closure, and the two are told apart everywhere (`legState` in `web/shared/sportsmodel.js`). On the board
the match says "Prices paused" and its prices are dimmed and ignore presses, without being switched off, so the
keyboard stays where it was. On the slip the selection shows "Paused" and stays: the slip names the match, quotes
no return, and "Place bet" waits until the prices are back, then works again at the new price with nothing to
dismiss. A screen reader hears the pause once when it begins and the new price once when it ends (`pausedLine`
and `resumedLine` in `web/app/say.js`). A bet that reaches the server during a pause is refused as
`SELECTION_PAUSED` and charges nothing.
"Closed" is kept for what a wait will not bring back: a selection no longer on offer, a line that has moved,
an event that is over. Only then does the slip ask for the selection to be removed.

**Counterfoils.** Every bet leaves a receipt: stake, result, return, and the seed data needed to re-derive
the result. The Fairness page re-checks any bet in the player's own browser.

**Safer gambling.** Deposit and loss limits (lowering is immediate; raising waits 24 hours and needs
confirming), a limit prompt before the first deposit, timed reminders that begin at the shortest interval
on offer and hold play until they are answered, breaks, self-exclusion, an always-visible session clock and
net position, and signposting to support.

**Reminders hold play.** From the moment a reminder is due until the player answers it, no stake is taken on
a new casino game or Crash round, and no new sports bet is placed. The rule is kept where the money moves, in
the server and in the preview engine alike (`reminderHold` in `web/shared/rules.js`; `assertReminderAnswered`
in `server/services/money.js`), so it does not rest on the page that shows the reminder. A stake sent in that
time is refused as `REMINDER_DUE` and charges nothing. A round that is already open is not held: a move in it
goes ahead, a blackjack hand that has been dealt can still be doubled, and a bet can still be taken out of a
Crash round. A withdrawal is never held. On the page the reminder comes up the moment it is due, and a stake
refused for this reason brings it up as well. The reminder is then the whole message: no refusal is left on
the game or the slip behind it, and the slip keeps its selections. A reminder belongs to the session the player
is signed in on. It is timed from signing in, or from the last answer given in that session.

**Keyboard and screen readers.** Each result is read out once through one live region in the frame: what happened,
what came back, and the session's net position (`say` in `web/app/state.js`, wording in `web/app/say.js`).
Controls keep keyboard focus while they wait, and focus moves to the next control when a round opens or ends.
The Mines tiles, the Keno numbers and the roulette table are each one tab stop. Inside one, the arrow keys,
Home and End move between cells, following the grid as it is drawn at that width (`nextCell` in `web/app/grid.js`,
`useGridKeys` in `web/app/ui.js`). Moving never turns a tile, picks a number or places a chip: that takes Enter
or Space, one press at a time.

**Dialogs.** The bet slip on a phone, the question before a break or an exclusion, the limit prompt before a
first deposit and the reminder are dialogs (`Dialog` in `web/app/ui.js`, its key logic in `web/app/modal.js`).
While one is open it is the only part of the page that can be used: Tab and Shift+Tab go round its controls,
and the page behind is switched off for the pointer, the keyboard and screen readers. When it closes, the
keyboard goes back to the control it came from. The reminder arrives unasked, so it opens with the keyboard on
its title, where a key already on its way presses nothing, and it stays until one of its answers is pressed.
A key held down presses nothing in any dialog.

**Accounts and money.** Age gate, identity check before any deposit or bet, sessions, a ledger that records
every balance movement, deposits and withdrawals through a provider interface.

**Operator desk.** Books by product, a ledger-versus-balances reconciliation, players, flags, adjustments
with reasons, game settings, and an audit trail of every change.

## How it is put together

```
server/            Node + Express. One JSON call style: POST /api/<area>/<action>
  app.js             routes, sessions, security headers, live event stream
  core.js            wires the services together (tests build on this too)
  services/          accounts, money (ledger, limits, cashier), casino, crash, sports, operator
  providers/         the seams for licensed third parties (payments, identity, exclusion register)
  db/                schema.sql and a small adapter: embedded Postgres locally, real Postgres via DATABASE_URL
web/               the site. Plain ES modules, no build step
  shared/            game maths, fairness, rules, sports model: the same files run on the server and in the browser
  app/               pages and components
  local/engine.js    answers the server's calls inside the page, for the browser-only preview
  styles/ fonts/ vendor/
test/              node:test suites
tools/             preview server, static export, browser test driver, the pre-push check
```

### Money

All amounts are whole minor units. Only `ledger.post` changes a balance, always inside a transaction that
holds the player's row lock, and every movement is a ledger row naming the house account on the other side.
The operator desk checks that the ledger total equals the sum of player balances.

### Fairness

Per-player games use a committed server seed, a client seed the player controls, and a counter.
Results come from HMAC-SHA256 over those three (`web/shared/fair.js`). The server seed's hash is shown before
betting; retiring the pair reveals the seed. Crash is shared, so it uses a hash chain fixed in advance:
each round's seed hashes to the previous round's seed.

This makes results checkable by the player. It is not a substitute for testing by an approved test house.

### Return tables

Plinko, Keno and Wheel pay from tables. Each table is described by its shape in `web/shared/games.js` and fitted
by code so the theoretical return lands just under the target. Change the edge in the operator desk and the
tables refit. Tests assert that no table returns more than its target.

### Rules by jurisdiction

Everything regulator-specific sits in a profile in `web/shared/rules.js`. The `GB` profile encodes our reading of
the Gambling Commission's rules at the time of writing:

| Rule | Where it is enforced |
| --- | --- |
| At least five seconds from the start of one casino game to the next | `admit()` in `services/casino.js`, `placeBet()` in `services/crash.js` |
| No autoplay, nothing that speeds up a result, one game at a time | no such controls exist; open rounds block new games server-side |
| Each game needs its own press; a key or button held down does not start the next | `PaceButton` and `onePress` in `web/app/ui.js` |
| A return of the stake or less is not shown as a win | `Verdict` in `web/app/ui.js` |
| Session time and net position always visible | session strip in `web/app/shell.js` |
| Age and identity confirmed before deposit or play | `assertCanPlay()` in `services/money.js` |
| Limit prompt before the first deposit; decreases immediate; increases after 24 hours and confirmed | `services/money.js`, `planLimitChange()` in `rules.js` |
| Timed reminders, breaks up to six weeks, self-exclusion from six months | `services/money.js` |
| The default reminder interval is the shortest one on offer, and applies until the player chooses another | `reminderMinutes()` in `rules.js`. An account holds only the player's own choice (`reminder_minutes`, empty until made), so a default is never stored and cannot go stale |
| A reminder stays on screen until the player answers it | `RealityCheck` in `web/app/views/account.js`; `Dialog` in `web/app/ui.js` switches off the page behind it |
| No stake on a new game or a new bet while a reminder waits for its answer. A round already open can be finished, and a dealt blackjack hand doubled | `reminderHold()` in `rules.js`, asked by `assertReminderAnswered()` in `services/money.js` inside every new stake's transaction: `admit()` in `services/casino.js`, `placeBet()` in `services/crash.js`, `place()` in `services/sports.js`. Not asked by `act()`, by `cashOut()` in `services/crash.js`, or for a withdrawal |
| Withdrawals always open; no cancelling a withdrawal back into play | `cashier.withdraw()` |
| Net deposits over the review threshold flag the account | `cashier.deposit()` |
| Marketing off until chosen by channel and product | `limits.setMarketing()` |

Have your compliance lead confirm each value. To launch under another regulator, add a profile.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | empty | Postgres connection string. Empty uses the embedded engine |
| `DATA_DIR` | `./data/pg` | Where the embedded engine keeps its files. `memory` keeps nothing |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | empty | Creates the operator account at start-up if it does not exist |
| `BRAND_NAME` | `Counterfoil` | Name shown in the interface |
| `JURISDICTION` | `GB` | Which rules profile applies |
| `SESSION_HOURS` | `12` | Session lifetime |
| `NODE_ENV` | empty | `production` turns on secure cookies and HSTS |

To rename the brand, set `BRAND_NAME`, and change the title in `web/index.html` and the name in
`web/local/engine.js`. The split wordmark is drawn only for the name "Counterfoil".

## Deploying

The server is one Node process plus Postgres.

1. Create a Postgres database (Supabase works: use its connection string) and set `DATABASE_URL`.
   The schema is created at start-up.
2. Run `npm install --omit=dev && npm start` on any Node host, with `NODE_ENV=production` behind HTTPS.
3. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD`.

The browser-only preview is a static site: `npm run build:preview` and host `dist-preview/` anywhere,
GitHub Pages included.

Run a single server instance. The Crash round loop and the sports ticker live in the process; running
several copies needs a leader lock first.

## Before real money

Demo stand-ins, and what replaces each:

| Area | Now | Needed |
| --- | --- | --- |
| Licence | none; the footer says so | an operating licence, and a software licence if you supply the games |
| Payments | demo credits (`providers/index.js`) | a payment provider that accepts gambling merchants |
| Identity and age | a form that checks nothing | an identity-verification service, with references kept for audit |
| Self-exclusion register | always answers "not registered" | the national register check at registration and sign-in |
| Game outcomes | committed-seed HMAC | testing and certification by an approved test house |
| Sports data | simulated fixtures | a licensed data and odds feed, and trading controls |
| Financial checks | a flag on net deposits | the regulator's financial-vulnerability and risk checks |
| Anti-money-laundering | none | customer due diligence, monitoring, reporting |
| Customer interaction | limits and reminders only | monitoring for markers of harm, and acting on them |
| Terms, privacy, complaints | House rules page | full terms, privacy notice, complaints and dispute resolution |
| Security | sensible defaults | an independent security audit to the regulator's standard |

Not yet built: email verification, password reset, two-factor sign-in, cash-out on sports bets,
live-dealer or third-party game content, bonuses.

## Third-party code and fonts

- `web/vendor/htm-preact.js`: htm (Apache-2.0) bundled with Preact (MIT). Licences are beside the file.
- `web/fonts/`: Sora and Courier Prime, both under the SIL Open Font License. Licences are beside the files.
