# mk

MK Beta and every new MK service site. Plain HTML, CSS and JavaScript. No build step.
Published by GitHub Pages from `main` at https://2413003.github.io/mk/.

## MK Beta

MK Beta is the public home of every new MK service: residents try a service here before it opens to everyone, and tell
us what to change. Every new service is built in this repo, listed on the MK Beta page and reached from it
(Galen, 16 Dec 2026).

## What is here

- `index.html`: the MK Beta page, the front page of the site (also called the hub page). It lists the services in beta,
  takes people who want to join MK Beta, and takes feedback.
- `config.js`: MK Beta's own settings: where joins and feedback are sent.
- `<short-name>/`: one folder per service site (`index.html` for the words, `config.js` for dates, prices and sign-ups).
- `assets/`: the shared design, font and scripts every page uses.
- `_template/`: the starting point for a new site. Not published, because its name starts with an underscore.

## Add a service

1. Copy `_template/` to `<short-name>/`.
2. Replace every `REPLACE` in its two files and set its accent colour. No `REPLACE` may remain.
3. Add it to the top of the "In beta now" list in `index.html`, marked `Starting soon`, and to `sitemap.xml`.

A new site only takes sign-ups: it says the first sessions are being planned and shows no price, date or venue.

Its page already has the MK Beta tag above the headline, a link back to MK Beta and Feedback links. Keep them. The
Feedback links find the service by its folder name, and the feedback form reads its "Which service?" choices from the
"In beta now" list, so neither needs editing.

## A service's status on the MK Beta page

- `<em>Starting soon</em>`: it takes names; no date, place or price is agreed.
- `<em class="on">Open now</em>`: sessions are set in its `config.js` and people can come.
- Left beta: it has a repeatable sales path with measured results. Move its line to the "More from MK" list and take
  the MK Beta tag and the "What does beta mean?" question off its page.
- Paused or stopped: say so on its page and remove its line from the list.

## Open a service for booking

Edit that service's `config.js`. Add a session and the site switches to a live list of dates. Add a price and it shows.
Then change its status on the MK Beta page to `Open now`.

## Joins and feedback

The two forms on the MK Beta page, like every sign-up form, write an email to the MK contact address for the person to
send. Set `signupUrl` in a `config.js` and that page's forms post there instead, as JSON: `service`, `kind` (`signup`,
`join` or `feedback`), `email` and `message`.

## Keep

Do not add a `.nojekyll` file: it would publish `_template/`.
