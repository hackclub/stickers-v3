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

test('review queue pages oldest first', async () => {
  const sam = await signIn('sam'),
    rev = await signIn('rev');
  const ids = [];
  for (let i = 0; i < 21; i++) {
    const { id } = await shipped(sam, { name: `Project ${i}` });
    ids.push(id);
  }

  const first = await rev.call('review');
  assert.equal(first.body.total, 21);
  assert.equal(first.body.projects.length, 20);
  assert.deepEqual(
    first.body.projects.map((p) => p.id),
    ids.slice(0, 20)
  );
  assert.ok(first.body.next_cursor);

  const next = await rev.call(`review?cursor=${encodeURIComponent(first.body.next_cursor)}`);
  assert.equal(next.body.projects.length, 1);
  assert.equal(next.body.projects[0].id, ids[20]);
  assert.equal(next.body.next_cursor, null);
  assert.equal((await rev.call('review?cursor=bad')).status, 400);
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
