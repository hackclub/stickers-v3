import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';
import { createSlack, escapeSlack } from './slack.js';
import { createHackatime } from './hackatime.js';
import { createChecklist } from './checklist.js';
import { createStickers } from './stickers.js';
import { createAdmin } from './admin.js';

const ROOT = join(import.meta.dirname, '..');
const ADMIN_PAGE = join(ROOT, 'admin.html');
const DAY = 24 * 3600 * 1000;
const SESSION_DAYS = 30;
const MAX_SHOT = 5 * 1024 * 1024;

// Only these are ever served. Everything else in the repo (server code, .env, the database) stays private.
const PUBLIC_DIRS = new Set(['baked', 'doodles', 'fonts', 'guides', 'mail', 'slides', 'stickers']);
const PUBLIC_FILES = /^(rewards\.json|[\w-]+\.(html|css|js|svg|png|webp))$/;
const TYPES = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json',
  svg: 'image/svg+xml',
  py: 'text/plain; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  woff2: 'font/woff2',
  bin: 'application/octet-stream',
};

class Oops extends Error {
  constructor(status, message, fields) {
    super(message);
    Object.assign(this, { status, fields });
  }
}
const hash = (s) => createHash('sha256').update(s).digest('hex');
const localPath = (p) =>
  typeof p === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(p) ? p : '/dashboard.html';

function webUrl(s) {
  try {
    const u = new URL(s);
    return ['http:', 'https:'].includes(u.protocol) && u.hostname.includes('.') ? u.href : null;
  } catch {
    return null;
  }
}

/** Works out the picture type from the bytes, not from what the browser claims */
function pictureType(b) {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP')
    return 'webp';
  return null;
}

