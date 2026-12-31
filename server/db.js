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
    CREATE INDEX IF NOT EXISTS projects_review_queue ON projects (status, deleted_at, shipped_at, id);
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
    CREATE INDEX IF NOT EXISTS reviews_by_project ON reviews (project_id, id DESC);
    CREATE INDEX IF NOT EXISTS reviews_by_project_decision ON reviews (project_id, decision);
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
