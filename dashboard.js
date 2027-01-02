import { STATUS, api, day, el, me } from './site.js';
import './checklist.js';
import { askDelete } from './delete.js';
import { sweep } from './dots.js';

sweep();
addEventListener('checklist:ticked', () => sweep());

const $ = (q) => document.querySelector(q);
const user = await me;
if (!user) $('#signed-out').hidden = false;
else if (user.ban_reason) {
  $('#hello').textContent = 'Stickers access paused';
  $('#problem').textContent = `${user.ban_reason} If you have questions, ask in #stickers-help.`;
  $('#problem').hidden = false;
} else {
  $('#hello').textContent = `Hey ${user.name}!`;
  tokens(user.tokens);
  $('#signed-in').hidden = false;
  dispatchEvent(new Event('checklist:look'));
  await refresh();
  // coming back to a dashboard that was already open: from another tab, or with the back button
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    refresh();
    dispatchEvent(new Event('checklist:look'));
  });
}

function tokens(n) {
  $('#tokens b').textContent = n;
  $('#tokens span').textContent = n === 1 ? 'token earned' : 'tokens earned';
  $('#tokens').hidden = false;
}

async function refresh() {
  const turn = (refresh.turn = (refresh.turn ?? 0) + 1);
  try {
    const [{ projects }, { user: now }] = await Promise.all([api('projects'), api('me')]);
    if (turn !== refresh.turn) return; // a newer refresh has started
    if (now) tokens(now.tokens);
    $('#problem').hidden = true;
    const text = JSON.stringify(projects);
    if (text === refresh.shown) return; // nothing new, so leave the page alone
    refresh.shown = text;
    $('#projects').replaceChildren(
      ...(projects.length
        ? projects.map(row)
        : [
            el(
              'li.empty',
              {},
              el('img.ink', {
                src: '/doodles/no-code-big.webp',
                alt: "A dinosaur saying: I can't believe there's no code!",
                width: 1626,
                height: 978,
              }),
              el(
                'p',
                {},
                "Nothing here yet. Add the thing you're making, even if it's only an idea."
              )
            ),
          ])
    );
  } catch (e) {
    if (e.status === 401 || e.status === 403) return location.reload();
    if (turn !== refresh.turn || refresh.shown) return; // keep showing the list we have
    $('#problem').textContent = e.message;
    $('#problem').hidden = false;
  }
}

async function erase(p) {
  if (!(await askDelete(p))) return;
  await refresh();
  $('.desk a.btn').focus();
}

function row(p) {
  if (p.ban_reason)
    return el(
      'li',
      {},
      el('div.head', {}, el('strong', {}, p.name), el('span.status.rejected', {}, 'Paused')),
      el('p.note', {}, p.ban_reason),
      el('p.quiet', {}, 'Questions? Ask in #stickers-help.')
    );
  const last = p.reviews[0];
  const open = `/project.html?id=${p.id}`;
  const locked = ['shipped', 'rejected'].includes(p.status);
  return el(
    'li',
    {},
    el(
      'div.head',
      {},
      locked ? el('strong', {}, p.name) : el('a', { href: open }, p.name),
      el(
        'span.side',
        {},
        el(`span.status.${p.status}`, {}, STATUS[p.status]),
        el(
          'button.delete',
          { type: 'button', 'aria-label': `Delete ${p.name}`, onclick: () => erase(p) },
          'Delete'
        )
      )
    ),
    p.status === 'draft' && el('p.quiet', { style: 'margin-top:0.3rem' }, 'Not shipped yet.'),
    p.status === 'shipped' &&
      el(
        'p.quiet',
        { style: 'margin-top:0.3rem' },
        `Shipped ${day(p.shipped_at)}. Reviews might take around a week.`
      ),
    p.status === 'approved' &&
      el(
        'p',
        { style: 'margin-top:0.3rem' },
        `${last.hours} ${last.hours === 1 ? 'hour' : 'hours'} approved, ${last.tokens} ${last.tokens === 1 ? 'token' : 'tokens'} earned. Added more since? Open it and ship again.`
      ),
    last &&
      p.status !== 'shipped' &&
      el('p.note', {}, el('strong', {}, `${last.reviewer}: `), last.note)
  );
}
