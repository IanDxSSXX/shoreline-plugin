import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openCatalog,
  seed,
  replaceJobs,
  syncSource,
  verifySource,
  fetchJobs,
  sourceFromURL,
} from '../plugins/shoreline/lib/catalog.mjs';
const source = {
  id: 'ashby/example',
  type: 'ashby',
  board: 'example',
  company: 'Example',
  careerURL: 'https://example.test/careers',
};
const job = {
  id: 'ashby/example/one',
  title: 'Backend Engineer',
  description: 'Build systems',
  location: 'San Francisco',
  url: 'https://jobs.ashbyhq.com/example/one',
  applyURL: 'https://jobs.ashbyhq.com/example/one/application',
};
test('source validation requires an exact board relationship', async () => {
  assert.equal(
    await verifySource(
      source,
      async () => '<a href="https://jobs.ashbyhq.com/example">Jobs</a>',
    ),
    source.careerURL,
  );
  await assert.rejects(
    verifySource(
      source,
      async () =>
        '<a href="https://jobs.ashbyhq.com/example-imposter">Jobs</a>',
    ),
  );
  assert.equal(
    await verifySource(
      source,
      async () =>
        '<script>fetch("https://api.ashbyhq.com/posting-api/job-board/example")</script>',
    ),
    source.careerURL,
  );
  await assert.rejects(
    verifySource(
      source,
      async () =>
        '<script>fetch("https://api.ashbyhq.com/posting-api/job-board/example-imposter")</script>',
    ),
  );
});
test('failed source preserves jobs, disappearance requires separated complete observations, reopening retains ID', async () => {
  const db = openCatalog(':memory:');
  seed(db, [source]);
  const start = Date.now();
  replaceJobs(db, source, [job], start);
  await syncSource(db, source, async () => {
    throw Error('outage');
  });
  assert.equal(db.prepare('select open from jobs').get().open, 1);
  replaceJobs(db, source, [], start + 86400000);
  assert.equal(db.prepare('select open from jobs').get().open, 1);
  replaceJobs(db, source, [], start + 86400001);
  assert.equal(db.prepare('select missing from jobs').get().missing, 1);
  replaceJobs(db, source, [], start + 2 * 86400000);
  assert.equal(db.prepare('select open from jobs').get().open, 0);
  replaceJobs(db, source, [job], start + 3 * 86400000);
  assert.equal(db.prepare('select open from jobs').get().open, 1);
  assert.equal(db.prepare('select count(*) n from jobs').get().n, 1);
  db.close();
});
test('Lever pagination completes before replacing catalog', async () => {
  let calls = 0;
  const lever = { ...source, id: 'lever/example', type: 'lever' };
  const rows = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    text: 'Engineer',
    description: 'Build APIs',
    categories: { location: 'SF' },
    hostedUrl: 'https://jobs.lever.co/example/' + i,
    applyUrl: 'https://jobs.lever.co/example/' + i + '/apply',
  }));
  const result = await fetchJobs(lever, async (url) => {
    calls++;
    return url.includes('skip=0') ? rows : [];
  });
  assert.equal(calls, 2);
  assert.equal(result.length, 100);
});
test('structured data supports graph and explicit expiry', async () => {
  const web = sourceFromURL(
    'https://example.test/job',
    'Example',
    'https://example.test/careers',
  );
  const html =
    '<script type="application/ld+json">' +
    JSON.stringify({
      '@graph': [
        {
          '@type': 'JobPosting',
          title: 'Engineer',
          description: 'Build APIs',
          validThrough: '2099-01-01',
          url: web.url,
        },
      ],
    }) +
    '</script>';
  const jobs = await fetchJobs(web, async () => html);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Engineer');
});
test('malformed source responses never become empty snapshots', async () => {
  await assert.rejects(fetchJobs(source, async () => ({ error: 'partial' })));
});

test('canonical URL deduplicates imported and ATS links without changing the public ID', async () => {
  const { publicJobs } = await import('../plugins/shoreline/lib/catalog.mjs');
  const db = openCatalog(':memory:');
  const second = { ...source, id: 'web/example', type: 'web' };
  seed(db, [source, second]);
  db.exec('UPDATE sources SET verified=1');
  replaceJobs(db, source, [{ ...job, ats: 'ashby' }], 100);
  const first = publicJobs(db)[0];
  replaceJobs(
    db,
    second,
    [
      {
        ...job,
        id: 'web/example/one',
        ats: 'web',
        url: job.url + '?utm_source=mail',
      },
    ],
    200,
  );
  const result = publicJobs(db);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, first.id);
  db.close();
});

