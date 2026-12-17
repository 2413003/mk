# mk

MK Beta and every new MK service site. Plain HTML, CSS and JavaScript. No build step.
Published by GitHub Pages from `main` at https://2413003.github.io/mk/.

## MK Beta

MK Beta is the public home of every new MK service: residents try a service here before it opens to everyone, and tell
us what to change. Every new service is built in this repo, listed on the MK Beta page and reached from it
(Galen, 16 Dec 2026).

## What is here

- `index.html`: the MK Beta page, the front page of the site (also called the hub page). It lists the services in beta,
  takes people who want to join MK Beta, and takes feedback. It is laid out like a product landing page (Galen,
  16 Dec 2026: "like an Apple or Google landing page", in Sora); its own styles are in `assets/css/beta.css`.
- `config.js`: MK Beta's own settings: where joins and feedback are sent.
- `<short-name>/`: one folder per service site (`index.html` for the words, `config.js` for dates, prices and sign-ups).
- `assets/`: the shared design, font and scripts every page uses.
- `_template/`: the starting point for a new site. Not published, because its name starts with an underscore.

## Add a service

1. Copy `_template/` to `<short-name>/`.
2. Replace every `REPLACE` in its two files and set its accent colour. No `REPLACE` may remain.
3. Add its tile to the top of the "In beta now" list in `index.html`, marked `Starting soon`: copy the first tile and
   change its link, its two colours (the `--blue` and `--blue-deep` of the service's own page), its name and its one
   line. Add the service to `sitemap.xml`.

A new site only takes sign-ups: it says the first sessions are being planned and shows no price, date or venue.

Its page already has the MK Beta tag above the headline, a link back to MK Beta and Feedback links. Keep them. The
Feedback links find the service by its folder name. On the MK Beta page, the nine dots under the headline and the
feedback form's "Which service?" choices are read from the tiles, so nothing else there needs editing.

## A service's status on the MK Beta page

- `<em>Starting soon</em>`: it takes names; no date, place or price is agreed.
- `<em class="on">Open now</em>`: sessions are set in its `config.js` and people can come.
- Left beta: it has a repeatable sales path with measured results. Remove its tile, add a row for it to the "More from
  MK" list (a row has one colour), and take the MK Beta tag and the "What does beta mean?" question off its page.
- Paused or stopped: say so on its page and remove its tile.

## Open a service for booking

Edit that service's `config.js`. Add a session and the site switches to a live list of dates. Add a price and it shows.
Then change the status on its tile to `Open now`.

## Joins and feedback

The two forms on the MK Beta page, like every sign-up form, write an email to the MK contact address for the person to
send. Set `signupUrl` in a `config.js` and that page's forms post there instead, as JSON: `service`, `kind` (`signup`,
`join`, `feedback` or `question`), `email` and `message`.

If a post fails, or has had no answer after 20 seconds, the form says so and offers two ways to send the same message to
the MK contact address: a link that opens the person's email app with everything filled in, and a copy button. The send
button comes back too, so they can try again. If they change an answer, the message goes until the next try, so the link
and the copy button never carry out-of-date answers. So when a form address is down, or a Supabase project has been
paused, the person still has a way to send their sign-up.

## The question after a sign-up

Once a sign-up or a join has posted, the form asks one thing: "What nearly stopped you?" One tap posts the answer to the
same `signupUrl` as `kind` `question`: `message` holds the question and the answer, and `email` is empty, so it carries
no name and no email address. Nothing can be posted while `signupUrl` is blank, so the question does not show until it
is set. It does not follow the feedback form.

The answers offered are in `assets/js/site.js`: one set for a service with no dates yet, one for a service with sessions
in its `config.js`, and one for joining MK Beta. A form can set its own with `data-question="First|Second|Third"`, or
ask nothing with `data-question="off"`. Count the answers by `service` to see what holds people back.

## Keep

Do not add a `.nojekyll` file: it would publish `_template/`.
