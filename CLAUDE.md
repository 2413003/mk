# Working on Counterfoil

Counterfoil is an original casino and sportsbook platform on demo credits. Read `README.md` for the layout
and `IMPROVEMENTS.md` for the standing rules, the backlog and the log.

## Where it lives

- Branch `counterfoil` of `2413003/mk`. Work only on this branch.
- `main` of the same repository is a different project: the public MK Beta website, served by GitHub Pages.
  Its README does not apply here. Never merge this branch into it, and never link this project from it, from
  its sitemap or from any MK page.
- The website: the browser-only preview is published at https://2413003.github.io/mk/counterfoil/ (Galen asked
  for this on 19 Dec 2026). It is the `counterfoil/` folder on `main`. Change that folder only by running
  `npm run publish:site "what changed"` from this branch. Never edit anything else on `main` and never check
  `main` out here: the script works in a throwaway worktree and stops if any other path would change.
- Only the browser-only preview is published. The server is not deployed anywhere.

## Before every push

```bash
npm ci
npm run check     # test suites, then a browser run-through at phone and desktop sizes
```

`npm run check` must end with `CHECK PASSED`. With no Chrome installed, `SKIP_BROWSER=1 npm run check`
runs the tests alone; say so when you report.

After a push that changed `web/` or `preview/`, run `npm run publish:site "what changed"` so the website
shows it.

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
- Record every change in the Log in `IMPROVEMENTS.md` and tick its backlog item.
