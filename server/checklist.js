// The five first steps, and how each one is checked. Once ticked, a step stays ticked.
export const ITEMS = ['intro', 'channels', 'hackatime', 'project', 'readme'];

export function createChecklist({ config, db, slack, hackatime }) {
  const recent = new Map(); // user id -> { at, result }, so a page that keeps asking does not hammer Slack
  const done = (user) =>
    new Set(db.all('SELECT item FROM checklist WHERE user_id = ?', user.id).map((r) => r.item));
  const tick = (user, item) => {
    recent.delete(user.id);
    return (
      db.run(
        'INSERT OR IGNORE INTO checklist (user_id, item, done_at) VALUES (?, ?, ?)',
        user.id,
        item,
        Date.now()
      ).changes > 0
    );
  };

  // each returns { done, note }. The note says what is missing, in words the maker can act on
  const checks = {
    async intro(user) {
      if (!slack.on)
        return { note: "The Slack bot isn't switched on yet, so this can't be checked." };
      if (!user.slack_id)
        return {
          note: "We can't see your Slack account yet. Finish joining Slack, then check again.",
        };
      return { done: Boolean(db.get('SELECT 1 FROM intros WHERE slack_id = ?', user.slack_id)) };
    },
    async channels(user) {
      if (!slack.on)
        return { note: "The Slack bot isn't switched on yet, so this can't be checked." };
      if (!user.slack_id)
        return {
          note: "We can't see your Slack account yet. Finish joining Slack, then check again.",
        };
      const n = await slack.extraChannels(user.slack_id);
      return {
        done: n >= config.channelsWanted,
        note: `${Math.min(n, config.channelsWanted)} of ${config.channelsWanted} joined`,
      };
    },
    async hackatime(user) {
      const { state, projects } = await hackatime.projects(user.slack_id);
      if (state === 'ok' && projects.some((p) => p.seconds > 0)) return { done: true };
      return {
        note: {
          ok: 'Your account is there, but no coding time has arrived yet. Type some code for a minute or two.',
          missing:
            'No Hackatime account found yet. Sign in to Hackatime with Slack so we can match you up.',
          private: 'Your Hackatime stats are private. Turn on public stats in its settings.',
          down: "Hackatime isn't answering right now. We'll keep trying.",
        }[state],
      };
    },
    async project(user) {
      return { done: Boolean(db.get('SELECT 1 FROM projects WHERE user_id = ?', user.id)) };
    },
    async readme() {
      return { done: false }; // ticked by /go/readme when they open it
    },
  };

  async function run(user) {
    const already = done(user);
    const ticked = [];
    const items = await Promise.all(
      ITEMS.map(async (id) => {
        if (already.has(id)) return { id, done: true };
        let r;
        try {
          r = await checks[id](user);
        } catch {
          r = { note: "Slack isn't answering right now. We'll keep trying." };
        }
        if (r.done && tick(user, id)) ticked.push(id);
        return { id, done: Boolean(r.done), note: r.done ? undefined : r.note };
      })
    );
    if (ticked.length && items.every((i) => i.done)) {
      await slack.dm(
        user.slack_id,
        `That's your whole Stickers checklist done :yay: Next up, ship your first project: ${config.baseUrl}/dashboard.html`
      );
    }
    return items;
  }

  /** Checks everything that is not ticked yet. Results are reused for a few seconds. */
  function status(user) {
    const last = recent.get(user.id);
    if (last && Date.now() - last.at < 8000) return last.result;
    const result = run(user);
    recent.set(user.id, { at: Date.now(), result });
    if (recent.size > 5000) recent.clear();
    return result;
  }

  /** The bot calls this as soon as it sees an introduction */
  async function onIntro(slackId) {
    for (const user of db.all(
      'SELECT id FROM member_access WHERE slack_id = ? AND ban_reason IS NULL',
      slackId
    )) {
      if (!tick(user, 'intro')) continue;
      await slack.dm(
        slackId,
        `Nice to meet you! I've ticked off your introduction. See what's left: ${config.baseUrl}/dashboard.html`
      );
    }
  }
  return { status, tick, onIntro };
}
