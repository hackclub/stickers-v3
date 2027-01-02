import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';
import { isIntro } from '../server/slack.js';
import { fakeWorld } from './fakes.js';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
  Buffer.alloc(20),
]);
const quiet = { log() {}, warn() {}, error() {} };
let world, app, db, server, base, dir;

before(async () => {
  server = createServer((req, res) => app.handle(req, res));
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'stickers-'));
});
after(() => {
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  world = fakeWorld();
  db?.close();
  db = openDb(':memory:');
  const config = {
    ...loadConfig({
      BASE_URL: base,
      AUTH_URL: 'https://auth.test',
      AUTH_CLIENT_ID: 'id',
      AUTH_CLIENT_SECRET: 'secret',
      SLACK_BOT_TOKEN: 'xoxb-test',
      AIRTABLE_PAT: 'pat',
      AIRTABLE_BASE_ID: 'app',
      AIRTABLE_STICKER_DB_TABLE_ID: 'tbl',
      REVIEWER_SLACK_IDS: 'UREV',
      ADMIN_SLACK_IDS: 'UADMIN',
      DATA_DIR: dir,
    }),
    dev: false,
  };
  app = createApp({ config, db, fetch: world.fetch, log: quiet });
});

const go = (path, init = {}) => fetch(base + path, { redirect: 'manual', ...init });
async function signIn(sub, info = {}, next = '/dashboard.html') {
  world.people[sub] = {
    sub,
    given_name: sub,
    slack_id: `U${sub.toUpperCase()}`,
    verification_status: 'verified',
    ysws_eligible: true,
    ...info,
  };
  const start = await go(`/auth/login?next=${encodeURIComponent(next)}`);
  const cookie = start.headers.getSetCookie()[0].split(';')[0];
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const back = await go(`/auth/callback?code=${sub}&state=${state}`, { headers: { cookie } });
  const session = back.headers
    .getSetCookie()
    .find((c) => c.startsWith('session='))
    ?.split(';')[0];
  const call = async (path, method = 'GET', body, headers = {}) => {
    const raw = Buffer.isBuffer(body);
    const res = await go(`/api/${path}`, {
      method,
      body: body && !raw ? JSON.stringify(body) : body,
      headers: {
        cookie: session,
        origin: base,
        ...(body && !raw && { 'content-type': 'application/json' }),
        ...headers,
      },
    });
    return { status: res.status, body: await res.json() };
  };
  return { to: back.headers.get('location'), session, call };
}
const FULL = {
  name: 'Sticker catcher',
  description: 'A game where you catch falling stickers in a basket.',
  code_url: 'https://github.com/sam/game',
  demo_url: 'https://sam.github.io/game',
  hackatime: ['game'],
  ai_use: 'none',
};
async function shipped(maker, extra = {}) {
  world.hackatime.USAM = [
    ['game', 7200],
    ['other', 999],
  ];
  const { body: p } = await maker.call('projects', 'POST', { ...FULL, ...extra });
  await maker.call(`projects/${p.id}/screenshot`, 'PUT', PNG);
  return { id: p.id, res: await maker.call(`projects/${p.id}/ship`, 'POST') };
}

test('signing in comes back to where you were, and only to this site', async () => {
  assert.equal((await signIn('sam', {}, '/start.html#slack')).to, '/start.html#slack');
  for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', 'evil'])
    assert.equal((await signIn('sam', {}, bad)).to, '/dashboard.html');
});

/** Press Start, then have Auth answer the quiet "are they signed in?" check */
async function pressStart(answer, next = '/start.html') {
  const res = await go('/auth/join', {
    method: 'POST',
    body: new URLSearchParams({ email: ' sam+hi@example.com ', next }),
  });
  const look = new URL(res.headers.get('location'));
  assert.equal(look.origin + look.pathname, 'https://auth.test/oauth/authorize');
  assert.equal(look.searchParams.get('prompt'), 'none');
  assert.equal(look.searchParams.get('email'), null);
  const cookie = res.headers.getSetCookie()[0].split(';')[0];
  const back = await go(`/auth/callback?${answer}&state=${look.searchParams.get('state')}`, {
    headers: { cookie },
  });
  return {
    to: new URL(back.headers.get('location'), base),
    cookie: back.headers.getSetCookie()[0].split(';')[0],
  };
}

test('new people go to the Stickers sign-up with their email filled in, then come back', async () => {
  const { to, cookie } = await pressStart('error=login_required');
  assert.equal(to.origin + to.pathname, 'https://auth.test/join/stickers');
  assert.equal(to.searchParams.get('email'), 'sam+hi@example.com');
  const then = new URL(to.searchParams.get('return_to'), 'https://auth.test');
  assert.equal(then.pathname, '/oauth/authorize');
  assert.equal(then.searchParams.get('prompt'), null);
  assert.equal(then.searchParams.get('redirect_uri'), `${base}/auth/callback`);
  world.people.new = { sub: 'new', given_name: 'New', slack_id: 'UNEW' };
  const back = await go(`/auth/callback?code=new&state=${then.searchParams.get('state')}`, {
    headers: { cookie },
  });
  assert.equal(back.headers.get('location'), '/start.html');
});

