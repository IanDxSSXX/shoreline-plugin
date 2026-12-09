import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  init,
  workspace,
  database,
  writeJSON,
  locked,
  brief,
  inside,
} from '../plugins/shoreline/lib/workspace.mjs';
import { seed, replaceJobs } from '../plugins/shoreline/lib/catalog.mjs';
import {
  collect,
  match,
  allJobs,
  validateMatches,
  setStatus,
  search,
} from '../plugins/shoreline/lib/jobs.mjs';
import { preview } from '../plugins/shoreline/lib/preview.mjs';
import {
  importResume,
  duplicate,
  checkpoint,
  history,
  restore,
  diff,
  setMain,
} from '../plugins/shoreline/lib/resumes.mjs';
import { plist, workerDue } from '../plugins/shoreline/lib/schedule.mjs';

const source = {
  id: 'ashby/example',
  type: 'ashby',
  board: 'example',
  company: 'Example',
  careerURL: 'https://example.test/careers',
  enabled: true,
};
const job = {
  id: 'ashby/example/one',
  sourceID: source.id,
  ats: 'ashby',
  title: 'Backend Engineer',
  company: 'Example',
  description: 'Build Python APIs and distributed systems.',
  location: 'San Francisco',
  url: 'https://jobs.ashbyhq.com/example/one',
  applyURL: 'https://jobs.ashbyhq.com/example/one/application',
  workplace: 'Hybrid',
  salary: '',
  descriptionBlocks: [
    { kind: 'paragraph', text: 'Build Python APIs and distributed systems.' },
  ],
};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const p of ['.shoreline', 'profile', 'resumes', 'opportunities'])
    fs.mkdirSync(path.join(root, p));
  writeJSON(path.join(root, '.shoreline/config.json'), {
    version: 1,
    codex: 'codex',
    tectonic: 'tectonic',
    model: null,
    maxJobsPerRun: 40,
    batchSize: 2,
    collectIntervalHours: 24,
  });
  writeJSON(path.join(root, 'profile/sources.json'), [source]);
  fs.writeFileSync(
    path.join(root, 'profile/preferences.md'),
    'Backend jobs in San Francisco.',
  );
  fs.writeFileSync(
    path.join(root, 'profile/experience.md'),
    'Built Python APIs.',
  );
  const ws = workspace(root),
    db = database(ws);
  t.after(() => db.close());
  seed(db, [source]);
  db.exec('UPDATE sources SET verified=1');
  replaceJobs(db, source, [job]);
  return { ws, db };
}
const answer = (jobs) => ({
  matches: jobs.map((j) => ({
    id: j.id,
    decision: 'recommended',
    reason: 'Relevant backend work.',
    tags: ['Python', 'Backend'],
    unknowns: ['Sponsorship'],
    evidence: [{ fact: 'Python APIs', quote: 'Python APIs' }],
  })),
});
test('init creates an independent runtime and VS Code workspace skills; reruns preserve user edits', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'shoreline-init-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const result = init(temp);
  assert.equal(result.schedule, 'off');
  assert.ok(
    fs.existsSync(
      path.join(temp, '.shoreline/runtime/node_modules/cheerio/package.json'),
    ),
  );
  assert.ok(
    fs.existsSync(path.join(temp, '.agents/skills/shoreline-jobs/SKILL.md')),
  );
  fs.writeFileSync(
    path.join(temp, 'profile/preferences.md'),
    'My exact preference',
  );
  assert.equal(init(temp).existing, true);
  assert.equal(
    fs.readFileSync(path.join(temp, 'profile/preferences.md'), 'utf8'),
    'My exact preference',
  );
  const cli = spawnSync(path.join(temp, 'shoreline'), ['help'], {
    encoding: 'utf8',
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /resume import/);
  const other = path.join(temp, 'occupied');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'notes'), 'keep');
  assert.throws(() => init(other), /empty/);
});
test('matching caches unchanged jobs, invalidates preference/model/JD changes without fetching', async (t) => {
  const { ws, db } = fixture(t);
  let calls = 0;
  const classify = async (w, b, j) => {
    calls++;
    return { result: answer(j), usage: [] };
  };
  assert.equal((await match(ws, db, { classify })).matched, 1);
  assert.equal(allJobs(ws, db)[0].match.decision, 'recommended');
  assert.equal((await match(ws, db, { classify })).matched, 0);
  assert.equal(calls, 1);
  fs.appendFileSync(
    path.join(ws.root, 'profile/preferences.md'),
    ' Prefer remote.',
  );
  assert.equal(allJobs(ws, db)[0].match, null);
  await match(ws, db, { classify });
  assert.equal(calls, 2);
  ws.config.model = 'different-model';
  assert.equal(allJobs(ws, db)[0].match, null);
  await match(ws, db, { classify });
  assert.equal(calls, 3);
  replaceJobs(db, source, [
    { ...job, description: job.description + ' Build databases.' },
  ]);
  assert.equal(allJobs(ws, db)[0].match, null);
  await match(ws, db, { classify });
  assert.equal(calls, 4);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 1);
});
test('bad/incomplete model output cannot commit or overwrite validated matches', async (t) => {
  const { ws, db } = fixture(t);
  await assert.rejects(
    match(ws, db, { classify: async () => ({ result: { matches: [] } }) }),
    /incomplete/,
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM matches').get().n, 0);
  const j = allJobs(ws, db)[0],
    a = answer([j]);
  a.matches[0].evidence[0].quote = 'Guaranteed visa sponsorship';
  assert.throws(() => validateMatches(a, [j]), /evidence/);
  await assert.rejects(
    match(ws, db, {
      classify: async (w, b, j) => {
        fs.appendFileSync(
          path.join(ws.root, 'profile/preferences.md'),
          ' New preference.',
        );
        return { result: answer(j) };
      },
    }),
    /changed/,
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM matches').get().n, 0);
});
test('complete cached collection is reused; source outage preserves catalog', async (t) => {
  const { ws, db } = fixture(t);
  let calls = 0;
  const fetcher = async (url) => {
    calls++;
    return url === source.careerURL
      ? '<a href="https://jobs.ashbyhq.com/example">Jobs</a>'
      : {
          jobs: [
            {
              title: job.title,
              descriptionPlain: job.description,
              location: job.location,
              jobUrl: job.url,
              applyUrl: job.applyURL,
            },
          ],
        };
  };
  await collect(ws, db, { fetcher });
  const before = calls;
  await collect(ws, db, { fetcher });
  assert.equal(calls, before);
  const result = await collect(ws, db, {
    force: true,
    fetcher: async () => {
      throw Error('offline');
    },
  });
  assert.ok(result.sources[0].error);
  assert.equal(allJobs(ws, db).length, 1);
});
test('job state creates readable saved artifact and SQL search stays usable', async (t) => {
  const { ws, db } = fixture(t);
  const id = allJobs(ws, db)[0].id;
  await setStatus(ws, db, id, 'saved');
  assert.equal(search(ws, db, { query: 'Python', status: 'saved' }).length, 1);
  assert.equal(search(ws, db, { query: 'Designer' }).length, 0);
  assert.ok(
    fs.existsSync(
      path.join(
        ws.root,
        'opportunities/shortlisted',
        id.split('/')[1],
        'job.md',
      ),
    ),
  );
});
test('preview escapes executable job text and retains full-source paragraphs', (t) => {
  const { ws, db } = fixture(t);
  replaceJobs(db, source, [
    {
      ...job,
      title: '</script><script>alert(1)</script>',
      descriptionBlocks: [
        { kind: 'heading', text: 'Responsibilities' },
        { kind: 'bullet', text: 'Build APIs' },
      ],
    },
  ]);
  const result = preview(ws, db),
    html = fs.readFileSync(result.path, 'utf8');
  assert.ok(!html.includes('</script><script>alert(1)'));
  assert.ok(html.includes('\\u003c/script>'));
  assert.ok(html.includes('Responsibilities'));
  assert.ok(!html.includes('/*SHORELINE_DATA*/'));
});
test('concurrent workers are rejected and stale locks can recover', async (t) => {
  const { ws } = fixture(t);
  await locked(ws, async () => {
    await assert.rejects(
      locked(ws, async () => {}),
      /Another Shoreline/,
    );
  });
  writeJSON(path.join(ws.state, 'worker.lock'), {
    pid: 2147483647,
    token: 'old',
  });
  assert.equal(await locked(ws, async () => 42), 42);
  assert.ok(!fs.existsSync(path.join(ws.state, 'worker.lock')));
});
function zipFixture(ws, kind = 'normal') {
  const zip = path.join(ws.state, kind + '.zip');
  const script = `import zipfile,sys,stat\nz=zipfile.ZipFile(sys.argv[1],'w')\nkind=sys.argv[2]\nif kind=='traversal': z.writestr('../escape.tex','bad')\nelif kind=='symlink':\n i=zipfile.ZipInfo('project/link'); i.external_attr=(stat.S_IFLNK|0o777)<<16; z.writestr(i,'/etc/passwd')\nelse:\n z.writestr('project/main.tex',r'\\documentclass{article}\\begin{document}\\input{cv/experience.tex}\\end{document}')\n z.writestr('project/cv/experience.tex','Built Python APIs.')\n z.writestr('project/style/local.sty','% preserved style')\nz.close()`;
  const r = spawnSync('python3', ['-c', script, zip, kind], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return zip;
}
test('Overleaf ZIP preserves nested files; variants and undo keep originals intact', async (t) => {
  const { ws } = fixture(t);
  const imported = await importResume(ws, zipFixture(ws), 'general');
  assert.equal(imported.files, 3);
  assert.equal(imported.main, 'main.tex');
  assert.ok(
    fs.existsSync(path.join(ws.root, 'resumes/general/style/local.sty')),
  );
  duplicate(ws, 'general', 'tailored', 'posting/example');
  const snap = checkpoint(ws, 'tailored', 'Before edit');
  const file = path.join(ws.root, 'resumes/tailored/cv/experience.tex');
  fs.writeFileSync(file, 'Improved factual wording.');
  assert.match(diff(ws, 'tailored', snap), /Improved factual wording/);
  assert.equal(
    fs.readFileSync(
      path.join(ws.root, 'resumes/general/cv/experience.tex'),
      'utf8',
    ),
    'Built Python APIs.',
  );
  restore(ws, 'tailored', snap);
  assert.equal(fs.readFileSync(file, 'utf8'), 'Built Python APIs.');
  assert.equal(history(ws, 'tailored').length, 3);
  assert.throws(() => setMain(ws, 'general', '../../outside.tex'), /inside/);
});
test('ZIP traversal and symlinks never create a project or escape import staging', async (t) => {
  const { ws } = fixture(t);
  for (const kind of ['traversal', 'symlink'])
    await assert.rejects(importResume(ws, zipFixture(ws, kind), kind));
  assert.ok(!fs.existsSync(path.join(ws.root, 'resumes/traversal')));
  assert.ok(!fs.existsSync(path.join(ws.state, 'escape.tex')));
});
test('schedules are explicit, XML escapes paths, and once-per-period due checks prevent idle AI polling', (t) => {
  const { ws } = fixture(t);
  assert.equal(workerDue(ws), false);
  const xml = plist(
    { ...ws, root: ws.root + ' & x', state: ws.state + ' & x' },
    { time: '09:45' },
  );
  assert.match(xml, /&amp;/);
  assert.match(xml, /<integer>45<\/integer>/);
  assert.throws(() => plist(ws, { time: '25:00' }));
  writeJSON(path.join(ws.state, 'schedule.json'), {
    enabled: true,
    time: '09:00',
    ai: false,
  });
  const now = new Date(2026, 11, 8, 10);
  assert.equal(workerDue(ws, now), true);
  writeJSON(path.join(ws.state, 'worker.json'), { lastAttempt: now.getTime() });
  assert.equal(workerDue(ws, now), false);
  assert.equal(workerDue(ws, new Date(2026, 11, 9, 8)), false);
  assert.equal(workerDue(ws, new Date(2026, 11, 9, 10)), true);
});
