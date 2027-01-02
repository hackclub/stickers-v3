import { api, el } from './site.js';

const $ = (q) => document.querySelector(q);
const mobile = matchMedia('(max-width: 760px)');

// ---------- things to get you started: edit rewards.json ----------
fetch('/rewards.json')
  .then((r) => r.json())
  .then((items) => {
    $('#kit').append(
      ...items.map((i) =>
        el(
          'li.sheet',
          {},
          el('img', { src: `/stickers/${i.art}.webp`, alt: '' }),
          el('h3', {}, i.name),
          el('p', {}, i.text),
          el('p.price', {}, i.tokens === null ? 'Token price coming soon' : `${i.tokens} tokens`)
        )
      )
    );
  })
  .catch(() => {
    $('#kit').replaceWith(
      el('p.problem', {}, "We couldn't load these. Refresh the page to try again.")
    );
  })
  .finally(() => {
    if ($('#stickers:target')) $('#stickers').scrollIntoView({ behavior: 'instant' });
  });

// ---------- stickers, from Airtable by way of our server ----------
const search = $('#search'),
  events = $('#event'),
  count = $('#count'),
  wall = $('#wall'),
  retry = $('#retry'),
  more = $('#more');
const batchSize = () => (mobile.matches ? 24 : 60);
let stickers = [],
  matches = [];

function card(s) {
  const event =
    s.event &&
    (s.link
      ? el('a', { href: s.link, target: '_blank', rel: 'noopener noreferrer' }, s.event)
      : s.event);
  const node = el(
    'li',
    {},
    el('img', {
      loading: 'lazy',
      decoding: 'async',
      width: 180,
      height: 150,
      alt: '',
      src: s.src,
      onerror: () => {
        node.classList.add('no-art');
      },
    }),
    el('strong', {}, s.name),
    s.artist && el('span', {}, `by ${s.artist}`),
    event && el('span', {}, event),
    (s.shiny || s.sheet) &&
      el('span.kinds', {}, s.shiny && el('b', {}, 'Shiny'), s.sheet && el('b', {}, 'Sheet'))
  );
  return node;
}
function filter(limit = batchSize()) {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  matches = stickers.filter(
    (s) => (!events.value || s.event === events.value) && words.every((w) => s.words.includes(w))
  );
  wall.replaceChildren();
  more.parentElement.hidden = !matches.length;
  loadMore(limit);
}
function loadMore(limit) {
  const start = wall.childElementCount;
  const batch = matches.slice(start, start + limit);
  wall.append(...batch.map((s) => (s.node ??= card(s))));
  const shown = wall.childElementCount;
  const total = matches.length;
  more.hidden = shown === total;
  count.textContent = total
    ? `${shown < total ? `${shown} of ` : ''}${total} ${total === 1 ? 'sticker' : 'stickers'}`
    : 'No stickers match that. Try another word.';
  try {
    sessionStorage.setItem(
      'catalog',
      JSON.stringify({ q: search.value, event: events.value, shown })
    );
  } catch {
    // Browsing still works when storage is blocked.
  }
}
async function loadCatalog() {
  retry.disabled = true;
  count.textContent = 'Getting the stickers...';
  try {
    const result = await api('stickers');
    if (!Array.isArray(result.stickers)) throw new Error("We couldn't load the sticker catalog.");
    if (!result.stickers.length) {
      count.textContent = 'There are no stickers in the catalog yet.';
      return;
    }
    stickers = result.stickers.map((s) => ({
      ...s,
      words: [s.name, s.artist, s.event, s.shiny && 'shiny', s.sheet && 'sheet']
        .filter(Boolean)
        .join(' ')
        .toLowerCase(),
    }));
    events.append(
      ...[...new Set(stickers.map((s) => s.event).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b))
        .map((e) => el('option', { value: e }, e))
    );
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem('catalog'));
    } catch {
      // Start fresh if the saved search is unavailable.
    }
    search.value = saved?.q || '';
    events.value = saved?.event || '';
    if (events.selectedIndex < 0) {
      events.selectedIndex = 0;
      saved = null;
    }
    search.disabled = events.disabled = false;
    filter(Number.isSafeInteger(saved?.shown) && saved.shown > 0 ? saved.shown : batchSize());
    if (!retry.hidden) search.focus();
  } catch (e) {
    count.textContent = e.message;
  } finally {
    retry.hidden = !search.disabled;
    retry.disabled = false;
  }
}

search.oninput = () => filter();
events.onchange = () => filter();
retry.onclick = loadCatalog;
more.onclick = (e) => {
  const first = wall.childElementCount;
  loadMore(batchSize());
  if (e.detail === 0 || more.hidden) {
    const card = wall.children[first];
    card.tabIndex = -1;
    card.focus();
  }
};
loadCatalog();