test('people already signed in to Auth never see its sign-up page', async () => {
  world.people.old = { sub: 'old', given_name: 'Old', slack_id: 'UOLD' };
  assert.equal(
    (await pressStart('code=old')).to.pathname,
    '/start.html',
    'first time here: the walkthrough'
  );
  assert.equal(
    (await pressStart('code=old')).to.pathname,
    '/dashboard.html',
    'been before: their projects'
  );
  // signed in, but Auth has to ask if Stickers may see their details
  const ask = (await pressStart('error=consent_required')).to;
  assert.equal(ask.pathname, '/oauth/authorize');
  assert.equal(ask.searchParams.get('prompt'), null);
});

test('the Start button: new people get the walkthrough, returning people their projects', async () => {
  const press = async (answer) => {
    const res = await go('/auth/start');
    const look = new URL(res.headers.get('location'));
    assert.equal(look.searchParams.get('prompt'), 'none', 'never shows a sign-in page');
    return go(`/auth/callback?${answer}&state=${look.searchParams.get('state')}`, {
      headers: { cookie: res.headers.getSetCookie()[0].split(';')[0] },
    });
  };
  for (const error of ['login_required', 'consent_required']) {
    const res = await press(`error=${error}`);
    assert.equal(res.headers.get('location'), '/start.html');
    assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith('session=')));
  }
  world.people.back = { sub: 'back', given_name: 'Back', slack_id: 'UBACK' };
  const { session } = await signIn('back');
  assert.equal((await press('code=back')).headers.get('location'), '/dashboard.html');
  assert.equal(
    (await go('/auth/start', { headers: { cookie: session } })).headers.get('location'),
    '/dashboard.html'
  );
});

test('Start skips Auth for people already signed in here', async () => {
  const { session } = await signIn('sam');
  const res = await go('/auth/join?next=/start.html', { headers: { cookie: session } });
  assert.equal(res.headers.get('location'), '/dashboard.html');
});

test('a refusal while signing in does not loop', async () => {
  const { to, cookie } = await pressStart('error=consent_required');
  const back = await go(
    `/auth/callback?error=access_denied&state=${to.searchParams.get('state')}`,
    { headers: { cookie } }
  );
  assert.match(back.headers.get('location'), /problem=cancelled/);
});

test('a callback with the wrong state, a refusal or a bad code does not sign anyone in', async () => {
  world.people.sam = { sub: 'sam' };
  const start = await go('/auth/login');
  const cookie = start.headers.getSetCookie()[0].split(';')[0];
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  for (const [q, problem] of [
    ['code=sam&state=nope', 'expired'],
    ['error=access_denied', 'cancelled'],
    [`code=wrong&state=${state}`, 'failed'],
  ]) {
    const res = await go(`/auth/callback?${q}`, { headers: { cookie } });
    assert.match(res.headers.get('location'), new RegExp(`problem=${problem}`));
    assert.ok(!res.headers.getSetCookie().some((c) => c.startsWith('session=')));
  }
  assert.match((await go('/auth/callback?code=sam&state=x')).headers.get('location'), /expired/);
});

test('signing out ends the session on the server', async () => {
  const sam = await signIn('sam');
  assert.equal((await sam.call('me')).body.user.name, 'sam');
  await sam.call('logout', 'POST');
  assert.equal((await sam.call('me')).body.user, null);
});

test('admin tools stay behind a separate server-side role', async () => {
  const maker = await signIn('sam');
  const reviewer = await signIn('rev');
  const admin = await signIn('admin');
  assert.equal((await maker.call('me')).body.user.admin, false);
  assert.equal((await reviewer.call('me')).body.user.admin, false);
  assert.equal((await admin.call('me')).body.user.admin, true);
  assert.equal((await maker.call('admin/overview')).status, 403);
  assert.equal((await reviewer.call('admin/overview')).status, 403);
  assert.equal((await go('/api/admin/overview')).status, 401);
  for (const path of ['/admin.html', '/%61dmin.html', '/ADMIN.html']) {
    const signedOutPage = await go(path);
    assert.equal(signedOutPage.status, 302);
    assert.equal(signedOutPage.headers.get('location'), '/auth/login?next=%2Fadmin.html');
    for (const account of [maker, reviewer]) {
      const protectedPage = await go(path, { headers: { cookie: account.session } });
      assert.equal(protectedPage.status, 302);
      assert.equal(protectedPage.headers.get('location'), '/dashboard.html');
    }
  }
  const adminPage = await go('/admin.html', { headers: { cookie: admin.session } });
  assert.equal(adminPage.status, 200);
  assert.match(adminPage.headers.get('cache-control'), /no-store/);
  assert.match(adminPage.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await adminPage.text(), /Ban history/);
  assert.equal((await admin.call('review')).status, 403);
  await admin.call('logout', 'POST');
  assert.equal((await admin.call('admin/overview')).status, 401);
});

