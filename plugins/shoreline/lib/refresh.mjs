import { publicJobs, syncSource } from './catalog.mjs';
export function refreshController(db, sync = syncSource, now = Date.now) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS refresh_state(id INTEGER PRIMARY KEY,body TEXT NOT NULL)',
  );
  let state = JSON.parse(
    db.prepare('SELECT body FROM refresh_state WHERE id=1').get()?.body ||
      'null',
  );
  const persist = () =>
    db
      .prepare('INSERT OR REPLACE INTO refresh_state VALUES(1,?)')
      .run(JSON.stringify(state));
  if (state?.running) {
    state.running = false;
    state.interrupted = true;
    state.finished = now();
    state.items.forEach((i) => {
      if (['running', 'queued'].includes(i.state)) i.state = 'interrupted';
    });
    persist();
  }
  let active;
  async function run(force = false) {
    const all = db.prepare('SELECT * FROM sources').all();
    const due = all
      .filter(
        (s) =>
          (force || now() - s.checked > (s.error ? 3600000 : 86400000)) &&
          JSON.parse(s.data).careerURL,
      )
      .sort(
        (a, b) =>
          Number(!/^(simplify|landed|hn)\//.test(a.id)) -
          Number(!/^(simplify|landed|hn)\//.test(b.id)),
      );
    if (!due.length) return;
    state = {
      running: true,
      interrupted: false,
      started: now(),
      finished: 0,
      total: due.length,
      completed: 0,
      newJobs: 0,
      updatedJobs: 0,
      cachedSources: all.length - due.length,
      cachedJobs: publicJobs(db).length,
      duplicates: 0,
      items: due.map((s) => ({
        id: s.id,
        name: JSON.parse(s.data).company,
        state: 'queued',
        count: 0,
        error: '',
      })),
    };
    persist();
    const queue = [...due];
    try {
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (queue.length) {
            const row = queue.shift(),
              item = state.items.find((i) => i.id === row.id);
            item.state = 'running';
            persist();
            const before = new Map(
              db
                .prepare('SELECT id,hash FROM jobs WHERE source=?')
                .all(row.id)
                .map((j) => [j.id, j.hash]),
            );
            try {
              item.count = await sync(db, JSON.parse(row.data));
              item.error = db
                .prepare('SELECT error FROM sources WHERE id=?')
                .get(row.id).error;
            } catch (e) {
              item.error = e.message;
            }
            item.state = item.error ? 'failed' : 'complete';
            state.completed++;
            for (const j of db
              .prepare('SELECT id,hash FROM jobs WHERE source=?')
              .all(row.id)) {
              if (!before.has(j.id)) state.newJobs++;
              else if (before.get(j.id) !== j.hash) state.updatedJobs++;
            }
            persist();
          }
        }),
      );
    } finally {
      state.running = false;
      state.finished = now();
      const jobs = publicJobs(db);
      state.cachedJobs = jobs.length;
      state.duplicates =
        db
          .prepare(
            'SELECT count(*) n FROM jobs JOIN sources ON sources.id=jobs.source WHERE sources.verified=1',
          )
          .get().n - jobs.length;
      persist();
      db.prepare('DELETE FROM runs WHERE finished<?').run(
        now() - 30 * 86400000,
      );
    }
  }
  return {
    get state() {
      return state;
    },
    get running() {
      return !!active;
    },
    refresh(force = false) {
      if (active) return active;
      active = run(force).finally(() => {
        active = null;
      });
      return active;
    },
  };
}
