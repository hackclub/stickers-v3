# Hack Club Stickers (v3)

The site for [stickers.hackclub.com](https://stickers.hackclub.com): make projects, get stickers. It covers the home page, a walkthrough for new people, three beginner guides, projects and shipping, reviewing, and a Slack bot that ticks off a checklist.

It runs on plain Node with SQLite. There are no packages to install and no build step.

## Run it

You need Node 22.13 or newer.

```bash
cp .env.example .env   # then fill it in
npm run dev
```

Then open http://localhost:5210. Run the tests with `npm test`. They use stand-ins for Slack, Auth, Hackatime and GitHub.

Run `npm run format` before you commit, so the code stays easy to read.

### Sign-in

Make an app in [Hack Club Auth](https://auth.hackclub.com) with the redirect URI `http://localhost:5210/auth/callback` (and the same path on the live site) and the scopes `openid profile email slack_id verification_status`. New people are sent through `/join/stickers`, which also makes their Slack account and adds them to the sticker channels.

### Slack bot

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, **From a manifest**, and paste `slack-manifest.json`.
2. Install it, and put the bot token in `SLACK_BOT_TOKEN`.

| Scope | Why |
| --- | --- |
| `channels:join` | To add itself to #welcome-to-hack-club |
| `channels:history` | To notice introductions there |
| `channels:read` | To count the public channels someone has joined |
| `chat:write` | To DM people when a step or a review is done |

The bot asks Slack for new messages every 15 seconds, so it needs no public URL. It stores who introduced themselves and when, but never the message.

### Slack tour

The practice Slack is the `stickers` program in [onboarding-eng](https://github.com/christianwell/onboarding-eng). To use a local copy, set `TOUR_URL=http://localhost:5173/program/stickers`.

### Rewards page

The sticker list comes from Airtable. Set `AIRTABLE_PAT` (it only needs `data.records:read`), `AIRTABLE_BASE_ID` and `AIRTABLE_STICKER_DB_TABLE_ID`. The server checks for changes at most every 10 minutes, when someone opens the page, and keeps its own copy of the list and the pictures in the data folder. Rows need a name and a picture; rows marked "Not a sticker" are left out. Without Airtable, the page shows the stickers in `stickers/`.

#### Sticker API

`GET /api/stickers` returns the public sticker list as JSON. It needs no login or API key. Add `?sticker=Trail` to match part of a sticker name, ignoring case. The response keeps the same shape; no matches return an empty `stickers` array.

```js
const response = await fetch('/api/stickers');
if (!response.ok) throw new Error('Could not load stickers');
const { stickers } = await response.json();
```

Each sticker has an `id`, `name`, `artist`, `event`, `link`, `sheet`, `shiny` and `src`. `artist`, `event` and `link` can be `null`. `added` is included for Airtable data and may be missing in the bundled fallback. `src` is a path on the Stickers site: Airtable images use `/art/`, and bundled images use `/stickers/`.

The API refreshes its Airtable copy at most every 10 minutes. If Airtable is unavailable, it uses the last saved copy, then the bundled list. Browser requests from another website need cross-origin access, which this server does not currently enable; server-side requests can still read the public endpoint.

The other items, like the soldering iron, are in `rewards.json`. Set `tokens` to a number to show a price.

### Reviewing

People listed in `REVIEWER_SLACK_IDS` get a **review** link in the header. They choose the hours and tokens for each project. Nobody can review their own project, except on localhost.

### Admin

Set `ADMIN_SLACK_IDS` to a comma-separated list of Slack member IDs. It defaults to nobody. Add someone to both lists if they also review projects.

Admins can search projects and people, ban them from Stickers and restore access at `/admin.html`. Makers see the ban reason on their dashboard. The action history and restore reasons are private to admins. Bans pause submissions and reviews. Restoring access keeps the project status and earned tokens.

## Hosting

Run `npm start` behind HTTPS, with `BASE_URL` set to the public address. Everything that needs backing up is in `DATA_DIR`: the database and screenshots. Run one copy at a time, because the database is a local file.

## Link preview

`og.png` is the picture shown when someone shares the site. The `og:image` tag points at the copy on `main` in this repo, so it works wherever the site is hosted.

## What's where

| Path | What it is |
| --- | --- |
| `index.html`, `style.css` | The home page. `style.css` also has the fonts, colours and header for every page |
| `site.js`, `pages.css` | Shared by all the other pages |
| `start.html` | The walkthrough |
| `checklist.js` | The checklist, on the walkthrough and dashboard |
| `dashboard.html`, `project.html`, `review.html`, `admin.html` | Your projects, the project form, and the reviewer and admin pages |
| `guides/` | The guides. `*.part` files are sections they share, and `code/` has the code they show |
| `doodles/` | Orpheus drawings, with credits |
| `server/` | The backend: `app.js` (pages and API), `slack.js` (the bot), `checklist.js`, `hackatime.js`, `db.js` |
| `404.html` | The custom not-found page |
| `404.js` | The not-found page's moving background, and the 404 letters you can pick up |
| `artists.js` | Links for the sticker artists credited at the bottom of the home page |
| `main.js` | The laptop turn and the mailer animation. Loads the two files below when they are needed |
| `peel.js` | Sticker peeling and the draggable title letters. Desktop only, loaded the first time the mouse moves |
| `shaders.js` | The page-curl shader, from [peeling-demo](https://github.com/EDRipper/peeling-demo) |
| `globe.js` | The globe and its flight from Vermont. Loaded as you scroll towards it |
| `stickers/` | Small copies of catalog stickers, with names and artists in `manifest.json` |
| `baked/` | Pre-rendered images: laptop frames, sticker piles, background dots and the globe mesh |
| `bake.html` | Dev tool that makes everything in `baked/` except `globe.bin` |
| `tools/` | Globe generator and its map data |
| `vendor/` | three.js, used only by `bake.html` |

The live site does not need `bake.html`, `tools/` or `vendor/`.

## Change the baked art

1. Edit `bake.html`.
2. Open `/bake.html` on your local server and press the button.
3. Move the downloads into `baked/`.

To rebuild the globe (needs Python and Pillow):

```bash
cd tools
python make_globe.py ../baked/globe.bin
```

## Visitor location

When a visitor gets near the globe, their browser asks [geojs.io](https://www.geojs.io) for their rough location. That service sees their IP address. The page rounds the result to the nearest degree and does not store it. Visitors in the US see their state, and anyone within about 500 km of Vermont gets a lap of the world instead of a tiny hop. If the lookup fails, the globe picks a random city. See `locate()` in `globe.js`.

## Credits and licences

The code is [MIT licensed](LICENSE). That does not cover the artwork, slide or fonts listed here, which keep their own terms.

- Sticker art belongs to its artists. Many are credited in `stickers/manifest.json`.
- The mailer animation is adapted from `EnvelopeAnimation.svelte` in [hackclub/stickers](https://github.com/hackclub/stickers). The envelope art is from [hackclub/beest](https://github.com/hackclub/beest).
- The laptop slide is from a Hack Club workshop deck listed on [guides.hackclub.com](https://guides.hackclub.com).
- Map data is from [Natural Earth](https://www.naturalearthdata.com) (public domain).
- three.js is MIT licensed (`vendor/LICENSE`).
- Working Man Sans (`fonts/wm.woff2`) is a licensed commercial font. It is not free to reuse from this repo.
