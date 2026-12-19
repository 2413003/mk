# Improvements

The running record of what has been improved and what is next. An hourly scheduled task reads this file,
does the first backlog item it can finish, and writes the result here. People can edit it too: reorder the
backlog, add items, or strike ones you do not want.

## Standing rules

These hold for every change, whoever makes it.

1. **Demo credits only.** No payment processing, no card, bank or crypto details, nothing that moves real money.
   `demo` stays `true`, `licence` stays `null`, and the "Demo build" notices stay on the site.
2. **Not deployed.** This code lives on the `counterfoil` branch. It is not published, not linked from any MK
   site, and not promoted. The `main` branch is a different project (the MK Beta website) and is never changed
   from here. `npm run publish:site` exists to copy the browser-only preview into a `counterfoil/` folder on
   `main`; it waits for Galen's go-ahead, and no scheduled run uses it until its prompt says so.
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

- [x] Keyboard and screen-reader pass on the game stages, part 1: results announced once through a live region, focus kept on the control that was pressed and moved to the next one when a round opens or ends.
- [x] Keyboard and screen-reader pass on the game stages, part 2: arrow-key movement in the Mines, Keno and Roulette grids (one tab stop per grid, arrows follow the layout on screen, Home and End), with run-through checks.
- [x] Dialogs trap focus while open and return it to the control that opened them.
- [ ] Reminders: make the default interval the shortest one on offer. Today the default is 60 minutes and the shortest is 15. Gambling Commission RTS 13B guidance (last updated 21 January 2025, read 19 Dec 2026) says that if a default is offered it must be set at the minimum. Not legal advice. Profile value in `web/shared/rules.js`, the server default, the preview engine, tests.
- [ ] Reminders hold play on the server: while a reminder is due and unanswered, no stake on a new game or bet is accepted, in the server and in the preview engine alike. A round already open can still be finished (a blackjack hand may be doubled or split). Today only the page holds play. The same RTS 13B guidance says a player cannot commit further funds to a new game until the reality check is acknowledged, with that exception for a game in progress. Not legal advice. Server rule plus preview engine plus tests.
- [ ] The reminder offers the player's history and a way out: a link to My bets, and "Leave this game" in the preview, where there is no signing out. The same RTS 13B guidance says a reality check should link to account history and offer leaving the session or logging out. Not legal advice.
- [ ] Session time limit: the player sets a maximum session length; at the limit, play stops until they sign in again. Server rule plus preview engine plus tests.
- [ ] Monthly activity statement on the Cashier page: deposits, withdrawals, staked, returned and net by product for a chosen month.
- [ ] Sign-in protection: lock an account for a period after repeated wrong passwords, record it in the audit trail, show it on the operator desk.
- [ ] Password reset and email verification behind a mail provider interface in `server/providers`, with a stand-in that writes the message to the server log. No real sending.
- [ ] Two-step sign-in with time-based codes (authenticator app), optional per account.
- [ ] Remove `'unsafe-inline'` from the style policy: move the remaining inline `style` attributes into classes.
- [ ] Changing page moves the keyboard to the new page's heading and says the page's name. Today focus stays on the link that was pressed, or is dropped when that control goes (after "See my bets" in the slip, or when an exclusion signs the player out).
- [ ] Phone widths: the action button is shown above the stake field but comes after it in the tab and reading order. Make the order on screen and the focus order agree.
- [ ] Crash for screen readers: say when a round the player has a bet on takes off and where it stops, while the countdown and the climbing multiplier stay silent.
- [ ] Sportsbook and bet slip for screen readers: bet acceptance, price moves and settlement read out through the frame's live region, and focus kept on the price that was pressed. In the slip dialog the keyboard now falls back to the dialog's title when "Place bet" is switched off while the bet is sent: send it to the result instead ("Bet placed", or the price that moved).
- [ ] Game grids for screen readers: give the Mines, Keno and roulette grids row and column positions (grid, row and gridcell roles, with rows that match what is drawn at each width), checked against the browser's accessibility tree in the run-through. Today each is a named group of buttons with one tab stop.
- [ ] Roulette on a phone: a chip's amount touches a two-digit number in its cell, and a longer amount such as 0.50 covers part of it. Keep the number and the amount both readable at 390 pixels wide.
- [ ] Operator desk: filters and date ranges on Bets and Ledger; player notes; a customer-interaction log.
- [ ] Operator desk: a markers-of-harm view (long sessions, rising stakes, repeated limit increases, deposits declined by limits) built from data already recorded.
- [ ] Sportsbook: a search box and a "starting soon" view; remember the open market panel per event.
- [ ] Sportsbook: more markets per sport from the existing models (football double chance and correct score; tennis set betting; basketball quarter winner), each with settlement tests.
- [ ] Sportsbook: cash out an open single at a price worked out from the live model, with tests that it never pays more than the fair value.
- [ ] New original casino game: Baccarat (punto banco) with the standard drawing rules and its natural returns, a round engine in `web/shared/games.js`, a page, and a return test.
- [ ] New original casino game: Video poker (jacks or better) with a pay table fitted by the same code that fits the other tables, hold-and-draw round engine, page, and return test.
- [ ] Live stream resilience: reconnect with back-off, a visible "reconnecting" state, and a re-sync of balance and open bets on return.
- [ ] A leader lock so the Crash loop and sports ticker run on one instance when several are started.
- [ ] The server-mode run-through (`node tools/shots.js <url> <dir> server`) reports two things that are not faults: the refusal that asks for a limit before a first deposit, and the live stream being reopened at sign-in. Make it run clean, then run it in `npm run check` against a server with `DATA_DIR=memory`, so server-only screens such as the limit prompt are checked on every push.
- [ ] API reference in `docs/api.md`, generated from the call table in `server/app.js`.
- [ ] Light and dark theme switch on the Account page, remembered on the device.

