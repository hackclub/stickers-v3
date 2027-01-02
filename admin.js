import { api, day, el, hours, me, STATUS } from './site.js';

const $ = (q) => document.querySelector(q);
const view = $('#view');
const search = $('#search');
const problem = $('#problem');
const dialog = $('dialog');
const projects = {
  waiting: 'Waiting for review',
  changes: 'Needs changes',
  decided: 'Decided',
  approved: 'Approved',
  rejected: 'Rejected',
  paused: 'On hold',
  all: 'All projects',
  draft: 'Drafts',
  submitted: 'Submitted',
};
const people = { people: 'All people', banned: 'Banned people' };
let page = 1,
  turn = 0,
  timer;

function choose(key, query = '') {
  const person = Object.hasOwn(people, key);
  const history = key === 'history';
  const group = history ? 'history' : person ? 'people' : 'waiting';
  for (const tab of document.querySelectorAll('.admin-nav button'))
    tab.setAttribute('aria-pressed', tab.dataset.view === group);
  $('#filters').hidden = history;
  const options = history ? { history: 'Ban history' } : person ? people : projects;
  view.replaceChildren(...Object.entries(options).map(([id, title]) => new Option(title, id)));
  view.value = key;
  search.placeholder = person ? 'Name or #ID' : 'Project, maker or #ID';
  search.value = query;
  load(1);
}

function showList() {
  const nav = $('.admin-nav');
  if (nav.getBoundingClientRect().top < 0) nav.scrollIntoView({ block: 'start' });
}

