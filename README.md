# Hack Club Stickers (v3)

A new home page for [stickers.hackclub.com](https://stickers.hackclub.com). It is a plain static site: no framework, no build step and no backend.

It covers the home page only. The catalog link and RSVP form go to the existing live pages. The app itself lives in [hackclub/stickers](https://github.com/hackclub/stickers).

## Run it

Any static file server works. Opening `index.html` directly does not, because the page loads modules and JSON.

```bash
python -m http.server 5210
```

Then open http://localhost:5210.

## Add the header video

Put the YouTube video ID in `data-youtube=""` in `index.html`.

## Sign-up links and link preview

- The header form and the "Sign up" box both send the email to the RSVP form. Change both in `index.html` when sign-ups open.
- `og.png` is the picture shown when someone shares the site. The `og:image` tag points at the copy on `main` in this repo, so it works wherever the site is hosted.

## What's where

| Path | What it is |
| --- | --- |
| `index.html`, `style.css` | The page |
| `main.js` | The laptop turn and the mailer animation. Loads the two files below when they are needed |
| `peel.js` | Sticker peeling and the draggable title letters. Desktop only, loaded the first time the mouse moves |
| `shaders.js` | The page-curl shader, from [peeling-demo](https://github.com/EDRipper/peeling-demo) |
| `globe.js` | The globe and its flight from Vermont. Loaded as you scroll towards it |
| `stickers/` | Small copies of catalog stickers, with names and artists in `manifest.json` |
| `baked/` | Pre-rendered images: laptop frames, sticker piles, background dots and the globe mesh |
| `bake.html` | Dev tool that makes everything in `baked/` except `globe.bin` |
| `tools/` | Globe generator and its map data, plus the font used for the chalk label |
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
- three.js is MIT licensed (`vendor/LICENSE`). Gochi Hand is under the SIL Open Font License (`tools/GochiHand-OFL.txt`).
- Working Man Sans (`fonts/wm.woff2`) is a licensed commercial font. It is not free to reuse from this repo.