## Log

Newest first. One line per change: date and time (London), what changed, commit.

- 19 Dec 2026, 21:25. Dialogs keep the keyboard. The bet slip on a phone, the question before a break or an exclusion, the limit prompt before a first deposit and the reminder now behave as one kind of dialog. While one is open, Tab and Shift+Tab go round its controls and never leave, and the page behind is switched off for the pointer, the keyboard and screen readers (messages and spoken lines stay on). When it closes, the keyboard goes back to the control it came from. The reminder arrives unasked, so it opens with the keyboard on its title: a key already on its way presses nothing, Escape and a press on the dimmed page leave it up, and no game can be started behind it from the keyboard, which was possible before. A key held down presses nothing in a dialog, so holding Enter on "24 hours" cannot also start the break. The reminder can sit over the bet slip; the slip gets the keyboard back afterwards. Each dialog is named by its own title, and the break question, the limit prompt and the reminder are described by their first line. The slip closes when the page changes. A fault met on the way is fixed too: when a Mines round ended on a mine, the keyboard was dropped instead of moving to Start a round, and the run-through failed whenever its first tile was a mine. Read on 19 Dec 2026: W3C ARIA Authoring Practices, the modal dialog pattern; W3C Understanding WCAG 2.2, 2.4.3 Focus Order (updated 16 November 2026); MDN on the `inert` attribute; Gambling Commission RTS 13 (last updated 21 January 2025), where requirement 13B says the customer must acknowledge the reality check for it to be removed from the screen. Not legal advice. 35 tests, plus dialog checks in the run-through at phone and desk widths and in the dark theme. The limit prompt shows only with the server, so it was checked once by hand against a server with an in-memory database.
- 19 Dec 2026, 20:09. Keyboard on the game stages, part 2. The Mines tiles, the Keno numbers and the roulette table are each one tab stop: Tab reaches the cell last used, and Tab again leaves. Inside, the arrow keys follow the grid as it is drawn at that width (the roulette numbers are six across on a phone and twelve on a desk), Home and End go to the ends of a row, and with Ctrl to the first and last cell. Moving only moves: nothing is turned, picked or staked until Enter or Space, one press at a time. A line saying which keys work shows under a grid while it has keyboard focus, and whatever takes focus is scrolled clear of the top bar and the phone tabs. Read on 19 Dec 2026: W3C ARIA Authoring Practices, the grid pattern and Developing a Keyboard Interface; Gambling Commission RTS 14 (last updated 12 January 2026), whose guidance says a player should commit to each game cycle individually, and which says nothing on keyboard use. Not legal advice. 34 tests, plus keyboard checks in the run-through at phone and desk widths and in the dark theme.
- 19 Dec 2026, 19:20. Keyboard and screen readers on the game stages, part 1. Each result is read out once through one live region: what happened, what came back and the session net. The session strip and the pause countdown no longer speak every second. Controls keep focus while they wait, and focus moves on when a round opens or ends. Each game needs its own press, begun once the button is ready: a held key is ignored. The run-through no longer fails when its Mines round hits a mine or a long Crash round is in flight. Read on 19 Dec 2026: Gambling Commission RTS 8A and RTS 14G with its guidance; W3C WCAG 4.1.3 and the ARIA keyboard practices. Not legal advice. 33 tests, plus keyboard checks in the run-through.
- 19 Dec 2026, 18:55. The preview asks the visitor's age before it opens, and the page asks search engines not to list it. Added `npm run publish:site` for GitHub Pages; not run yet, it waits for Galen's go-ahead.
- 19 Dec 2026, 14:40. First version: ten games, sportsbook, counterfoils and fairness checker, limits and breaks, cashier, operator desk, browser-only preview, 32 tests.
