// Add, edit and ship a project.
import { askDelete } from './delete.js';
import { api, el, hours, me, signInUrl } from './site.js';

const $ = (q) => document.querySelector(q);
const form = $('#form');
let id = Number(new URLSearchParams(location.search).get('id')) || null;
let busy = false,
  dirty = false,
  status = 'draft';

function lock(message) {
  $('#locked').textContent = message;
  $('#locked').hidden = false;
  $('#intro').hidden = true;
  form.hidden = true;
}

async function load() {
  const p = id ? await api(`projects/${id}`) : null;
  if (p) {
    $('#title').textContent = p.name;
    if (p.ban_reason)
      return lock(`Project paused. ${p.ban_reason} Questions? Ask in #stickers-help.`);
    status = p.status;
    $('#delete').hidden = false;
    if (p.status === 'shipped')
      return lock(
        "This project is waiting for review, so it's locked until a reviewer has looked at it."
      );
    if (p.status === 'rejected')
      return lock(
        'This project was rejected, so it cannot be changed. Ask in #stickers-help if you think that is a mistake.'
      );
    $('#intro').textContent = {
      draft: "Fill this in when you're ready to ship. You can save it half finished.",
      changes: 'Make the changes your reviewer asked for, then ship it again.',
      approved:
        'Added something new? Update this and ship it again, and a reviewer will look at the new work.',
    }[p.status];
    if (p.reviews[0])
      $('#intro').after(
        el(
          'p.sheet.note',
          { style: 'max-width:46rem' },
          el('strong', {}, `${p.reviews[0].reviewer}: `),
          p.reviews[0].note
        )
      );
    for (const k of ['name', 'description', 'demo_url', 'code_url', 'ai_details'])
      form.elements[k].value = p[k];
    if (p.ai_use) form.elements.ai_use.value = p.ai_use;
    picture(p.screenshot && `/uploads/${p.screenshot}`);
  }
  aiMore();
  form.hidden = false;
  await hackatime(p?.hackatime ?? []);
}

async function hackatime(chosen) {
  const box = $('#hackatime');
  box.replaceChildren(el('p.help', {}, 'Looking for your projects...'));
  let r;
  try {
    r = await api('hackatime');
  } catch {
    r = { state: 'down', projects: [] };
  }
  const names = new Map(r.projects.map((p) => [p.name, p.seconds]));
  for (const n of chosen) if (!names.has(n)) names.set(n, 0); // keep earlier choices even if Hackatime is away
  const say = {
    ok: names.size
      ? ''
      : 'No projects yet. Write some code with Hackatime running and they will show up here.',
    missing:
      "We can't find your Hackatime account. Sign in to Hackatime with Slack, then come back.",
    private:
      'Your Hackatime stats are private. Turn on public stats in its settings, then come back.',
    down: "Hackatime isn't answering right now. You can still save, and add this later.",
  }[r.state];
  const picked = (name) => chosen.includes(name);
  const rows = [...names]
    .sort(([a], [b]) => picked(b) - picked(a)) // already chosen first, then the server's order
    .map(([name, s]) =>
      el(
        'label.pick',
        {},
        el('input', { type: 'checkbox', name: 'hackatime', value: name, checked: picked(name) }),
        el('span', {}, name),
        el('span', {}, hours(s))
      )
    );
  box.replaceChildren(
    ...(rows.length > 6 ? searchable(rows) : rows),
    ...(say
      ? [
          el(
            'p',
            { style: 'margin-top:0.6rem' },
            say,
            ' ',
            el(
              'a',
              { href: 'https://hackatime.hackclub.com', target: '_blank', rel: 'noreferrer' },
              'Open Hackatime'
            )
          ),
        ]
      : [])
  );
}

/** A search box over a scrolling list. What you have picked stays listed underneath, even when the search hides it. */
function searchable(rows) {
  const box = (row) => row.querySelector('input');
  const none = el('p.help', { hidden: true });
  const count = el('p.help', { role: 'status' });
  const picks = el('div.picked');
  const list = el('div.choices', {}, rows, none);
  const search = el('input', {
    type: 'search',
    placeholder: `Search ${rows.length} projects`,
    'aria-label': 'Search your Hackatime projects',
    autocomplete: 'off',
    spellcheck: false,
  });
  search.addEventListener('input', (e) => {
    e.stopPropagation(); // searching is not a change to the project
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const row of rows) {
      const name = box(row).value.toLowerCase();
      row.hidden = !words.every((w) => name.includes(w));
      shown += !row.hidden;
    }
    none.hidden = shown > 0;
    none.textContent = `Nothing called "${search.value.trim()}".`;
    count.textContent = words.length && shown ? `${shown} of ${rows.length}` : '';
    list.scrollTop = 0;
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.preventDefault();
  }); // or it would ship the project
  const showPicks = () =>
    picks.replaceChildren(
      ...rows
        .filter((r) => box(r).checked)
        .map((r) =>
          el(
            'button',
            {
              type: 'button',
              'aria-label': `Remove ${box(r).value}`,
              onclick: () => {
                box(r).click();
                search.focus();
              },
            },
            box(r).value,
            el('span', { 'aria-hidden': 'true' }, '\u00d7')
          )
        )
    );
  list.addEventListener('change', showPicks);
  showPicks();
  return [search, count, list, picks];
}

