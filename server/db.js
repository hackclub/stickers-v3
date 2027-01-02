import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      sub TEXT NOT NULL UNIQUE,          -- Hack Club Auth's id for this person
      name TEXT NOT NULL,
      email TEXT,
      slack_id TEXT,
      verification TEXT,
      eligible INTEGER,
      access_token TEXT,                 -- only kept while we are waiting for a Slack ID to appear
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      code_url TEXT NOT NULL DEFAULT '',
      demo_url TEXT NOT NULL DEFAULT '',
      hackatime TEXT NOT NULL DEFAULT '[]', -- JSON list of Hackatime project names
      ai_use TEXT NOT NULL DEFAULT '',      -- '', none, some or most
      ai_details TEXT NOT NULL DEFAULT '',
      screenshot TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft', -- draft, shipped, changes, approved or rejected
      shipped_seconds INTEGER,              -- Hackatime total when it was last shipped
      shipped_at INTEGER,
      created_at INTEGER NOT NULL,
      deleted_at INTEGER                    -- only for reviewed projects: hidden, but tokens and reviews are kept
    );
    CREATE INDEX IF NOT EXISTS projects_by_user ON projects (user_id);
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      reviewer_id INTEGER NOT NULL REFERENCES users(id),
      decision TEXT NOT NULL,               -- approved, changes or rejected
      hours REAL NOT NULL DEFAULT 0,
      tokens INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL,                   -- the maker sees this
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS checklist (
      user_id INTEGER NOT NULL REFERENCES users(id),
      item TEXT NOT NULL,
      done_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, item)
    );
    -- who has introduced themselves: member id and message time only, never the message
    CREATE TABLE IF NOT EXISTS intros (slack_id TEXT PRIMARY KEY, ts TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // databases made before projects could be deleted
  if (
    !db
      .prepare('PRAGMA table_info(projects)')
      .all()
      .some((c) => c.name === 'deleted_at')
  )
    db.exec('ALTER TABLE projects ADD COLUMN deleted_at INTEGER');

  // The latest action on each target decides access. Restoring never erases the earlier reason.
  db.exec(`
    CREATE TABLE IF NOT EXISTS moderation (
      id INTEGER PRIMARY KEY,
      actor_id INTEGER NOT NULL REFERENCES users(id),
      user_id INTEGER REFERENCES users(id),
      project_id INTEGER REFERENCES projects(id),
      banned INTEGER NOT NULL CHECK (banned IN (0, 1)),
      reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
      created_at INTEGER NOT NULL,
      CHECK ((user_id IS NULL) != (project_id IS NULL))
    );
    CREATE INDEX IF NOT EXISTS moderation_by_user ON moderation (user_id, id);
    CREATE INDEX IF NOT EXISTS moderation_by_project ON moderation (project_id, id);
    CREATE INDEX IF NOT EXISTS reviews_by_project ON reviews (project_id);
    CREATE INDEX IF NOT EXISTS reviews_by_time ON reviews (created_at);
    CREATE INDEX IF NOT EXISTS projects_by_shot ON projects (screenshot) WHERE screenshot != '';

    CREATE VIEW IF NOT EXISTS member_access AS
      SELECT u.*, COALESCE(m.id, 0) AS revision, CASE WHEN m.banned THEN m.reason END AS ban_reason
      FROM users u LEFT JOIN moderation m ON m.id =
        (SELECT MAX(id) FROM moderation WHERE user_id = u.id);

    CREATE VIEW IF NOT EXISTS project_access AS
      SELECT p.*, COALESCE(m.id, 0) AS revision, CASE WHEN m.banned THEN m.reason END AS ban_reason,
        u.ban_reason IS NOT NULL AS maker_banned
      FROM projects p JOIN member_access u ON u.id = p.user_id
      LEFT JOIN moderation m ON m.id =
        (SELECT MAX(id) FROM moderation WHERE project_id = p.id)
      WHERE p.deleted_at IS NULL;

    CREATE VIEW IF NOT EXISTS review_queue AS
      SELECT * FROM project_access
      WHERE status = 'shipped' AND ban_reason IS NULL AND NOT maker_banned;
  `);
  // small helpers, with prepared statements reused
  const cache = new Map();
  const q = (sql) => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql);
  return {
    get: (sql, ...a) => q(sql).get(...a),
    all: (sql, ...a) => q(sql).all(...a),
    run: (sql, ...a) => q(sql).run(...a),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    close: () => db.close(),
  };
}
