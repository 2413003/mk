# mk

The MK hub and every new MK service site. Plain HTML, CSS and JavaScript. No build step.
Published by GitHub Pages from `main` at https://2413003.github.io/mk/.

## What is here

- `index.html`: the hub page. One link per MK service.
- `<short-name>/`: one folder per service site (`index.html` for the words, `config.js` for dates, prices and sign-ups).
- `assets/`: the shared design, font and scripts every site uses.
- `_template/`: the starting point for a new site. Not published, because its name starts with an underscore.

## Add a service

1. Copy `_template/` to `<short-name>/`.
2. Replace every `REPLACE` in its two files and set its accent colour. No `REPLACE` may remain.
3. Add it to `index.html` and `sitemap.xml`.

A new site only takes sign-ups: it says the first sessions are being planned and shows no price, date or venue.

## Open a service for booking

Edit that service's `config.js`. Add a session and the site switches to a live list of dates. Add a price and it shows.

## Keep

Do not add a `.nojekyll` file: it would publish `_template/`.