async function readBody(req, limit) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Oops(413, 'That is too big.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}
async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw new Oops(415, 'Expected JSON.');
  try {
    const v = JSON.parse(await readBody(req, 100_000));
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch (e) {
    if (e instanceof Oops) throw e;
  }
  throw new Oops(400, 'That was not valid JSON.');
}

export function createApp({ config, db, fetch = globalThis.fetch, log = console }) {
  const hackatime = createHackatime({ config, fetch });
  let checklist;
  const slack = createSlack({ config, db, fetch, log, onIntro: (id) => checklist.onIntro(id) });
  checklist = createChecklist({ config, db, slack, hackatime });
  const stickers = createStickers({ config, db, fetch, root: ROOT, webUrl, pictureType, log });
  const uploads = join(config.dataDir, 'uploads');
  const secure = config.baseUrl.startsWith('https:') ? '; Secure' : '';

  // ---------- who is asking ----------
  const cookies = (req) =>
    Object.fromEntries(
      (req.headers.cookie || '')
        .split(/;\s*/)
        .filter(Boolean)
        .map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)])
    );
  const setCookie = (name, value, age) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
  const isReviewer = (user) => Boolean(user.slack_id && config.reviewers.includes(user.slack_id));
  const isAdmin = (user) =>
    Boolean(
      user.slack_id && user.slack_id !== config.devSlackId && config.admins.includes(user.slack_id)
    );
  const admin = createAdmin({ db, isAdmin, Oops });

  async function whoIs(req) {
    const token = cookies(req).session;
    if (!token) return null;
    const user = db.get(
      'SELECT u.* FROM sessions JOIN member_access u ON u.id = sessions.user_id WHERE token_hash = ? AND expires_at > ?',
      hash(token),
      Date.now()
    );
    return user ?? null;
  }
  async function needUser(req) {
    const user = await whoIs(req);
    if (!user) throw new Oops(401, 'You need to sign in first.');
    if (user.ban_reason)
      throw new Oops(403, 'Your Stickers access is paused. Check your dashboard.');
    return user;
  }
  async function needReviewer(req) {
    const user = await needUser(req);
    if (!isReviewer(user)) throw new Oops(403, 'Only reviewers can do that.');
    return user;
  }
  async function needAdmin(req) {
    const user = await needUser(req);
    if (!isAdmin(user)) throw new Oops(403, 'Only admins can do that.');
    return user;
  }

  // ---------- Hack Club Auth ----------
  const redirectUri = `${config.baseUrl}/auth/callback`;
  const authPath = (state) =>
    `/oauth/authorize?${new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile email slack_id verification_status', state })}`;

  // Signing in can take two trips. Auth's sign-up page turns away anyone who is already signed in there, and
  // doesn't send them back. So "join" first asks quietly whether they are ('look'): if so they come straight
  // back, and only people who aren't go to the sign-up page. The cookie remembers which trip this is.
  const packed = (text) => Buffer.from(text).toString('base64url');
  const unpacked = (text) => Buffer.from(text || '', 'base64url').toString();

  function goToAuth(res, trip, next, email = '') {
    if (!config.clientId) throw new Oops(503, 'Sign-in is not set up yet.');
    const state = randomBytes(16).toString('hex');
    res.setHeader(
      'set-cookie',
      setCookie('signin', [state, packed(next), trip, packed(email)].join('.'), 3600)
    );
    const path = {
      peek: () => `${authPath(state)}&prompt=none`,
      look: () => `${authPath(state)}&prompt=none`,
      login: () => authPath(state),
      // The Stickers sign-up also makes their Slack account and joins the sticker channels
      join: () =>
        `/join/stickers?${new URLSearchParams({ ...(email && { email }), return_to: authPath(state) })}`,
    }[trip]();
    redirect(res, config.authUrl + path);
  }
  async function startSignIn(req, res, params, join) {
    const next = localPath(params.get('next'));
    if (join && (await whoIs(req)))
      return redirect(res, next === '/start.html' ? '/dashboard.html' : next);
    goToAuth(res, join ? 'look' : 'login', next, (params.get('email') || '').trim().slice(0, 254));
  }

  /** The Start button. People who have been before go to their projects, everyone else to the walkthrough */
  async function start(req, res) {
    if (await whoIs(req)) return redirect(res, '/dashboard.html');
    if (!config.clientId) return redirect(res, '/start.html');
    goToAuth(res, 'peek', '/start.html');
  }

  async function userInfo(accessToken) {
    const res = await fetch(`${config.authUrl}/oauth/userinfo`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`userinfo said ${res.status}`);
    return res.json();
  }

  async function finishSignIn(req, res, url) {
    const [state, packedNext, trip, email] = (cookies(req).signin || '').split('.');
    const next = localPath(unpacked(packedNext));
    const clear = setCookie('signin', '', 0);
    const error = url.searchParams.get('error');
    if (error && trip === 'look' && state === url.searchParams.get('state')) {
      // not signed in there, or signed in but Auth needs to ask them something first
      return goToAuth(res, error === 'login_required' ? 'join' : 'login', next, unpacked(email));
    }
    if (error && trip === 'peek' && state === url.searchParams.get('state')) {
      // they pressed Start and aren't signed in: that's fine, the walkthrough has a step for it
      res.setHeader('set-cookie', clear);
      return redirect(res, next);
    }
    if (error) {
      res.setHeader('set-cookie', clear);
      return redirect(res, '/start.html?problem=cancelled#profile');
    }
    if (!state || state !== url.searchParams.get('state') || !url.searchParams.get('code')) {
      res.setHeader('set-cookie', clear);
      return redirect(res, '/start.html?problem=expired#profile');
    }
    let info, token;
    try {
      const r = await fetch(`${config.authUrl}/oauth/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: url.searchParams.get('code'),
          redirect_uri: redirectUri,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(`token request said ${body.error || r.status}`);
      token = body.access_token;
      info = await userInfo(token);
      if (!info.sub) throw new Error('userinfo had no sub');
    } catch (e) {
      log.error(`Sign-in failed: ${e.message}`);
      res.setHeader('set-cookie', clear);
      return redirect(res, '/start.html?problem=failed#profile');
    }
    const slackId = info.slack_id || config.devSlackId || null;
    const beenBefore = Boolean(db.get('SELECT 1 FROM users WHERE sub = ?', info.sub));
    const user = db.get(
      `INSERT INTO users (sub, name, email, slack_id, verification, eligible, access_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (sub) DO UPDATE SET name = excluded.name, email = excluded.email, slack_id = COALESCE(excluded.slack_id, slack_id),
         verification = excluded.verification, eligible = excluded.eligible, access_token = excluded.access_token
       RETURNING *`,
      info.sub,
      info.given_name || info.name || 'Hack Clubber',
      info.email ?? null,
      slackId,
      info.verification_status ?? null,
      info.ysws_eligible == null ? null : Number(info.ysws_eligible),
      slackId ? null : token,
      Date.now()
    );
    const session = randomBytes(32).toString('base64url');
    db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    db.run(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      hash(session),
      user.id,
      Date.now() + SESSION_DAYS * DAY
    );
    res.setHeader('set-cookie', [clear, setCookie('session', session, SESSION_DAYS * 24 * 3600)]);
    // the walkthrough is for new people. Anyone else pressing Start goes to their projects
    redirect(res, beenBefore && next === '/start.html' ? '/dashboard.html' : next);
  }

  /** Slack accounts can appear a moment after signing up, so look again if we did not get one */
  async function withSlack(user) {
    if (user.slack_id || !user.access_token) return user;
    try {
      const { slack_id: id } = await userInfo(user.access_token);
      if (id) {
        db.run('UPDATE users SET slack_id = ?, access_token = NULL WHERE id = ?', id, user.id);
        return { ...user, slack_id: id, access_token: null };
      }
    } catch {
      /* try again next time */
    }
    return user;
  }

  // ---------- projects ----------
  const reviewsOf = (id) =>
    db.all(
      'SELECT decision, hours, tokens, note, reviews.created_at, users.name AS reviewer FROM reviews JOIN users ON users.id = reviewer_id WHERE project_id = ? ORDER BY reviews.id DESC',
      id
    );
  const show = ({ user_id, deleted_at, revision, maker_banned, hackatime: h, ...p }) => ({
    ...p,
    hackatime: JSON.parse(h),
    reviews: reviewsOf(p.id),
  });
  const balance = (user) =>
    db.get(
      "SELECT COALESCE(SUM(tokens), 0) AS n FROM reviews JOIN projects ON projects.id = project_id WHERE user_id = ? AND decision = 'approved'",
      user.id
    ).n;

  function ownProject(user, id) {
    const p = db.get('SELECT * FROM project_access WHERE id = ? AND user_id = ?', id, user.id);
    if (!p) throw new Oops(404, "We can't find that project.");
    return p;
  }
  function unlocked(user, id) {
    const p = ownProject(user, id);
    if (p.ban_reason || p.maker_banned)
      throw new Oops(403, 'This project is paused. Check your dashboard for the reason.');
    return p;
  }
  function editable(user, id) {
    const p = unlocked(user, id);
    if (p.status === 'shipped')
      throw new Oops(
        409,
        'This project is waiting for review, so it is locked until a reviewer has looked at it.'
      );
    if (p.status === 'rejected')
      throw new Oops(
        409,
        'This project was rejected, so it cannot be changed. Ask in #stickers-help if you think that is a mistake.'
      );
    return p;
  }

  /** Hide projects with a history so reviews, earned tokens and admin actions are kept. */
  async function remove(user, id) {
    const p = unlocked(user, id);
    if (p.revision || db.get('SELECT 1 FROM reviews WHERE project_id = ?', id)) {
      db.run('UPDATE projects SET deleted_at = ? WHERE id = ?', Date.now(), id);
      return;
    }
    db.run('DELETE FROM projects WHERE id = ?', id);
    if (p.screenshot) await unlink(join(uploads, p.screenshot)).catch(() => {});
  }

  /** Drafts can be saved half finished. Only what has been filled in is checked here. */
  function cleanProject(input) {
    const text = (k, max) =>
      String(input[k] ?? '')
        .trim()
        .slice(0, max);
    const fields = {};
    const out = {
      name: text('name', 80),
      description: text('description', 2000),
      ai_details: text('ai_details', 2000),
    };
    if (!out.name) fields.name = 'Give your project a name.';
    for (const k of ['code_url', 'demo_url']) {
      const raw = text(k, 500);
      out[k] = raw && webUrl(raw);
      if (raw && !out[k]) fields[k] = 'That needs to be a full link, starting with https://';
    }
    out.ai_use = ['none', 'some', 'most'].includes(input.ai_use) ? input.ai_use : '';
    if (out.ai_use === 'none') out.ai_details = '';
    out.hackatime = JSON.stringify(
      [
        ...new Set(
          (Array.isArray(input.hackatime) ? input.hackatime : [])
            .filter((n) => typeof n === 'string' && n)
            .map((n) => n.slice(0, 200))
        ),
      ].slice(0, 20)
    );
    if (Object.keys(fields).length) throw new Oops(422, 'A few things need fixing.', fields);
    return out;
  }

  /** Is this a public GitHub repo with a README? Says yes if GitHub cannot tell us, as a person checks too. */
  async function repoProblem(url) {
    const u = new URL(url);
    if (!/^(www\.)?github\.com$/.test(u.hostname)) return null;
    const [owner, repo] = u.pathname.split('/').filter(Boolean);
    if (!owner || !repo)
      return 'Link to the repository itself, like https://github.com/you/your-project';
    const api = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo.replace(/\.git$/, ''))}`;
    const ask = async (path) => {
      try {
        return (
          await fetch(api + path, {
            headers: { 'user-agent': 'stickers', accept: 'application/vnd.github+json' },
            signal: AbortSignal.timeout(8000),
          })
        ).status;
      } catch {
        return 0;
      }
    };
    if ((await ask('')) === 404)
      return "We can't open that repository. Check the link, and make sure it is public.";
    if ((await ask('/readme')) === 404)
      return 'That repository has no README yet. Add one, then ship again.';
    return null;
  }

  async function ship(user, id) {
    const p = editable(user, id);
    const fields = {};
    if (p.description.length < 30)
      fields.description =
        'Tell us a bit more: what it does and why you made it (30 characters or more).';
    if (!p.code_url) fields.code_url = 'Add the link to your code.';
    if (!p.demo_url) fields.demo_url = 'Add a link where someone can try it.';
    if (!p.screenshot) fields.screenshot = 'Add a screenshot.';
    if (!p.ai_use)
      fields.ai_use = 'Tell us whether you used AI. Any answer is fine, as long as it is true.';
    if (['some', 'most'].includes(p.ai_use) && p.ai_details.length < 20)
      fields.ai_details = 'Say which tools you used and what for (20 characters or more).';
    const names = JSON.parse(p.hackatime);
    if (!names.length) fields.hackatime = 'Pick the Hackatime project that goes with this.';
    let seconds = 0;
    if (names.length) {
      const h = await hackatime.projects(user.slack_id);
      if (h.state !== 'ok')
        fields.hackatime =
          h.state === 'down'
            ? "Hackatime isn't answering right now. Try again in a few minutes."
            : "We can't read your Hackatime stats. Check your account is set up and your stats are public.";
      else {
        seconds = h.projects
          .filter((x) => names.includes(x.name))
          .reduce((a, x) => a + x.seconds, 0);
        if (!seconds) fields.hackatime = 'Those Hackatime projects have no time on them yet.';
      }
    }
    if (p.code_url && !fields.code_url) {
      const problem = await repoProblem(p.code_url);
      if (problem) fields.code_url = problem;
    }
    if (Object.keys(fields).length)
      throw new Oops(422, 'Nearly there! A few things need fixing before you can ship.', fields);
    // Access may have changed while we waited for Hackatime and GitHub.
    unlocked(user, id);
    const { changes } = db.run(
      "UPDATE projects SET status = 'shipped', shipped_at = ?, shipped_seconds = ? WHERE id = ? AND deleted_at IS NULL AND status IN ('draft', 'changes', 'approved')",
      Date.now(),
      Math.round(seconds),
      p.id
    );
    if (!changes) throw new Oops(409, 'This project has already been shipped or deleted.');
    await slack.dm(
      user.slack_id,
      `:ship: *${escapeSlack(p.name)}* is shipped! A reviewer will look at it. We look at thousands of projects, so it might take around a week. I'll message you when it's done.`
    );
    return show(ownProject(user, id));
  }

  // ---------- reviewing ----------
  function queue() {
    return db
      .all(
        `SELECT projects.*, users.name AS maker, users.slack_id AS maker_slack, users.verification, users.eligible,
      (SELECT COALESCE(SUM(hours), 0) FROM reviews WHERE project_id = projects.id AND decision = 'approved') AS paid_hours
      FROM review_queue projects JOIN users ON users.id = user_id ORDER BY shipped_at, projects.id`
      )
      .map(show);
  }

  async function review(reviewer, id, input) {
    const p = db.get(
      'SELECT p.*, users.slack_id AS maker_slack FROM project_access p JOIN users ON users.id = p.user_id WHERE p.id = ?',
      id
    );
    if (!p) throw new Oops(404, "We can't find that project. Its maker may have deleted it.");
    if (p.ban_reason || p.maker_banned) throw new Oops(409, 'This project is paused.');
    if (p.user_id === reviewer.id && !config.dev)
      throw new Oops(403, 'Someone else has to review your own project.');
    const fields = {};
    const { decision } = input;
    if (!['approved', 'changes', 'rejected'].includes(decision))
      fields.decision = 'Choose a decision.';
    const note = String(input.note ?? '')
      .trim()
      .slice(0, 2000);
    if (note.length < 10) fields.note = 'Leave the maker a note. They will read it.';
    const pays = decision === 'approved';
    const hours = pays ? Number(input.hours) : 0,
      tokens = pays ? Number(input.tokens) : 0;
    if (pays && !(input.hours !== '' && hours >= 0 && hours <= 1000))
      fields.hours = 'Enter the hours you are approving.';
    if (
      pays &&
      !(input.tokens !== '' && Number.isInteger(tokens) && tokens >= 0 && tokens <= 100_000)
    )
      fields.tokens = 'Enter a whole number of tokens.';
    if (Object.keys(fields).length) throw new Oops(422, 'A few things need fixing.', fields);
    db.tx(() => {
      if (
        !db.run("UPDATE projects SET status = ? WHERE id = ? AND status = 'shipped'", decision, id)
          .changes
      )
        throw new Oops(409, 'Someone has already reviewed this one.');
      db.run(
        'INSERT INTO reviews (project_id, reviewer_id, decision, hours, tokens, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        reviewer.id,
        decision,
        hours,
        tokens,
        note,
        Date.now()
      );
    });
    const says = {
      approved: `is approved! You earned *${tokens} tokens*.`,
      changes: 'needs a few changes before it can be approved.',
      rejected: 'was rejected.',
    }[decision];
    await slack.dm(
      p.maker_slack,
      `*${escapeSlack(p.name)}* ${says}\n>${escapeSlack(note).replace(/\n/g, '\n>')}\n${config.baseUrl}/dashboard.html`
    );
    return { ok: true };
  }

  // ---------- answering ----------
  function redirect(res, to) {
    res.writeHead(302, { location: to, 'cache-control': 'no-store' }).end();
  }
  function json(res, body, status = 200) {
    res
      .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(body));
  }

  async function sendFile(req, res, path, cache) {
    let info;
    try {
      info = await stat(path);
    } catch {
      /* not there */
    }
    if (!info?.isFile()) throw new Oops(404, 'Not found.');
    const etag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
    const headers = { etag, 'cache-control': cache };
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
    res.writeHead(200, {
      ...headers,
      'content-type': TYPES[path.split('.').pop()] || 'application/octet-stream',
      'content-length': info.size,
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(path)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  /** The not-found page, for people. Missing pictures and scripts just get a line of text. */
  async function sendMissing(req, res) {
    const page = await readFile(join(ROOT, '404.html')).catch(() => 'Not found.');
    res
      .writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      .end(req.method === 'HEAD' ? undefined : page);
  }

  /** Guides share sections, and show code straight from the files in guides/code, so the code is what we test */
  async function sendGuide(req, res, path) {
    const guides = join(ROOT, 'guides');
    const fill = async (text, folder, pattern, make) => {
      const found = [...text.matchAll(pattern)];
      const parts = await Promise.all(
        found.map(async (m) => make(await readFile(join(guides, folder, m[1]), 'utf8')))
      );
      return text.replace(pattern, () => parts.shift());
    };
    let page;
    try {
      page = await readFile(path, 'utf8');
    } catch {
      throw new Oops(404, 'Not found.');
    }
    page = await fill(page, '.', /<!-- include: ([\w-]+\.part) -->\r?\n?/g, (t) => t);
    page = await fill(page, 'code', /<!-- code: ([\w./-]+) -->/g, (t) =>
      t.trimEnd().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    );
    const etag = `"${hash(page).slice(0, 20)}"`;
    const headers = { etag, 'cache-control': 'no-cache' };
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
    res
      .writeHead(200, { ...headers, 'content-type': TYPES.html })
      .end(req.method === 'HEAD' ? undefined : page);
  }

  function publicPath(pathname) {
    let p;
    try {
      p = decodeURIComponent(pathname).slice(1);
    } catch {
      return null;
    }
    if (p === '') p = 'index.html';
    if (p === 'guides/') p = 'guides/index.html';
    const clean = normalize(p).split(sep).join('/');
    if (clean !== p || clean.includes('\0') || clean.split('/').some((s) => s.startsWith('.')))
      return null;
    const ok = clean.includes('/')
      ? PUBLIC_DIRS.has(clean.split('/')[0])
      : PUBLIC_FILES.test(clean);
    return ok ? join(ROOT, clean) : null;
  }

  async function route(req, res) {
    const url = new URL(req.url, config.baseUrl);
    const { pathname } = url;
    const is = (method, path) => req.method === method && pathname === path;
    let m;

    if (pathname === '/guides') return redirect(res, '/guides/');
    if (pathname === '/catalog' || pathname === '/catalog/')
      return redirect(res, '/rewards.html#stickers');
    if (pathname === '/healthz') return json(res, { ok: true });
    if (is('GET', '/auth/start')) return start(req, res);
    if (is('GET', '/auth/login')) return startSignIn(req, res, url.searchParams, false);
    if (is('GET', '/auth/join')) return startSignIn(req, res, url.searchParams, true);
    // the form on the home page. Posted, so the email address stays out of our own links and logs
    if (is('POST', '/auth/join'))
      return startSignIn(req, res, new URLSearchParams(String(await readBody(req, 5000))), true);
    if (is('GET', '/auth/callback')) return finishSignIn(req, res, url);
    if (is('GET', '/tour')) {
      const to = new URL(config.tourUrl);
      to.searchParams.set('return_to', `${config.baseUrl}/start.html#shipping`);
      return redirect(res, to.href);
    }
    if (is('GET', '/go/readme')) {
      const user = await whoIs(req);
      if (user && !user.ban_reason) checklist.tick(user, 'readme');
      return redirect(res, 'https://readme.hackclub.com');
    }
    if (
      (m = pathname.match(/^\/uploads\/([a-f0-9]{32}\.(?:png|jpg|webp))$/)) &&
      ['GET', 'HEAD'].includes(req.method)
    ) {
      const shot = db.get(
        "SELECT 1 FROM project_access WHERE screenshot = ? AND screenshot != '' AND ban_reason IS NULL AND NOT maker_banned",
        m[1]
      );
      if (!shot) throw new Oops(404, 'Not found.');
      return sendFile(req, res, join(uploads, m[1]), 'no-cache');
    }

    if ((m = pathname.match(/^\/art\/(att\w{1,40})$/)) && ['GET', 'HEAD'].includes(req.method)) {
      const bytes = await stickers.picture(m[1]);
      if (!bytes) throw new Oops(404, 'Not found.');
      res.writeHead(200, {
        'content-type': TYPES[pictureType(bytes)],
        'content-length': bytes.length,
        'cache-control': 'public, max-age=31536000, immutable',
      });
      return res.end(req.method === 'HEAD' ? undefined : bytes);
    }

    if (pathname.startsWith('/api/')) {
      // Anything that changes something must come from our own pages
      if (req.method !== 'GET' && req.headers.origin !== new URL(config.baseUrl).origin)
        throw new Oops(403, 'That request did not come from this site.');

      if (is('GET', '/api/me')) {
        const user = await whoIs(req);
        if (user?.ban_reason)
          return json(res, { user: { name: user.name, ban_reason: user.ban_reason } });
        return json(res, {
          user: user && {
            name: user.name,
            slack: Boolean(user.slack_id),
            reviewer: isReviewer(user),
            admin: isAdmin(user),
            verified: user.verification === 'verified',
            tokens: balance(user),
          },
        });
      }
      if (is('GET', '/api/admin/overview'))
        return json(res, admin.overview(await needAdmin(req), url.searchParams));
      if (
        req.method === 'POST' &&
        (m = pathname.match(/^\/api\/admin\/(people|projects)\/(\d{1,15})\/(ban|restore)$/))
      ) {
        await needAdmin(req);
        const input = await readJson(req);
        return json(res, admin.moderate(await needAdmin(req), m[1], Number(m[2]), m[3], input));
      }
      if (is('POST', '/api/logout')) {
        db.run('DELETE FROM sessions WHERE token_hash = ?', hash(cookies(req).session || ''));
        res.setHeader('set-cookie', setCookie('session', '', 0));
        return json(res, { ok: true });
      }
      if (is('GET', '/api/stickers')) {
        const all = await stickers.all();
        const name = url.searchParams.get('sticker')?.trim().toLowerCase();
        return json(res, {
          stickers: name ? all.filter((sticker) => sticker.name.toLowerCase().includes(name)) : all,
        });
      }
      if (is('GET', '/api/checklist'))
        return json(res, { items: await checklist.status(await withSlack(await needUser(req))) });
      if (is('GET', '/api/hackatime'))
        return json(res, await hackatime.projects((await withSlack(await needUser(req))).slack_id));

      if (is('GET', '/api/projects')) {
        const user = await needUser(req);
        return json(res, {
          projects: db
            .all('SELECT * FROM project_access WHERE user_id = ? ORDER BY id DESC', user.id)
            .map(show),
        });
      }
      if (is('POST', '/api/projects')) {
        await needUser(req);
        const p = cleanProject(await readJson(req));
        const user = await needUser(req);
        if (db.get('SELECT COUNT(*) AS n FROM projects WHERE user_id = ?', user.id).n >= 100)
          throw new Oops(409, 'That is a lot of projects! Ask in #stickers-help to add more.');
        const { lastInsertRowid } = db.run(
          'INSERT INTO projects (user_id, name, description, code_url, demo_url, hackatime, ai_use, ai_details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          user.id,
          p.name,
          p.description,
          p.code_url,
          p.demo_url,
          p.hackatime,
          p.ai_use,
          p.ai_details,
          Date.now()
        );
        checklist.tick(user, 'project');
        return json(res, show(ownProject(user, lastInsertRowid)), 201);
      }
      if ((m = pathname.match(/^\/api\/projects\/(\d{1,15})(\/ship|\/screenshot)?$/))) {
        const user = await needUser(req),
          id = Number(m[1]);
        if (!m[2] && req.method === 'GET') return json(res, show(ownProject(user, id)));
        if (!m[2] && req.method === 'DELETE') {
          await remove(user, id);
          return json(res, { ok: true });
        }
        if (!m[2] && req.method === 'PUT') {
          const p = cleanProject(await readJson(req));
          editable(user, id); // after reading, so a slow request cannot edit something shipped meanwhile
          db.run(
            'UPDATE projects SET name = ?, description = ?, code_url = ?, demo_url = ?, hackatime = ?, ai_use = ?, ai_details = ? WHERE id = ?',
            p.name,
            p.description,
            p.code_url,
            p.demo_url,
            p.hackatime,
            p.ai_use,
            p.ai_details,
            id
          );
          return json(res, show(ownProject(user, id)));
        }
        if (m[2] === '/screenshot' && req.method === 'PUT') {
          editable(user, id);
          const bytes = await readBody(req, MAX_SHOT);
          const type = pictureType(bytes);
          if (!type)
            throw new Oops(422, 'Screenshots need to be PNG, JPEG or WebP.', {
              screenshot: 'Screenshots need to be PNG, JPEG or WebP.',
            });
          const name = `${randomBytes(16).toString('hex')}.${type}`;
          await mkdir(uploads, { recursive: true });
          await writeFile(join(uploads, name), bytes);
          let old;
          try {
            old = editable(user, id).screenshot;
          } catch (e) {
            await unlink(join(uploads, name));
            throw e;
          }
          db.run('UPDATE projects SET screenshot = ? WHERE id = ?', name, id);
          if (old) await unlink(join(uploads, old)).catch(() => {});
          return json(res, show(ownProject(user, id)));
        }
        if (m[2] === '/ship' && req.method === 'POST')
          return json(res, await ship(await withSlack(user), id));
      }

      if (is('GET', '/api/review')) {
        await needReviewer(req);
        return json(res, { projects: queue(), tokens_per_hour: config.tokensPerHour });
      }
      if ((m = pathname.match(/^\/api\/review\/(\d{1,15})(\/trust)?$/))) {
        await needReviewer(req);
        const id = Number(m[1]);
        if (m[2] && req.method === 'GET') {
          const maker = db.get(
            'SELECT slack_id FROM review_queue p JOIN users ON users.id = p.user_id WHERE p.id = ?',
            id
          );
          return json(res, {
            trust: maker?.slack_id ? await hackatime.trust(maker.slack_id) : null,
          });
        }
        if (!m[2] && req.method === 'POST') {
          const input = await readJson(req);
          return json(res, await review(await needReviewer(req), id, input));
        }
      }
      throw new Oops(404, 'Not found.');
    }

    if (!['GET', 'HEAD'].includes(req.method)) throw new Oops(405, 'Not allowed.');
    const file = publicPath(pathname);
    if (!file) throw new Oops(404, 'Not found.');
    if (file.toLowerCase() === ADMIN_PAGE.toLowerCase()) {
      const user = await whoIs(req);
      if (!user) return redirect(res, '/auth/login?next=%2Fadmin.html');
      if (user.ban_reason || !isAdmin(user)) return redirect(res, '/dashboard.html');
      res.setHeader(
        'content-security-policy',
        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
      );
      return sendFile(req, res, ADMIN_PAGE, 'private, no-store');
    }
    if (/^\/guides\/[\w-]+\.html$/.test(pathname)) return sendGuide(req, res, file);
    return sendFile(req, res, file, 'no-cache');
  }

  async function handle(req, res) {
    // The site lives at start.hack.club; stickers.hackclub.com is kept only to send old links there.
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (host === 'stickers.hackclub.com') {
      res.writeHead(308, { location: `https://start.hack.club${req.url}` }).end();
      return;
    }
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    try {
      await route(req, res);
    } catch (e) {
      if (!(e instanceof Oops)) log.error(e);
      if (res.headersSent) return res.destroy();
      const status = e.status || 500,
        message =
          e instanceof Oops ? e.message : 'Something broke on our end. Try again in a minute.';
      if (status === 413) res.setHeader('connection', 'close');
      if (req.url.startsWith('/api/')) json(res, { error: message, fields: e.fields }, status);
      else if (status === 404 && req.headers.accept?.includes('text/html'))
        await sendMissing(req, res);
      else res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(message);
    }
  }
  return { handle, slack, checklist };
}