function age(at) {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  if (minutes < 1) return 'Under 1m waiting';
  if (minutes < 60) return `${minutes}m waiting`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h waiting`;
  const days = Math.floor(minutes / 1440);
  return `${days} ${days === 1 ? 'day' : 'days'} waiting`;
}

const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const detail = (text) => el('span.quiet', {}, text);

function entry(item) {
  const person = item.user_id == null;
  const paused = item.ban_reason || item.maker_banned;
  const title = `${item.name} (#${item.id})`;
  const label = item.ban_reason ? 'Restore' : person ? 'Ban person' : 'Ban project';
  const info = [el('strong', {}, title)];
  if (person) {
    info.push(
      detail(
        `${item.projects} ${item.projects === 1 ? 'project' : 'projects'} · Joined ${day(item.created_at)}`
      )
    );
  } else {
    info.push(
      el(
        'button.maker',
        {
          onclick: () => {
            choose('people', '#' + item.user_id);
            showList();
          },
        },
        `By ${item.maker} (#${item.user_id})`
      )
    );
    if (item.shipped_at) {
      const when = paused
        ? 'On hold'
        : item.status === 'shipped'
          ? age(item.shipped_at)
          : STATUS[item.status];
      info.push(detail(`${when} · Shipped ${day(item.shipped_at)}`));
      const submissions = item.reviews + Number(item.status === 'shipped');
      info.push(
        detail(
          `${hours(item.shipped_seconds)} tracked · ${submissions > 1 ? 'Submission ' + submissions : 'First submission'}`
        )
      );
    } else info.push(detail(`Draft · Created ${day(item.created_at)}`));
    if (item.maker_banned) info.push(detail('On hold because the maker is banned.'));
  }
  if (item.ban_reason) info.push(el('span', {}, `Banned: ${item.ban_reason}`));
  return el(
    'li',
    {},
    el('div', {}, info),
    !item.protected &&
      el(
        'button.delete',
        {
          'aria-label': `${label} ${title}`,
          onclick: () => ask(item, person, title, label),
        },
        label
      )
  );
}

function historyRow(row) {
  const target = row.user_id ? 'person' : 'project';
  return el(
    'li',
    {},
    el(
      'div',
      {},
      el(
        'strong',
        {},
        `${row.banned ? 'Banned' : 'Restored'} ${target} ${row.name} (#${row.user_id ?? row.project_id})`
      ),
      el('span', {}, row.reason),
      detail(`${row.actor} · ${day(row.created_at)} at ${time(row.created_at)}`)
    )
  );
}

function decision(row) {
  const reward =
    row.decision === 'approved'
      ? ` · ${row.hours}h · ${row.tokens} ${row.tokens === 1 ? 'token' : 'tokens'}`
      : '';
  return el(
    'li',
    {},
    el(
      'div',
      {},
      el('strong', {}, row.project),
      detail(`${STATUS[row.decision]} · ${row.reviewer}`),
      detail(day(row.created_at) + reward)
    )
  );
}

async function load(nextPage = page, notice = '') {
  clearTimeout(timer);
  const request = ++turn;
  const key = view.value;
  const params = new URLSearchParams({ view: key, q: search.value.trim(), page: nextPage });
  $('#notice').textContent = notice;
  problem.hidden = true;
  $('#results').replaceChildren();
  $('#pages').hidden = true;
  $('#summary').textContent = 'Loading…';
  $('#results').inert = false;
  try {
    const { counts, rows, more, recent } = await api('admin/overview?' + params);
    if (request !== turn) return;
    if (!rows.length && nextPage > 1) return load(1, notice);
    page = nextPage;
    for (const number of document.querySelectorAll('[data-view] b')) {
      const button = number.parentElement;
      number.textContent = counts[button.dataset.view];
      button.setAttribute('aria-pressed', button.dataset.view === key);
    }
    for (const option of view.options) {
      const id = option.value;
      if (Object.hasOwn(counts, id)) option.textContent = `${projects[id]} (${counts[id]})`;
    }
    const hints = {
      waiting: 'Oldest first, based on the latest submission.',
      submitted: 'Projects shipped at least once, including updates.',
      paused: 'Projects banned individually or held because their maker is banned.',
      history: 'Bans and restores, newest first.',
    };
    $('#summary').textContent = rows.length
      ? hints[key] || `Updated at ${time(Date.now())}`
      : search.value
        ? 'No matches. Try another name or number.'
        : 'Nothing here yet.';
    $('#results').replaceChildren(...rows.map(key === 'history' ? historyRow : entry));
    $('#recent').replaceChildren(...recent.map(decision));
    if (!recent.length) $('#recent').append(el('li.quiet', {}, 'No reviews yet.'));
    $('#pages').hidden = !more && page === 1;
    $('#prev').disabled = page === 1;
    $('#next').disabled = !more;
    $('#number').textContent = `Page ${page}`;
  } catch (error) {
    if (request !== turn) return;
    if ([401, 403].includes(error.status)) return location.replace('/dashboard.html');
    $('#summary').textContent = '';
    problem.textContent = error.message;
    problem.hidden = false;
  }
}

function ask(item, person, title, label) {
  const restore = Boolean(item.ban_reason);
  const kind = person ? 'people' : 'projects';
  const confirm = $('#confirm');
  const error = $('#action-error');
  $('#action-title').textContent = `${label} ${title}?`;
  $('#effect').textContent = restore
    ? 'This lifts only the selected ban. Any other bans still apply.'
    : person
      ? 'This blocks participation in Stickers and pauses reviews of all their projects. They keep their tokens.'
      : 'This locks the project and takes it out of review. The maker keeps their tokens.';
  $('#audience').textContent = restore
    ? 'Only admins see this reason.'
    : 'The maker will see this on their dashboard.';
  confirm.textContent = label;
  $('#reason').value = '';
  error.hidden = true;
  $('#action').onsubmit = async (event) => {
    event.preventDefault();
    if (confirm.disabled) return;
    const reason = $('#reason').value.trim();
    if (!reason) {
      error.textContent = 'Give a reason before continuing.';
      error.hidden = false;
      return;
    }
    confirm.disabled = $('#cancel').disabled = true;
    error.hidden = true;
    try {
      await api(`admin/${kind}/${item.id}/${restore ? 'restore' : 'ban'}`, {
        method: 'POST',
        body: {
          reason,
          revision: item.revision,
          created_at: item.created_at,
          status: item.status,
          shipped_at: item.shipped_at,
        },
      });
      dialog.close();
      await load(page, `${restore ? 'Ban lifted for' : 'Banned'} ${title}.`);
      showList();
    } catch (e) {
      if ([401, 403].includes(e.status)) return location.reload();
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      confirm.disabled = $('#cancel').disabled = false;
    }
  };
  dialog.showModal();
}

for (const button of document.querySelectorAll('[data-view]'))
  button.onclick = () => {
    choose(button.dataset.view);
    showList();
  };
$('#cancel').onclick = () => dialog.close();
dialog.oncancel = (e) => {
  if ($('#confirm').disabled) e.preventDefault();
};
$('#refresh').onclick = () => load();
$('#prev').onclick = () => {
  load(page - 1);
  showList();
};
$('#next').onclick = () => {
  load(page + 1);
  showList();
};
view.onchange = () => load(1);
search.oninput = () => {
  clearTimeout(timer);
  ++turn;
  $('#results').inert = true;
  $('#pages').hidden = true;
  timer = setTimeout(() => load(1), 250);
};
$('#filters').onsubmit = (e) => {
  e.preventDefault();
  load(1);
};
addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
me.then((user) => {
  $('#review-link').hidden = !user?.reviewer;
});
choose('waiting');
