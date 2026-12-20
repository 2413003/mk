# Working on Counterfoil

Counterfoil is an original casino and sportsbook platform on demo credits. Read `README.md` for the layout
and `IMPROVEMENTS.md` for the standing rules, the backlog and the log.

## Where it lives

- Branch `counterfoil` of `2413003/mk`. Work only on this branch.
- `main` of the same repository is a different project: the public MK Beta website, served by GitHub Pages.
  Never change `main`, never merge this branch into it, and never link this project from it. Its README does
  not apply here.
- Nothing here is deployed or published. `npm run publish:site` would copy the browser-only preview into a
  `counterfoil/` folder on `main`. Do not run it unless Galen has asked for that in the conversation you are
  working in. A scheduled run never runs it unless its own prompt tells it to.

## Before every push

```bash
npm ci
npm run check     # test suites, then a browser run-through at phone and desktop sizes
```

`npm run check` must end with `CHECK PASSED`. With no Chrome installed, `SKIP_BROWSER=1 npm run check`
runs the tests alone; say so when you report.

## Conventions

- Money is whole minor units. Only `ledger.post` changes a balance, inside a transaction holding the player's row lock.
- Game maths, fairness, rules and the sports model live in `web/shared/` and run unchanged on the server and
  in the browser. A new or changed game needs a return test in `test/shared.test.js`.
- Every call in `server/app.js` has a twin in `web/local/engine.js`, which answers it for the browser-only
  preview. Change both together, and keep their replies the same shape.
- Regulator-specific values belong in the profile in `web/shared/rules.js`, not scattered through the code.
- The site is plain ES modules with no build step. Page addresses are plain `#names` with no slashes.
- Words on the site are plain, specific and in sentence case. A return of the stake or less is never called a win.
- Design: indigo ink on pale paper, pink counterfoil slips, hairlines instead of shadows. Keep to the tokens at
  the top of `web/styles/app.css`. Check both themes and a phone-width screen.
- The run-through must not depend on luck. The sports board and Crash keep playing while it works: a goal
  pauses prices, a match ends, a round runs long. In `tools/shots.js`, pick prices with `pickQuiet` (matches
  that have not started) and place with `placeBet`; to check a state the feed reaches by chance, set it
  (`pausePrices`, `remindNow`) instead of waiting for it.
- A reminder that is due holds every new stake, on the server and in the preview engine. A test that winds
  the clock on by a quarter of an hour or more has its player answer the reminder (`limits.acknowledge`)
  before staking again. The run-through makes one due with `remindNow`, which tells the engine as well as the page.
- Record every change in the Log in `IMPROVEMENTS.md` and tick its backlog item.