import { publicJobs, enrichJobs } from '../plugins/shoreline/lib/catalog.mjs';
import {
  communitySources,
  fetchCommunityJobs,
} from '../plugins/shoreline/lib/community.mjs';
import { refreshController } from '../plugins/shoreline/lib/refresh.mjs';
const community = communitySources[0];
const listing = {
  id: 'g1',
  active: true,
  is_visible: true,
  company_name: 'Example',
  title: 'Engineer',
  locations: ['London'],
  url: job.url,
  date_posted: 1700000000,
};
test('community adapters retain provenance, upgrade HTTP links and do not invent sponsorship', async () => {
  const jobs = await fetchCommunityJobs(community, async () => [
    listing,
    { ...listing, id: 'closed', active: false },
    { ...listing, id: 'hidden', is_visible: false },
  ]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].verification, 'community');
  assert.equal(jobs[0].detailLevel, 'summary');
  assert.ok(!jobs[0].description.includes('sponsorship'));
  const http = await fetchCommunityJobs(community, async () => [
    { ...listing, url: 'http://example.test/job' },
  ]);
  assert.equal(http[0].url, 'https://example.test/job');
  await assert.rejects(
    fetchCommunityJobs(community, async () => ({ jobs: [] })),
  );
  const landed = await fetchCommunityJobs(communitySources[2], async () => [
    {
      dedupeKey: 'a',
      company: 'Acme',
      role: 'Engineer',
      applyUrl: 'https://example.test/job',
      skills: [],
    },
  ]);
  assert.equal(landed.length, 1);
});
test('dedup prefers employer evidence even when a community listing is newer and retains both origins', async () => {
  const db = openCatalog(':memory:');
  seed(db, [source, community]);
  db.exec('UPDATE sources SET verified=1');
  replaceJobs(db, source, [{ ...job, ats: 'ashby' }], 200);
  replaceJobs(
    db,
    community,
    await fetchCommunityJobs(community, async () => [listing]),
    100,
  );
  const [result] = publicJobs(db);
  assert.equal(publicJobs(db).length, 1);
  assert.equal(result.verification, 'employer');
  assert.equal(result.origins.length, 2);
  assert.equal(result.firstSeen, 100);
  assert.equal(result.description, 'Build systems');
  db.close();
});
test('HN resolves current publisher threads, keeps top-level posts and fails incomplete snapshots', async () => {
  const hn = communitySources[3];
  const fetcher = async (url) =>
    url === hn.url
      ? { submitted: [3, 2] }
      : url.includes('/3.json')
        ? {
            id: 3,
            by: 'whoishiring',
            title: 'Ask HN: Who is hiring? (Future month)',
            kids: [30],
          }
        : url.includes('/2.json')
          ? {
              id: 2,
              by: 'whoishiring',
              title: 'Ask HN: Who is hiring? (Prior month)',
              kids: [20],
            }
          : url.includes('/30.json')
            ? {
                id: 30,
                parent: 3,
                type: 'comment',
                text: 'Acme | Engineer | Paris<p>Build APIs',
                time: 1700000000,
              }
            : { id: 20, deleted: true };
  const jobs = await fetchCommunityJobs(hn, fetcher);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'Acme');
  assert.ok(jobs[0].description.includes('Build APIs'));
  await assert.rejects(
    fetchCommunityJobs(hn, async (url) =>
      url.includes('/30.json') ? null : fetcher(url),
    ),
  );
});
test('progress survives restarts, concurrent refreshes coalesce and current sources are cached', async () => {
  const db = openCatalog(':memory:');
  seed(db, [source]);
  let calls = 0,
    release;
  const gate = new Promise((r) => (release = r));
  const sync = async (db, s) => {
    calls++;
    await gate;
    replaceJobs(db, s, [{ ...job, ats: 'ashby' }]);
    db.prepare('UPDATE sources SET verified=1,checked=? WHERE id=?').run(
      Date.now(),
      s.id,
    );
    return 1;
  };
  const controller = refreshController(db, sync);
  const first = controller.refresh();
  const second = controller.refresh();
  assert.equal(first, second);
  assert.equal(controller.state.items[0].state, 'running');
  release();
  await first;
  assert.equal(calls, 1);
  assert.equal(controller.state.completed, 1);
  assert.equal(controller.state.newJobs, 1);
  assert.equal(controller.state.cachedJobs, 1);
  const restarted = refreshController(db, sync);
  assert.equal(restarted.state.completed, 1);
  await restarted.refresh();
  assert.equal(calls, 1);
  db.close();
});
test('progress reports failures without closing jobs and interrupts unfinished runs on restart', async () => {
  const db = openCatalog(':memory:');
  seed(db, [source]);
  replaceJobs(db, source, [job]);
  const c = refreshController(db, async () => {
    throw Error('offline');
  });
  await c.refresh();
  assert.equal(c.state.items[0].error, 'offline');
  assert.equal(c.state.completed, 1);
  assert.equal(db.prepare('select open from jobs').get().open, 1);
  const state = {
    ...c.state,
    running: true,
    items: [{ ...c.state.items[0], state: 'running' }],
  };
  db.prepare('UPDATE refresh_state SET body=?').run(JSON.stringify(state));
  const restarted = refreshController(db);
  assert.equal(restarted.state.interrupted, true);
  assert.equal(restarted.state.items[0].state, 'interrupted');
  db.close();
});
test('selected descriptions persist in SQLite; repeated matching does not refetch a failed or successful detail', async () => {
  const db = openCatalog(':memory:');
  seed(db, [community]);
  db.exec('UPDATE sources SET verified=1');
  replaceJobs(
    db,
    community,
    await fetchCommunityJobs(community, async () => [listing]),
  );
  const original = publicJobs(db)[0];
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return (
      '<script type="application/ld+json">' +
      JSON.stringify({
        '@type': 'JobPosting',
        title: 'Engineer',
        description: 'Build secure systems and APIs. '.repeat(8),
      }) +
      '</script>'
    );
  };
  const [enriched] = await enrichJobs(db, [original.id], fetcher);
  assert.equal(enriched.id, original.id);
  assert.equal(enriched.detailLevel, 'full');
  assert.notEqual(enriched.hash, original.hash);
  await enrichJobs(db, [original.id], fetcher);
  assert.equal(calls, 1);
  db.exec('DELETE FROM details');
  const failure = async () => {
    calls++;
    throw Error('offline');
  };
  await enrichJobs(db, [original.id], failure);
  await enrichJobs(db, [original.id], failure);
  assert.equal(calls, 2);
  assert.equal(publicJobs(db)[0].detailLevel, 'summary');
  db.close();
});