test('an empty admin list denies access even with an existing session', async () => {
  const admin = await signIn('admin');
  const config = loadConfig({ BASE_URL: base, DATA_DIR: dir });
  app = createApp({ config, db, fetch: world.fetch, log: quiet });
  assert.equal((await admin.call('me')).body.user.admin, false);
  assert.equal((await admin.call('admin/overview')).status, 403);
  assert.equal((await admin.call('admin/people/2/ban', 'POST', {})).status, 403);
  assert.equal((await go('/data/admin-preview.cjs')).status, 404);
});

test('a development Slack ID cannot grant admin access', async () => {
  const account = await signIn('admin');
  const ids = { DEV_SLACK_ID: 'UADMIN', ADMIN_SLACK_IDS: 'UADMIN' };
  assert.throws(() => loadConfig({ ...ids, BASE_URL: 'https://stickers.test' }), /localhost/);
  const config = loadConfig({ ...ids, BASE_URL: base, DATA_DIR: dir });
  app = createApp({ config, db, fetch: world.fetch, log: quiet });
  assert.equal((await account.call('me')).body.user.admin, false);
  assert.equal((await account.call('admin/overview')).status, 403);
});

test('admin overview shows limited queue and review summaries without account details', async () => {
  const maker = await signIn('sam');
  const first = await shipped(maker);
  const reviewer = await signIn('rev');
  await reviewer.call(`review/${first.id}`, 'POST', {
    decision: 'approved',
    hours: 1,
    tokens: 2,
    note: 'Nice work, the game runs correctly.',
  });
  await shipped(maker);
  await maker.call('projects', 'POST', { name: "Sam's new game" });
  const admin = await signIn('admin');
  const result = await admin.call('admin/overview');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.counts, {
    all: 3,
    draft: 1,
    submitted: 2,
    approved: 1,
    waiting: 1,
    changes: 0,
    decided: 1,
    rejected: 0,
    paused: 0,
  });
  assert.equal(result.body.rows.length, 1);
  assert.equal(result.body.rows[0].maker, 'sam');
  assert.equal(result.body.recent[0].reviewer, 'rev');
  assert.equal(result.body.recent[0].tokens, 2);
  assert.ok(!JSON.stringify(result.body).includes('slack_id'));
  assert.ok(!JSON.stringify(result.body).includes('email'));
  await maker.call(`projects/${first.id}/ship`, 'POST');
  const { body } = await admin.call('admin/overview');
  assert.equal(body.counts.submitted, 2);
  assert.equal(body.counts.approved, 0);
  assert.equal(body.rows.at(-1).id, first.id);
  assert.equal(body.rows.at(-1).reviews, 1);
});

const moderationBody = (
  { revision, created_at, status, shipped_at },
  reason = 'Duplicate submission.'
) => ({
  reason,
  revision,
  created_at,
  status,
  shipped_at,
});

test('admin action permissions, reasons, origin and stale changes are checked on the server', async () => {
  const admin = await signIn('admin');
  const sam = await signIn('sam');
  const rev = await signIn('rev');
  await shipped(sam);
  const [p] = (await admin.call('admin/overview')).body.rows;
  const path = `admin/projects/${p.id}/ban`;
  const input = moderationBody(p);
  assert.equal(
    (await go('/api/' + path, { method: 'POST', headers: { origin: base } })).status,
    401
  );
  for (const account of [sam, rev]) {
    assert.equal((await account.call(path, 'POST', input)).status, 403);
    assert.equal((await account.call(`admin/people/${p.user_id}/ban`, 'POST', input)).status, 403);
    assert.equal((await account.call('admin/overview?view=history')).status, 403);
  }
  assert.equal(
    (await admin.call(path, 'POST', input, { origin: 'https://other.test' })).status,
    403
  );
  assert.equal(
    (await admin.call(path, 'POST', input, { 'content-type': 'text/plain' })).status,
    415
  );
  for (const reason of ['  ', 3, null, {}, 'a'.repeat(501), '\0']) {
    assert.equal((await admin.call(path, 'POST', { ...input, reason })).status, 422);
  }
  const users = (await admin.call('admin/overview?view=people')).body.rows;
  const self = users.find((u) => u.name === 'admin');
  assert.equal(
    (await admin.call(`admin/people/${self.id}/ban`, 'POST', moderationBody(self))).status,
    403
  );
  assert.ok(users.every((u) => !('slack_id' in u || 'email' in u || 'sub' in u)));
  assert.equal((await admin.call(path, 'POST', { ...input, created_at: 0 })).status, 409);
  assert.equal((await admin.call(path, 'POST', { ...input, status: 'draft' })).status, 409);
  const replies = await Promise.all([
    admin.call(path, 'POST', input),
    admin.call(path, 'POST', input),
  ]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await admin.call(path.replace('/ban', '/restore'), 'POST', input)).status, 409);
  assert.equal((await admin.call('admin/overview?view=history')).body.rows.length, 1);
});

