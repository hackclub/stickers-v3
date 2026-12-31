// The reviewers' queue, oldest first.
import { api, day, el, hours, me } from './site.js';

const $ = (q) => document.querySelector(q);
const AI = { none: 'None', some: 'Some of it', most: 'Most of it' };
let left = 0,
  shown = 0,
  cursor = null,
  rate = null,
  loading = false;
const say = () => {
  $('#count').textContent = !left
    ? 'Nothing is waiting. Nice work!'
    : shown < left
      ? `Showing ${shown} of ${left} waiting projects, oldest first.`
      : `${left} ${left === 1 ? 'project is' : 'projects are'} waiting, oldest first.`;
  $('#rest').hidden = left > 0;
  $('#more').hidden = !cursor;
};

const trustChecks = new Map();
const trustObserver =
  typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            trustObserver.unobserve(entry.target);
            trustChecks.get(entry.target)?.();
            trustChecks.delete(entry.target);
          }
        },
        { rootMargin: '300px' }
      );

// links come from the maker, and the server only lets http and https through
const link = (href) =>
  el('a', { href, target: '_blank', rel: 'noopener noreferrer nofollow' }, href);

function card(p) {
  const total = p.shipped_seconds / 3600;
  const fresh = Math.max(0, Math.round((total - p.paid_hours) * 10) / 10);
  const trust = el('dd', {}, 'Not checked yet');
  const checkTrust = () => {
    trust.textContent = 'Checking...';
    api(`review/${p.id}/trust`).then(
      (r) => {
        trust.textContent =
          {
            red: 'Banned (red)',
            yellow: 'Suspicious (yellow)',
            green: 'Trusted (green)',
            blue: 'Not scored (blue)',
          }[r.trust] ??
          r.trust ??
          'Unknown';
      },
      () => {
        trust.textContent = 'Unknown';
      }
    );
  };
  const fact = (k, v) => [
    el('dt', {}, k),
    v instanceof Node && v.tagName === 'DD' ? v : el('dd', {}, v),
  ];

  const hoursIn = el('input', {
    type: 'number',
    name: 'hours',
    min: 0,
    step: 0.1,
    value: String(fresh),
  });
  const tokensIn = el('input', {
    type: 'number',
    name: 'tokens',
    min: 0,
    step: 1,
    value: rate ? String(Math.round(fresh * rate)) : '',
  });
  hoursIn.addEventListener('input', () => {
    if (rate) tokensIn.value = Math.round(hoursIn.value * rate);
  });
  const field = (name, label, input, help) =>
    el(
      'div.field',
      { 'data-field': name },
      el('label', {}, label, input),
      help && el('p.help', {}, help)
    );
  const pays = el(
    'div.pair',
    { hidden: true },
    field('hours', 'Hours approved', hoursIn),
    field('tokens', 'Tokens', tokensIn)
  );
  const problem = el('p.problem', { role: 'alert', hidden: true });
  const button = el('button.btn.red', { type: 'submit' }, 'Send review');
  const choice = (value, text) =>
    el(
      'label.pick',
      {},
      el('input', {
        type: 'radio',
        name: 'decision',
        value,
        onchange: () => {
          pays.hidden = value !== 'approved';
        },
      }),
      el('span', {}, text)
    );

  const form = el(
    'form',
    { noValidate: true, onsubmit: send },
    el('h3', {}, 'Your decision'),
    el(
      'div.field',
      { 'data-field': 'decision', role: 'radiogroup', 'aria-label': 'Decision' },
      choice('approved', 'Approve'),
      choice('changes', 'Ask for changes'),
      choice('rejected', 'Reject')
    ),
    pays,
    field(
      'note',
      'Note to the maker',
      el('textarea', { name: 'note', maxLength: 2000 }),
      'They get this on Slack.'
    ),
    problem,
    el('div.row', {}, button)
  );

  async function send(e) {
    e.preventDefault();
    button.disabled = true;
    problem.hidden = true;
    form.querySelectorAll('.error').forEach((x) => x.remove());
    try {
      await api(`review/${p.id}`, { method: 'POST', body: Object.fromEntries(new FormData(form)) });
      sheet.remove();
      left = Math.max(0, left - 1);
      shown = Math.max(0, shown - 1);
      say();
    } catch (err) {
      for (const [k, text] of Object.entries(err.fields ?? {}))
        form.querySelector(`[data-field=${k}]`)?.append(el('p.error', {}, text));
      problem.textContent = err.message;
      problem.hidden = false;
      button.disabled = false;
    }
  }

  const sheet = el(
    'article.sheet',
    {},
    el(
      'div',
      {},
      el('h2', {}, p.name),
      el(
        'p.quiet',
        { style: 'margin-top:0.3rem' },
        `By ${p.maker}${p.maker_slack ? ` (${p.maker_slack})` : ''}, shipped ${day(p.shipped_at)}`
      ),
      el('p.note', {}, p.description),
      p.screenshot &&
        el(
          'a',
          { href: `/uploads/${p.screenshot}`, target: '_blank' },
          el('img.shot', {
            src: `/uploads/${p.screenshot}`,
            alt: `Screenshot of ${p.name}`,
            loading: 'lazy',
          })
        ),
      el(
        'dl.facts',
        {},
        fact('Try it', link(p.demo_url)),
        fact('Code', link(p.code_url)),
        fact('Hackatime', `${hours(p.shipped_seconds)} on ${p.hackatime.join(', ')}`),
        p.paid_hours > 0 && fact('Already paid', `${p.paid_hours} hours`),
        fact('Trust', trust),
        fact(
          'Age check',
          p.eligible === null ? 'Not checked yet' : p.eligible ? 'Eligible' : 'Not eligible'
        ),
        fact('AI use', AI[p.ai_use]),
        p.ai_details && fact('AI details', p.ai_details)
      ),
      p.reviews.length > 0 && el('h3', { style: 'margin-top:1.5rem' }, 'Earlier reviews'),
      p.reviews.map((r) =>
        el(
          'p.note',
          {},
          el('strong', {}, `${r.reviewer}, ${day(r.created_at)}, ${r.decision}: `),
          r.note
        )
      )
    ),
    form
  );
  if (trustObserver) {
    trustChecks.set(sheet, checkTrust);
    trustObserver.observe(sheet);
  } else checkTrust();
  return sheet;
}

const user = await me;
if (!user?.reviewer)
  $('#count').textContent = user
    ? 'Only reviewers can see this page.'
    : 'Sign in as a reviewer to see this page.';
else {
  $('#more').addEventListener('click', loadPage);
  await loadPage();
}

async function loadPage() {
  if (loading) return;
  loading = true;
  const more = $('#more');
  more.disabled = true;
  more.textContent = 'Loading...';
  try {
    const path = cursor ? `review?cursor=${encodeURIComponent(cursor)}` : 'review';
    const r = await api(path);
    left = r.total;
    cursor = r.next_cursor;
    rate = r.tokens_per_hour;
    const cards = r.projects.map(card);
    shown += cards.length;
    $('#queue').append(...cards);
    say();
  } catch (e) {
    $('#count').textContent = e.message;
  } finally {
    loading = false;
    more.disabled = false;
    more.textContent = 'Load more';
  }
}