test('description layout preserves source paragraphs, headings and bullets without changing matching identity', async () => {
  const { descriptionBlocks, withoutDescriptionLayout } = await import(
    '../plugins/shoreline/lib/description.mjs'
  );
  const blocks = descriptionBlocks(
    '<h2>Responsibilities</h2><p>Build APIs &amp; tools.</p><ul><li>Design reliable services</li><li><p>Work with partners</p></li></ul><p><strong>Qualifications</strong></p><p>Five years of experience.</p>',
  );
  assert.deepEqual(
    blocks.map((b) => [b.kind, b.text]),
    [
      ['heading', 'Responsibilities'],
      ['paragraph', 'Build APIs & tools.'],
      ['bullet', 'Design reliable services'],
      ['bullet', 'Work with partners'],
      ['heading', 'Qualifications'],
      ['paragraph', 'Five years of experience.'],
    ],
  );
  assert.equal(
    descriptionBlocks('&lt;p&gt;One&lt;/p&gt;&lt;p&gt;Two&lt;/p&gt;').length,
    2,
  );
  assert.deepEqual(
    withoutDescriptionLayout({ ...job, descriptionBlocks: blocks }),
    job,
  );
  const db = openCatalog(':memory:');
  seed(db, [source]);
  replaceJobs(db, source, [job], 1000);
  const before = db.prepare('SELECT hash FROM jobs').get().hash;
  replaceJobs(db, source, [{ ...job, descriptionBlocks: blocks }], 2000);
  assert.equal(
    db.prepare('SELECT hash FROM jobs').get().hash,
    before,
    'Presentation-only layout must reuse existing AI caches',
  );
  db.close();
  assert.equal(
    descriptionBlocks('<script>do not execute</script><p>Only text</p>')[0]
      .text,
    'Only text',
  );
});