test('project and person bans stack, block open sessions and restore the original queue', async () => {
  const sam = await signIn('sam');
  const rev = await signIn('rev');
  const admin = await signIn('admin');
  const { id, res } = await shipped(sam);
  await shipped(sam);
  const [p] = (await admin.call('admin/overview')).body.rows;
  const project = `admin/projects/${id}`;
  const person = `admin/people/${p.user_id}`;
  const reason = "Fix <b>this</b> link. It's broken.";
  assert.equal((await admin.call(project + '/ban', 'POST', moderationBody(p, reason))).status, 200);
  assert.equal((await sam.call(`projects/${id}`)).body.ban_reason, reason);
  assert.equal((await go('/uploads/' + res.body.screenshot)).status, 404);
  assert.equal((await rev.call('review')).body.projects.length, 1);
  const approval = { decision: 'approved', hours: 2, tokens: 4, note: 'This works well.' };
  assert.equal((await rev.call(`review/${id}`, 'POST', approval)).status, 409);
  for (const [path, method, body] of [
    ['', 'DELETE'],
    ['', 'PUT', FULL],
    ['/ship', 'POST'],
    ['/screenshot', 'PUT', PNG],
  ])
    assert.equal((await sam.call(`projects/${id}${path}`, method, body)).status, 403);
  const [maker] = (await admin.call('admin/overview?view=people&q=sam')).body.rows;
  await admin.call(person + '/ban', 'POST', moderationBody(maker, 'Contact the organizers.'));
  assert.equal((await sam.call('me')).body.user.ban_reason, 'Contact the organizers.');
  assert.equal((await sam.call('projects', 'POST', FULL)).status, 403);
  assert.equal((await (await signIn('sam')).call('projects')).status, 403);
  assert.equal((await rev.call('review')).body.projects.length, 0);
  assert.equal((await admin.call('admin/overview')).body.counts.paused, 2);
  const [banned] = (await admin.call('admin/overview?view=banned')).body.rows;
  await admin.call(person + '/restore', 'POST', moderationBody(banned, 'Account cleared.'));
  assert.equal((await rev.call('review')).body.projects.length, 1);
  const [held] = (await admin.call('admin/overview?view=paused')).body.rows;
  await admin.call(project + '/restore', 'POST', moderationBody(held, 'Link fixed.'));
  assert.equal((await rev.call('review')).body.projects[0].id, id);
  assert.equal((await go('/uploads/' + res.body.screenshot)).status, 200);
  assert.equal((await admin.call(project + '/ban', 'POST', moderationBody(p))).status, 409);
  assert.equal((await rev.call(`review/${id}`, 'POST', approval)).status, 200);
  assert.equal((await sam.call('me')).body.user.tokens, 4);
  assert.ok(!JSON.stringify((await sam.call('projects')).body).includes('Link fixed.'));
  const history = (await admin.call('admin/overview?view=history')).body.rows;
  assert.deepEqual(
    history.map((r) => r.banned),
    [0, 0, 1, 1]
  );
  assert.equal(history[3].reason, reason);
  assert.equal(history[0].actor, 'admin');
});

test('a banned reviewer loses review access immediately', async () => {
  const rev = await signIn('rev');
  const admin = await signIn('admin');
  const [person] = (await admin.call('admin/overview?view=people&q=rev')).body.rows;
  await admin.call(`admin/people/${person.id}/ban`, 'POST', moderationBody(person));
  assert.equal((await rev.call('review')).status, 403);
  assert.equal((await rev.call('review/1/trust')).status, 403);
  assert.equal((await rev.call('review/1', 'POST', {})).status, 403);
});