const aiMore = () => {
  $('#ai-more').hidden = !['some', 'most'].includes(form.elements.ai_use.value);
};
function picture(src) {
  if (src) $('#shot').src = src;
  $('#shot').hidden = !src;
}
let preview;
$('#screenshot').addEventListener('change', () => {
  const file = $('#screenshot').files[0];
  if (!file) return;
  if (preview) URL.revokeObjectURL(preview);
  picture((preview = URL.createObjectURL(file)));
});
form.addEventListener('input', (e) => {
  dirty = true;
  const field = e.target.closest('.field'); // they are fixing it, so stop complaining
  field?.classList.remove('bad');
  field?.querySelector('.error')?.remove();
  $('#saved').textContent = '';
  aiMore();
});
addEventListener('beforeunload', (e) => {
  if (dirty) e.preventDefault();
});

$('#delete').addEventListener('click', async () => {
  if (busy || !(await askDelete({ id, name: $('#title').textContent, status }))) return;
  dirty = false;
  location.replace('/dashboard.html');
});

function complain(message, fields = {}) {
  for (const f of form.querySelectorAll('.field')) {
    const text = fields[f.dataset.field];
    f.querySelector('.error')?.remove();
    f.classList.toggle('bad', Boolean(text));
    const input = f.querySelector('input, textarea');
    input?.removeAttribute('aria-describedby');
    if (!text) continue;
    const error = el('p.error', { id: `error-${f.dataset.field}` }, text);
    f.append(error);
    input?.setAttribute('aria-describedby', error.id);
  }
  $('#problem').textContent = message || '';
  $('#problem').hidden = !message;
  const first = form.querySelector('.field.bad');
  if (first) {
    first.scrollIntoView({ block: 'center' });
    first.querySelector('input, textarea, a')?.focus({ preventScroll: true });
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  busy = true;
  const shipping = e.submitter?.value === 'ship';
  const buttons = form.querySelectorAll('button');
  buttons.forEach((b) => (b.disabled = true));
  complain('');
  $('#saved').textContent = shipping ? 'Checking everything...' : 'Saving...';
  try {
    const data = new FormData(form);
    const body = Object.fromEntries(
      ['name', 'description', 'demo_url', 'code_url', 'ai_use', 'ai_details'].map((k) => [
        k,
        data.get(k) ?? '',
      ])
    );
    body.hackatime = data.getAll('hackatime');
    const saved = await api(id ? `projects/${id}` : 'projects', {
      method: id ? 'PUT' : 'POST',
      body,
    });
    if (!id) {
      id = saved.id;
      history.replaceState(null, '', `/project.html?id=${id}`);
      $('#delete').hidden = false;
    }
    $('#title').textContent = saved.name;
    const file = $('#screenshot').files[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        const text = 'That picture is over 5 MB. Try a smaller one.';
        throw Object.assign(new Error(text), { fields: { screenshot: text } });
      }
      const { screenshot } = await api(`projects/${id}/screenshot`, { method: 'PUT', body: file });
      $('#screenshot').value = '';
      picture(`/uploads/${screenshot}`);
    }
    dirty = false;
    if (shipping) {
      await api(`projects/${id}/ship`, { method: 'POST' });
      form.hidden = true;
      $('.leave').hidden = true; // the next card has its own way back
      $('#intro').hidden = true;
      $('#shipped').hidden = false;
      $('#shipped h2').tabIndex = -1;
      $('#shipped h2').focus();
    }
    $('#saved').textContent = shipping ? '' : 'Saved.';
  } catch (err) {
    $('#saved').textContent = '';
    complain(err.message, err.fields);
  } finally {
    busy = false;
    buttons.forEach((b) => (b.disabled = false));
  }
});

const user = await me;
if (!user) {
  $('.leave').hidden = true;
  $('#sign-in').href = signInUrl();
  $('#signed-out').hidden = false;
} else if (user.ban_reason) {
  lock(`Stickers access paused. ${user.ban_reason} Questions? Ask in #stickers-help.`);
} else {
  try {
    await load();
  } catch (e) {
    lock(e.message);
  }
}
