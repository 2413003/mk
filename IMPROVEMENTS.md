# Improvements

The running record of what has been improved and what is next. An hourly scheduled task reads this file,
does the first backlog item it can finish, and writes the result here. People can edit it too: reorder the
backlog, add items, or strike ones you do not want.

## Standing rules

These hold for every change, whoever makes it.

1. **Demo credits only.** No payment processing, no card, bank or crypto details, nothing that moves real money.
   `demo` stays `true`, `licence` stays `null`, and the "Demo build" notices stay on the site.
2. **Published in one place only.** The code lives on the `counterfoil` branch. The browser-only preview is
   published at https://2413003.github.io/mk/counterfoil/ by `npm run publish:site`, which replaces the
   `counterfoil/` folder on `main` and nothing else. `main` is otherwise a different project (the MK Beta
   website) and is never changed from here. Counterfoil is not linked from any MK site, not in a sitemap and
   not promoted. The server is not deployed.
3. **Original.** Nothing is copied from, or made to resemble, any real gambling operator or other company:
   no names, logos, colour schemes, layouts, artwork, wording or prize tables. Fixtures stay invented.
4. **Player protection only gets stronger.** Never weaken pacing, limits, cooling-off periods, breaks,
   self-exclusion, the age and identity gate, reminders or the session display. Never add autoplay, faster
   play, bonuses, free bets, loyalty or VIP schemes, winner feeds, invented activity, near-miss effects,
   celebration of a return of the stake or less, or anything aimed at children.
5. **Checked before it is pushed.** `npm run check` passes, and new behaviour has a test.

## Backlog

Do the first unticked item that fits in one sitting. Split anything larger. Add new items at the place their
priority deserves: faults first, then player protection, security, accessibility, then product depth.

- [ ] Keyboard and screen-reader pass on the game stages: arrow-key movement in the Mines, Keno and Roulette grids, results announced once through a live region, focus returned to the action button after a result.
- [ ] Dialogs trap focus while open and return it to the control that opened them.
- [ ] Session time limit: the player sets a maximum session length; at the limit, play stops until they sign in again. Server rule plus preview engine plus tests.
- [ ] Monthly activity statement on the Cashier page: deposits, withdrawals, staked, returned and net by product for a chosen month.
- [ ] Sign-in protection: lock an account for a period after repeated wrong passwords, record it in the audit trail, show it on the operator desk.
- [ ] Password reset and email verification behind a mail provider interface in `server/providers`, with a stand-in that writes the message to the server log. No real sending.
- [ ] Two-step sign-in with time-based codes (authenticator app), optional per account.
- [ ] Remove `'unsafe-inline'` from the style policy: move the remaining inline `style` attributes into classes.
- [ ] Operator desk: filters and date ranges on Bets and Ledger; player notes; a customer-interaction log.
- [ ] Operator desk: a markers-of-harm view (long sessions, rising stakes, repeated limit increases, deposits declined by limits) built from data already recorded.
- [ ] Sportsbook: a search box and a "starting soon" view; remember the open market panel per event.
- [ ] Sportsbook: more markets per sport from the existing models (football double chance and correct score; tennis set betting; basketball quarter winner), each with settlement tests.
- [ ] Sportsbook: cash out an open single at a price worked out from the live model, with tests that it never pays more than the fair value.
- [ ] New original casino game: Baccarat (punto banco) with the standard drawing rules and its natural returns, a round engine in `web/shared/games.js`, a page, and a return test.
- [ ] New original casino game: Video poker (jacks or better) with a pay table fitted by the same code that fits the other tables, hold-and-draw round engine, page, and return test.
- [ ] Live stream resilience: reconnect with back-off, a visible "reconnecting" state, and a re-sync of balance and open bets on return.
- [ ] A leader lock so the Crash loop and sports ticker run on one instance when several are started.
- [ ] API reference in `docs/api.md`, generated from the call table in `server/app.js`.
- [ ] Light and dark theme switch on the Account page, remembered on the device.

## Log

Newest first. One line per change: date and time (London), what changed, commit.

- 19 Dec 2026, 18:55. Published the browser-only preview as a website at https://2413003.github.io/mk/counterfoil/ (`npm run publish:site`). The preview now asks the visitor's age before it opens, and the page asks search engines not to list it.
- 19 Dec 2026, 14:40. First version: ten games, sportsbook, counterfoils and fairness checker, limits and breaks, cashier, operator desk, browser-only preview, 32 tests.
