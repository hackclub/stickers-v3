const PAGE = 12;
const active = 'p.ban_reason IS NULL AND NOT p.maker_banned';
const filters = new Map([
  ['all', '1'],
  ['draft', "p.status = 'draft'"],
  ['submitted', "p.status != 'draft'"],
  ['waiting', `${active} AND p.status = 'shipped'`],
  ['changes', `${active} AND p.status = 'changes'`],
  ['decided', `${active} AND p.status IN ('approved', 'rejected')`],
  ['approved', `${active} AND p.status = 'approved'`],
  ['rejected', `${active} AND p.status = 'rejected'`],
  ['paused', `NOT (${active})`],
]);
const countsSql = [...filters]
  .map(([key, where]) => `COUNT(*) FILTER (WHERE ${where}) AS "${key}"`)
  .join(', ');

export function createAdmin({ db, isAdmin, Oops }) {
  function overview(admin, params) {
    const view = params.get('view') ?? 'waiting';
    const q = (params.get('q') || '').trim();
    const page = params.get('page') ?? '1';
    if (!/^[1-9]\d{0,5}$/.test(page) || q.length > 80)
      throw new Oops(400, 'Check your search and page number.');
    const offset = (Number(page) - 1) * PAGE;
    const id = /^#\d{1,15}$/.test(q) ? Number(q.slice(1)) : null;
    let rows;
    if (view === 'history') {
      rows = db.all(
        `SELECT m.user_id, m.project_id, COALESCE(p.name, u.name) AS name,
          a.name AS actor, m.banned, m.reason, m.created_at
         FROM moderation m JOIN users a ON a.id = m.actor_id
         LEFT JOIN users u ON u.id = m.user_id LEFT JOIN projects p ON p.id = m.project_id
         ORDER BY m.id DESC LIMIT ? OFFSET ?`,
        PAGE + 1,
        offset
      );
    } else if (view === 'people' || view === 'banned') {
      rows = db
        .all(
          `SELECT u.id, u.name, u.slack_id, u.created_at, u.revision, u.ban_reason,
          (SELECT COUNT(*) FROM projects WHERE user_id = u.id AND deleted_at IS NULL) AS projects
         FROM member_access u WHERE (? = 'people' OR u.ban_reason IS NOT NULL)
           AND CASE WHEN ? IS NULL THEN instr(lower(u.name), lower(?)) ELSE u.id = ? END
         ORDER BY u.id DESC LIMIT ? OFFSET ?`,
          view,
          id,
          q,
          id,
          PAGE + 1,
          offset
        )
        .map(({ slack_id, ...user }) => ({
          ...user,
          protected: user.id === admin.id || (!user.ban_reason && isAdmin({ slack_id })),
        }));
    } else {
      const where = filters.get(view);
      if (!where) throw new Oops(400, 'Unknown project filter.');
      const order = view === 'waiting' ? 'p.shipped_at, p.id' : 'p.id DESC';
      rows = db
        .all(
          `SELECT p.id, p.name, p.user_id, u.name AS maker, p.created_at, p.status, p.shipped_at,
          p.shipped_seconds, p.revision, p.ban_reason, p.maker_banned,
          (SELECT COUNT(*) FROM reviews WHERE project_id = p.id) AS reviews
         FROM project_access p JOIN users u ON u.id = p.user_id WHERE ${where}
           AND CASE WHEN ? IS NULL THEN instr(lower(p.name), lower(?)) OR instr(lower(u.name), lower(?))
                    ELSE p.id = ? END
         ORDER BY ${order} LIMIT ? OFFSET ?`,
          id,
          q,
          q,
          id,
          PAGE + 1,
          offset
        )
        .map((p) => ({ ...p, protected: p.user_id === admin.id }));
    }
    const counts = db.get(`SELECT ${countsSql} FROM project_access p`);
    const recent = db.all(`
      SELECT p.name AS project, u.name AS reviewer, r.decision, r.tokens, r.hours, r.created_at
      FROM reviews r JOIN projects p ON p.id = r.project_id JOIN users u ON u.id = r.reviewer_id
      WHERE p.deleted_at IS NULL ORDER BY r.created_at DESC, r.id DESC LIMIT 6
    `);
    return { counts, recent, rows: rows.slice(0, PAGE), more: rows.length > PAGE };
  }

  function moderate(admin, kind, id, action, input) {
    const person = kind === 'people';
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 1 || reason.length > 500 || reason.includes('\0'))
      throw new Oops(422, 'Give a reason in 1 to 500 characters.');
    db.tx(() => {
      const target = person
        ? db.get('SELECT * FROM member_access WHERE id = ?', id)
        : db.get('SELECT * FROM project_access WHERE id = ?', id);
      if (!target) throw new Oops(404, 'That person or project is no longer listed.');
      const ban = action === 'ban';
      if (person ? id === admin.id || (ban && isAdmin(target)) : target.user_id === admin.id)
        throw new Oops(403, 'You cannot moderate this account or project.');
      if (
        target.revision !== input.revision ||
        target.created_at !== input.created_at ||
        target.status !== input.status ||
        target.shipped_at !== input.shipped_at ||
        Boolean(target.ban_reason) === ban
      )
        throw new Oops(409, 'This entry changed. Refresh the list and check it again.');
      db.run(
        `INSERT INTO moderation (actor_id, user_id, project_id, banned, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        admin.id,
        person ? id : null,
        person ? null : id,
        Number(ban),
        reason,
        Date.now()
      );
    });
    return { ok: true };
  }

  return { overview, moderate };
}