test('a ban during shipping stops the submission, and restoring preserves earned tokens', async () => {
  const sam = await signIn('sam');
  const rev = await signIn('rev');
  const admin = await signIn('admin');
  const { id } = await shipped(sam);
  await rev.call(`review/${id}`, 'POST', {
    decision: 'approved',
    hours: 2,
    tokens: 4,
    note: 'Everything works.',
  });
  const [approved] = (await admin.call('admin/overview?view=approved')).body.rows;
  const path = `admin/projects/${id}`;
  const { promise: started, resolve: checking } = Promise.withResolvers();
  const { promise: resume, resolve: finish } = Promise.withResolvers();
  const fetch = world.fetch;
  world.fetch = async (url, init) => {
    if (url.includes('hackatime.hackclub.com')) {
      checking();
      await resume;
    }
    return fetch(url, init);
  };
  app = createApp({
    config: loadConfig({ BASE_URL: base, DATA_DIR: dir, ADMIN_SLACK_IDS: 'UADMIN' }),
    db,
    fetch: world.fetch,
    log: quiet,
  });
  const shipping = sam.call(`projects/${id}/ship`, 'POST');
  await Promise.race([started, shipping]);
  try {
    assert.equal((await admin.call(path + '/ban', 'POST', moderationBody(approved))).status, 200);
  } finally {
    finish();
  }
  assert.equal((await shipping).status, 403);
  const [held] = (await admin.call('admin/overview?view=paused')).body.rows;
  await admin.call(path + '/restore', 'POST', moderationBody(held, 'Cleared by staff.'));
  assert.equal((await sam.call(`projects/${id}`)).body.status, 'approved');
  assert.equal((await sam.call('me')).body.user.tokens, 4);
});

test('admin searches are literal, bounded and exclude deleted projects', async () => {
  const sam = await signIn('sam');
  const admin = await signIn('admin');
  for (let n = 0; n < 13; n++) await sam.call('projects', 'POST', { name: 'Idea ' + n });
  const { body } = await admin.call('admin/overview?view=draft');
  assert.equal(body.rows.length, 12);
  assert.ok(body.more);
  assert.equal((await admin.call('admin/overview?view=draft&page=2')).body.rows.length, 1);
  assert.equal(
    (await admin.call('admin/overview?view=all&q=%27%20OR%201%3D1--')).body.rows.length,
    0
  );
  assert.equal((await admin.call('admin/overview?view=all&q=%231')).body.rows.length, 1);
  assert.equal((await admin.call('admin/overview?view=invalid')).status, 400);
  assert.equal((await admin.call('admin/overview?page=-1')).status, 400);
  const [p] = body.rows;
  await sam.call(`projects/${p.id}`, 'DELETE');
  assert.equal(
    (await admin.call(`admin/projects/${p.id}/ban`, 'POST', moderationBody(p))).status,
    404
  );
  assert.equal((await admin.call('admin/overview')).body.counts.all, 12);
});

test('old catalog links open the stickers section', async () => {
  for (const path of ['/catalog', '/catalog/']) {
    const res = await go(path);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/rewards.html#stickers');
  }
  assert.match(await (await go('/rewards.html')).text(), /<section class="shelf" id="stickers">/);
});

test('only public files are served', async () => {
  for (const ok of [
    '/',
    '/start.html',
    '/guides/',
    '/guides/website.html',
    '/doodles/waving.svg',
    '/stickers/ship.webp',
  ])
    assert.equal((await go(ok)).status, 200, ok);
  for (const no of [
    '/.env',
    '/.git/config',
    '/server/app.js',
    '/package.json',
    '/data/stickers.db',
    '/guides/..%2f.env',
    '/guides/%2e%2e/.env',
    '/guides/..%5c.env',
    '/stickers/../server/db.js',
    '/README.md',
    '/%00',
    '/%',
  ])
    assert.equal((await go(no)).status, 404, no);
  const missing = await go('/nope/deeper', { headers: { accept: 'text/html' } });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /not-found-page/);
  assert.equal(await (await go('/nope.png')).text(), 'Not found.');
});

