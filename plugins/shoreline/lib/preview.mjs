import fs from 'node:fs';
import path from 'node:path';
import { atomic, ROOT } from './workspace.mjs';
import { allJobs } from './jobs.mjs';
export function preview(ws, db) {
  const jobs = allJobs(ws, db)
    .filter((j) => j.open)
    .sort((a, b) => {
      const rank = { recommended: 0, possible: 1, pass: 3 };
      return (
        (rank[a.match?.decision] ?? 2) - (rank[b.match?.decision] ?? 2) ||
        b.firstSeen - a.firstSeen
      );
    });
  const sources = db
    .prepare('SELECT id,error,checked,evidence,data FROM sources')
    .all()
    .filter((s) => JSON.parse(s.data).enabled !== false)
    .map(({ data, ...s }) => s);
  const activity = db
    .prepare(
      'SELECT kind,started,finished,data,error FROM activity ORDER BY started DESC LIMIT 6',
    )
    .all();
  const payload = {
    generated: new Date().toISOString(),
    jobs: jobs.map((j) => ({
      id: j.id,
      title: j.title,
      company: j.company,
      location: j.location,
      workplace: j.workplace,
      salary: j.salary,
      url: j.url,
      applyURL: j.applyURL,
      description: j.description,
      descriptionBlocks: j.descriptionBlocks,
      detailLevel: j.detailLevel,
      firstSeen: j.firstSeen,
      published: j.published,
      status: j.status,
      match: j.match,
      origins: j.origins,
    })),
    total: jobs.length,
    sources,
    activity,
  };
  const safe = JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
  const template = fs.readFileSync(
    path.join(ROOT, 'assets/opportunities.html'),
    'utf8',
  );
  const output = path.join(ws.root, 'opportunities/index.html');
  atomic(
    output,
    template.replace('/*SHORELINE_DATA*/', () => safe),
  );
  return { path: output, jobs: payload.jobs.length, total: jobs.length };
}