test('guides include the shared sections and the tested code', async () => {
  for (const g of ['website', 'pygame', 'slack-bot']) {
    const html = await (await go(`/guides/${g}.html`)).text();
    assert.ok(!/<!-- (include|code):/.test(html), g);
    for (const id of ['editor', 'hackatime', 'github', 'readme', 'ai', 'ship'])
      assert.equal(html.split(`id="${id}"`).length, 2, `${g} ${id}`);
    for (const [, id] of html.matchAll(/<li><a href="#([\w-]+)"/g))
      assert.ok(html.includes(`id="${id}"`), `${g} #${id}`);
  }
  assert.match(await (await go('/guides/website.html')).text(), /&lt;h1&gt;Hi, I'm Sam!/);
});

test('what counts as an introduction', () => {
  const m = { type: 'message', user: 'U1', ts: '1', text: "Hi, I'm Sam and I like frogs" };
  assert.ok(isIntro(m));
  assert.ok(isIntro({ ...m, thread_ts: '1' }), 'someone replied to it');
  assert.ok(isIntro({ ...m, text: 'hi' }), 'short is fine');
  for (const no of [{ thread_ts: '0' }, { subtype: 'channel_join' }, { bot_id: 'B1' }])
    assert.ok(!isIntro({ ...m, ...no }));
});

test('the bot ticks off introductions, across pages, and says so once', async () => {
  const now = Date.now() / 1000;
  const sam = await signIn('sam');
  const intro = (user, ago, text = 'Hello everyone, I make synths!') => ({
    type: 'message',
    user,
    ts: String(now - ago),
    text,
  });
  world.messages = [
    intro('UA', 1),
    intro('UB', 2, 'hi'),
    intro('UC', 3),
    intro('UD', 4),
    intro('USAM', 5),
  ];
  await app.slack.readIntros();
  await app.slack.readIntros();
  assert.deepEqual(
    world.dms.map((d) => d.channel),
    ['USAM']
  );
  assert.ok((await sam.call('checklist')).body.items.find((i) => i.id === 'intro').done);
  // someone who said hello before signing in here still gets it
  const uc = await signIn('c');
  assert.ok((await uc.call('checklist')).body.items.find((i) => i.id === 'intro').done);
});

test('the checklist checks channels, Hackatime, projects and the readme', async () => {
  const sam = await signIn('sam');
  world.channels.USAM = ['C1FV67WVB', 'C0266FRGV', 'CNEW1', 'CNEW2'];
  const get = async () =>
    Object.fromEntries((await sam.call('checklist')).body.items.map((i) => [i.id, i]));
  let c = await get();
  assert.deepEqual([c.channels.done, c.channels.note], [false, '2 of 3 joined']);
  assert.match(c.hackatime.note, /No Hackatime account/);
  world.channels.USAM.push('CNEW3');
  world.hackatime.USAM = [['game', 60]];
  await sam.call('projects', 'POST', { name: 'An idea' });
  await go('/go/readme', { headers: { cookie: sam.session } });
  c = await get();
  assert.deepEqual(
    Object.values(c)
      .filter((i) => i.done)
      .map((i) => i.id),
    ['channels', 'hackatime', 'project', 'readme']
  );
  world.channels.USAM = [];
  assert.ok((await get()).channels.done, 'stays ticked after leaving');
});

test('a Slack ID that turns up after signing in is picked up', async () => {
  const sam = await signIn('sam', { slack_id: null });
  assert.equal((await sam.call('me')).body.user.slack, false);
  world.people.sam.slack_id = 'USAM';
  world.channels.USAM = ['C1', 'C2', 'C3'];
  assert.ok((await sam.call('checklist')).body.items.find((i) => i.id === 'channels').done);
  assert.equal((await sam.call('me')).body.user.slack, true);
});

test('Slack being down does not break or tick anything', async () => {
  const sam = await signIn('sam');
  world.slackError = 'internal_error';
  await assert.rejects(app.slack.readIntros());
  const { status, body } = await sam.call('checklist');
  assert.equal(status, 200);
  assert.match(body.items.find((i) => i.id === 'channels').note, /isn't answering/);
  world.slackError = 429;
  await assert.rejects(app.slack.readIntros(), /ratelimited/);
  const before = world.calls.length;
  await assert.rejects(app.slack.readIntros(), /ratelimited/);
  assert.equal(world.calls.length, before, 'waits instead of asking again');
});

test('a draft can be half finished, but shipping needs everything', async () => {
  const sam = await signIn('sam');
  assert.equal((await sam.call('projects', 'POST', { name: '' })).status, 422);
  assert.ok(
    (await sam.call('projects', 'POST', { name: 'x', demo_url: 'javascript:alert(1)' })).body.fields
      .demo_url
  );
  const { body: p } = await sam.call('projects', 'POST', { name: 'Idea' });
  const { status, body } = await sam.call(`projects/${p.id}/ship`, 'POST');
  assert.equal(status, 422);
  assert.deepEqual(Object.keys(body.fields).sort(), [
    'ai_use',
    'code_url',
    'demo_url',
    'description',
    'hackatime',
    'screenshot',
  ]);
});

test('saying you used AI means saying how', async () => {
  const sam = await signIn('sam');
  const { id, res } = await shipped(sam, { ai_use: 'some', ai_details: 'ChatGPT' });
  assert.deepEqual(Object.keys(res.body.fields), ['ai_details']);
  await sam.call(`projects/${id}`, 'PUT', {
    ...FULL,
    ai_use: 'some',
    ai_details: 'ChatGPT helped fix the collision bug',
  });
  assert.equal((await sam.call(`projects/${id}/ship`, 'POST')).status, 200);
});

test('repositories must be public and have a README', async () => {
  const sam = await signIn('sam');
  world.repos['sam/bare'] = false;
  assert.match(
    (await shipped(sam, { code_url: 'https://github.com/sam/hidden' })).res.body.fields.code_url,
    /public/
  );
  assert.match(
    (await shipped(sam, { code_url: 'https://github.com/sam/bare' })).res.body.fields.code_url,
    /README/
  );
});

test('shipping, review, tokens, and shipping an update', async () => {
  const sam = await signIn('sam'),
    rev = await signIn('rev');
  const { id, res } = await shipped(sam);
  assert.equal(res.body.status, 'shipped');
  assert.equal(res.body.shipped_seconds, 7200);
  assert.equal((await sam.call(`projects/${id}`, 'PUT', FULL)).status, 409, 'locked');
  assert.equal((await sam.call(`projects/${id}/ship`, 'POST')).status, 409, 'not twice');
  assert.equal((await sam.call('review')).status, 403);
  assert.equal(
    (
      await sam.call(`review/${id}`, 'POST', {
        decision: 'approved',
        hours: 2,
        tokens: 999,
        note: 'I am great at this',
      })
    ).status,
    403
  );

  assert.equal((await rev.call('review')).body.projects[0].id, id);
  assert.deepEqual(
    Object.keys(
      (
        await rev.call(`review/${id}`, 'POST', {
          decision: 'approved',
          hours: '',
          tokens: '1.5',
          note: 'ok',
        })
      ).body.fields
    ).sort(),
    ['hours', 'note', 'tokens']
  );
  const yes = { decision: 'approved', hours: '2', tokens: '20', note: 'Lovely <!channel> game!' };
  assert.equal((await rev.call(`review/${id}`, 'POST', yes)).status, 200);
  assert.equal((await rev.call(`review/${id}`, 'POST', yes)).status, 409, 'only reviewed once');
  assert.equal((await sam.call('me')).body.user.tokens, 20);
  const dm = world.dms.at(-1);
  assert.equal(dm.channel, 'USAM');
  assert.ok(dm.text.includes('20 tokens') && dm.text.includes('&lt;!channel&gt;'));

  assert.equal(
    (await sam.call(`projects/${id}/ship`, 'POST')).status,
    200,
    'can ship more work later'
  );
  assert.equal((await rev.call('review')).body.projects[0].paid_hours, 2);
  await rev.call(`review/${id}`, 'POST', {
    decision: 'rejected',
    tokens: 50,
    note: 'Not enough was added',
  });
  assert.equal((await sam.call('me')).body.user.tokens, 20, 'rejections pay nothing');
});

test('deleting a project: unreviewed ones go for good, reviewed ones keep their tokens', async () => {
  const sam = await signIn('sam'),
    eve = await signIn('eve'),
    rev = await signIn('rev');
  const first = await shipped(sam);
  const { screenshot } = (await sam.call(`projects/${first.id}`)).body;
  assert.equal((await go(`/uploads/${screenshot}`)).status, 200);
  assert.equal((await eve.call(`projects/${first.id}`, 'DELETE')).status, 404);
  assert.equal(
    (await sam.call(`projects/${first.id}`, 'DELETE', undefined, { origin: 'https://evil.test' }))
      .status,
    403
  );
  assert.equal((await rev.call('review')).body.projects.length, 1);
  assert.equal((await sam.call(`projects/${first.id}`, 'DELETE')).status, 200);
  assert.equal((await rev.call('review')).body.projects.length, 0, 'out of the queue');
  assert.equal(
    (
      await rev.call(`review/${first.id}`, 'POST', {
        decision: 'rejected',
        note: 'Too late for this.',
      })
    ).status,
    404
  );
  assert.equal(db.get('SELECT COUNT(*) AS n FROM projects').n, 0);
  assert.equal((await go(`/uploads/${screenshot}`)).status, 404);

  const second = await shipped(sam);
  await rev.call(`review/${second.id}`, 'POST', {
    decision: 'approved',
    hours: 2,
    tokens: 20,
    note: 'Lovely work, well done.',
  });
  await sam.call(`projects/${second.id}/ship`, 'POST'); // an update, waiting for review
  assert.equal((await sam.call(`projects/${second.id}`, 'DELETE')).status, 200);
  assert.equal((await rev.call('review')).body.projects.length, 0);
  assert.deepEqual((await sam.call('projects')).body.projects, []);
  for (const [path, method] of [
    ['', 'GET'],
    ['', 'DELETE'],
    ['', 'PUT'],
    ['/ship', 'POST'],
  ])
    assert.equal(
      (await sam.call(`projects/${second.id}${path}`, method, method === 'PUT' ? FULL : undefined))
        .status,
      404
    );
  assert.equal((await sam.call('me')).body.user.tokens, 20);
});

test('nobody reviews their own project', async () => {
  world.hackatime.UREV = [['game', 3600]];
  const rev = await signIn('rev');
  const { body: p } = await rev.call('projects', 'POST', FULL);
  await rev.call(`projects/${p.id}/screenshot`, 'PUT', PNG);
  await rev.call(`projects/${p.id}/ship`, 'POST');
  assert.equal(
    (
      await rev.call(`review/${p.id}`, 'POST', {
        decision: 'approved',
        hours: 1,
        tokens: 1,
        note: 'Great work, me!',
      })
    ).status,
    403
  );
});

test("other people's projects, other sites and non-pictures are refused", async () => {
  const sam = await signIn('sam'),
    eve = await signIn('eve');
  const { body: p } = await sam.call('projects', 'POST', { name: 'Mine' });
  for (const [path, method, body] of [
    ['', 'GET'],
    ['', 'PUT', { name: 'Stolen' }],
    ['/ship', 'POST'],
    ['/screenshot', 'PUT', PNG],
  ])
    assert.equal((await eve.call(`projects/${p.id}${path}`, method, body)).status, 404);
  assert.equal(
    (await sam.call('projects', 'POST', { name: 'x' }, { origin: 'https://evil.test' })).status,
    403
  );
  assert.equal(
    (await go('/api/projects', { method: 'POST', headers: { cookie: sam.session } })).status,
    403
  );
  assert.equal(
    (await sam.call(`projects/${p.id}/screenshot`, 'PUT', Buffer.from('<svg onload=alert(1)>')))
      .status,
    422
  );
  assert.equal(
    (await sam.call(`projects/${p.id}/screenshot`, 'PUT', Buffer.alloc(5 * 1024 * 1024 + 1)))
      .status,
    413
  );
  assert.equal((await go('/api/projects')).status, 401);
});

const sticker = (n, fields = {}, link = '') => ({
  id: `rec${n}`,
  createdTime: `2026-01-0${n}T00:00:00.000Z`,
  fields: {
    'Sticker Name': `Sticker ${n}`,
    image_preview: [
      { id: `att${n}`, thumbnails: { large: { url: `https://art.test/${n}${link}` } } },
    ],
    ...fields,
  },
});

test('the first request uses saved stickers while Airtable refreshes', async () => {
  const saved = [{ name: 'Saved sticker' }];
  db.run("INSERT INTO meta (key, value) VALUES ('stickers', ?)", JSON.stringify(saved));
  world.airtable = [sticker(1)];
  const first = await (await go('/api/stickers')).json();
  assert.deepEqual(first.stickers, saved);
  const next = await (await go('/api/stickers')).json();
  assert.equal(next.stickers[0].name, 'Sticker 1');
});

test('the sticker list comes from Airtable, without its private columns', async () => {
  world.airtable = [
    sticker(1, { event_URL: 'juice.hackclub.com', Event: 'Juice' }),
    sticker(2, { event_URL: 'javascript:alert(1)' }),
    sticker(3, { 'Not a sticker': true }),
    sticker(4, { 'Added By': 'staff@example.com' }),
    { id: 'rec5', createdTime: '2026-01-05', fields: { 'Sticker Name': 'No picture' } },
  ];
  const res = await (await go('/api/stickers')).text();
  const { stickers } = JSON.parse(res);
  assert.deepEqual(
    stickers.map((s) => s.name),
    ['Sticker 4', 'Sticker 2', 'Sticker 1']
  );
  assert.equal(stickers[2].link, 'https://juice.hackclub.com/');
  assert.equal(stickers[1].link, null);
  assert.ok(
    !res.includes('staff@') &&
      !world.airtableFields.some((f) => /added|owned|edited|notes/i.test(f))
  );
});

test('the sticker API can filter names', async () => {
  world.airtable = [sticker(1), sticker(2), sticker(3)];

  const found = await (await go('/api/stickers?sticker=%20iCkEr%202%20')).json();
  assert.deepEqual(
    found.stickers.map((s) => s.name),
    ['Sticker 2']
  );

  const missing = await (await go('/api/stickers?sticker=not%20here')).json();
  assert.deepEqual(missing, { stickers: [] });

  const all = await (await go('/api/stickers?sticker=%20%20')).json();
  assert.deepEqual(
    all.stickers.map((s) => s.name),
    ['Sticker 3', 'Sticker 2', 'Sticker 1']
  );
});

test('sticker pictures are kept, and expired links are renewed', async () => {
  world.airtable = [sticker(7, {}, '?old')];
  await go('/api/stickers');
  assert.equal((await go('/art/att7')).status, 404);
  world.airtable = [sticker(7)];
  assert.equal((await go('/art/att7')).status, 404, 'not a picture');
  world.art = PNG;
  assert.equal((await go('/art/att7')).headers.get('content-type'), 'image/png');
  const before = world.calls.length;
  assert.equal((await go('/art/att7')).status, 200);
  assert.equal(world.calls.length, before, 'served from our copy');
  assert.equal((await go('/art/attNOPE')).status, 404);
});

test('the sticker page still works when Airtable does not', async () => {
  world.airtable = 500;
  const { stickers } = await (await go('/api/stickers')).json();
  assert.ok(stickers.length > 100 && stickers[0].src.startsWith('/stickers/'));
});

test('the Slack tour is asked to send people back here', async () => {
  const to = new URL((await go('/tour')).headers.get('location'));
  assert.equal(to.searchParams.get('return_to'), `${base}/start.html#shipping`);
});
