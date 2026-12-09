import { load } from 'cheerio';
import { descriptionBlocks, withoutDescriptionLayout } from './description.mjs';
import { lookup } from 'node:dns/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { communityTypes, fetchCommunityJobs } from './community.mjs';

export const hash = (value) => createHash('sha256').update(value).digest('hex');
export function plain(html) {
  const first = load(html || '').text();
  const decoded = /<\/?(?:p|li|div|br|strong|ul|h[1-6])\b/i.test(first)
    ? load(first).text()
    : first;
  return decoded.replace(/\s+/g, ' ').trim();
}
export function canonicalURL(raw) {
  const url = new URL(raw);
  url.hash = '';
  for (const key of [...url.searchParams.keys()])
    if (/^utm_|^(source|ref|referral|gh_src)$/i.test(key))
      url.searchParams.delete(key);
  url.searchParams.sort();
  if (url.hostname === 'jobs.ashbyhq.com')
    url.pathname = url.pathname
      .replace(/\/application\/?$/, '')
      .replace(/\/$/, '');
  if (url.hostname.endsWith('lever.co'))
    url.pathname = url.pathname.replace(/\/apply\/?$/, '').replace(/\/$/, '');
  if (url.hostname === 'boards.greenhouse.io')
    url.hostname = 'job-boards.greenhouse.io';
  return url.href;
}
export function publicJobs(db) {
  const groups = new Map();
  const details = new Map(
    db
      .prepare('SELECT url,body,checked FROM details WHERE body IS NOT NULL')
      .all()
      .map((d) => [d.url, { body: JSON.parse(d.body), checked: d.checked }]),
  );
  const rows = db
    .prepare(
      'SELECT jobs.*,sources.evidence,sources.data AS sourceData FROM jobs JOIN sources ON sources.id=jobs.source WHERE sources.verified=1',
    )
    .all();
  for (const row of rows) {
    const job = JSON.parse(row.data),
      source = JSON.parse(row.sourceData);
    const key = canonicalURL(job.url),
      current = groups.get(key);
    const origin = {
      sourceID: source.id,
      name: source.company,
      url: source.careerURL,
      kind: communityTypes.has(source.type) ? 'community' : 'employer',
    };
    const priority = communityTypes.has(job.ats)
      ? 0
      : job.ats === 'web'
        ? 1
        : 2;
    const origins = current ? [...current.origins, origin] : [origin];
    const firstSeen = Math.min(
      row.firstSeen,
      current?.firstSeen ?? row.firstSeen,
    );
    if (
      !current ||
      priority > current.priority ||
      (priority === current.priority && row.checked > current.row.checked)
    )
      groups.set(key, { job, row, priority, origins, firstSeen });
    else {
      current.origins = origins;
      current.firstSeen = firstSeen;
    }
  }
  return [...groups.entries()].map(
    ([url, { job, row, origins, firstSeen }]) => {
      const cached = job.detailLevel === 'summary' ? details.get(url) : null;
      const detail = cached?.body;
      return {
        ...job,
        ...(detail || {}),
        needsDetailRefresh: !!cached && Date.now() - cached.checked >= 86400000,
        externalID: job.id,
        id: 'posting/' + hash(url).slice(0, 32),
        hash: detail
          ? hash(row.hash + JSON.stringify(withoutDescriptionLayout(detail)))
          : row.hash,
        open: !!row.open,
        firstSeen,
        checked: row.checked,
        evidence: row.evidence,
        origins,
        verification: communityTypes.has(job.ats) ? 'community' : 'employer',
      };
    },
  );
}
const privateIP = (ip) =>
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|::|f[cd]|fe80)/i.test(
    ip,
  );
export async function fetchPublic(url, format = 'text') {
  let current = new URL(url);
  for (let redirect = 0; redirect < 6; redirect++) {
    if (
      current.protocol !== 'https:' ||
      current.username ||
      current.password ||
      (current.port && current.port !== '443')
    )
      throw Error('Use a public HTTPS URL.');
    const addresses = await lookup(current.hostname, { all: true });
    if (!addresses.length || addresses.some((a) => privateIP(a.address)))
      throw Error('Private network addresses are unavailable.');
    const response = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': 'Shoreline/1.0 (personal job search)' },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      current = new URL(response.headers.get('location'), current);
      continue;
    }
    if (!response.ok)
      throw Object.assign(Error('Source returned HTTP ' + response.status), {
        status: response.status,
      });
    const reader = response.body.getReader();
    let length = 0;
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 16 * 1024 * 1024) {
        await reader.cancel();
        throw Error('Source response is too large.');
      }
      chunks.push(value);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    return format === 'json' ? JSON.parse(text) : text;
  }
  throw Error('Too many redirects.');
}
export function openCatalog(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,data TEXT NOT NULL,verified INTEGER DEFAULT 0,evidence TEXT DEFAULT '',checked INTEGER DEFAULT 0,error TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,source TEXT NOT NULL,data TEXT NOT NULL,hash TEXT NOT NULL,open INTEGER DEFAULT 1,missing INTEGER DEFAULT 0,firstSeen INTEGER NOT NULL,checked INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS details(url TEXT PRIMARY KEY,body TEXT,checked INTEGER,error TEXT);
    CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,source TEXT,started INTEGER,finished INTEGER,total INTEGER,error TEXT,snapshot TEXT);
  `);
  return db;
}
export function seed(db, sources) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO sources(id,data) VALUES(?,?)',
  );
  for (const s of sources) insert.run(s.id, JSON.stringify(s));
}
export function sourceFromURL(url, company, careerURL) {
  const u = new URL(url),
    parts = u.pathname.split('/').filter(Boolean);
  let type = 'web',
    board = '';
  if (u.hostname === 'jobs.ashbyhq.com') {
    type = 'ashby';
    board = parts[0];
  }
  if (
    ['job-boards.greenhouse.io', 'boards.greenhouse.io'].includes(u.hostname)
  ) {
    type = 'greenhouse';
    board = parts[0];
  }
  if (['jobs.lever.co', 'jobs.eu.lever.co'].includes(u.hostname)) {
    type = 'lever';
    board = parts[0];
  }
  if (type !== 'web' && !/^[a-zA-Z0-9_-]+$/.test(board || ''))
    throw Error('Invalid employer board.');
  return {
    id:
      type === 'web' ? 'web/' + hash(u.href).slice(0, 20) : type + '/' + board,
    type,
    board,
    company: company || board || u.hostname,
    careerURL: careerURL || url,
    url,
    region: u.hostname === 'jobs.eu.lever.co' ? 'eu' : 'global',
  };
}
function belongs(link, s) {
  try {
    const u = new URL(link);
    // Some employer pages embed the public API URL rather than a hosted board link.
    if (s.type === 'ashby' && u.hostname === 'api.ashbyhq.com')
      return (
        u.pathname.replace(/\/$/, '') === '/posting-api/job-board/' + s.board
      );
    if (s.type === 'greenhouse' && u.hostname === 'boards-api.greenhouse.io')
      return (
        u.pathname.replace(/\/$/, '') === '/v1/boards/' + s.board + '/jobs'
      );
    const inferred = sourceFromURL(u.href);
    return inferred.id === s.id;
  } catch {
    return false;
  }
}
export async function verifySource(s, fetcher = fetchPublic) {
  if (!s.careerURL) throw Error('Employer career-page evidence needed.');
  const base = new URL(s.careerURL);
  if (/\b(ashbyhq|greenhouse|lever)\./.test(base.hostname))
    throw Error(
      'Add the employer’s own career-page URL to verify this source.',
    );
  const queue = [base.href],
    visited = new Set();
  while (queue.length && visited.size < 7) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);
    let html;
    try {
      html = await fetcher(url);
    } catch {
      continue;
    }
    const $ = load(html);
    const links = $('a[href],iframe[src]')
      .toArray()
      .map((el) => {
        try {
          return new URL($(el).attr('href') || $(el).attr('src'), url).href;
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    // Modern career pages often hydrate links from embedded JSON rather than anchors.
    const embedded =
      html.replaceAll('\\/', '/').match(/https:\/\/[^\s"'<>\\]+/g) || [];
    links.push(...embedded.map((value) => value.replace(/&amp;/g, '&')));
    if (s.type === 'web') {
      const target = new URL(s.url);
      if (
        target.hostname === base.hostname &&
        (url === target.href || links.includes(target.href))
      )
        return url;
    } else if (links.some((link) => belongs(link, s))) return url;
    for (const link of links) {
      const next = new URL(link);
      if (
        next.hostname === base.hostname &&
        /career|jobs|openings|positions/i.test(next.pathname) &&
        !visited.has(link)
      )
        queue.push(link);
    }
  }
  throw Error('Could not verify a link from the employer’s career page.');
}
function common(
  s,
  id,
  title,
  description,
  location,
  url,
  applyURL,
  extra = {},
) {
  if (!id || !title || !description || !url)
    throw Error('Posting is missing required fields.');
  return {
    id: s.id + '/' + id,
    sourceID: s.id,
    company: s.company,
    title,
    description: plain(description),
    location: location || 'Not specified',
    url,
    applyURL: applyURL || url,
    ats: s.type,
    workplace: '',
    salary: '',
    published: '',
    ...extra,
    descriptionBlocks: descriptionBlocks(description),
  };
}
export async function fetchJobs(s, fetcher = fetchPublic) {
  if (communityTypes.has(s.type)) return fetchCommunityJobs(s, fetcher);
  if (s.type === 'ashby') {
    const data = await fetcher(
      'https://api.ashbyhq.com/posting-api/job-board/' +
        s.board +
        '?includeCompensation=true',
      'json',
    );
    if (!Array.isArray(data.jobs)) throw Error('Incomplete Ashby response.');
    return data.jobs
      .filter((j) => j.isListed !== false)
      .map((j) =>
        common(
          s,
          new URL(j.jobUrl).pathname.split('/')[2],
          j.title,
          j.descriptionHtml || j.descriptionPlain,
          [j.location, ...(j.secondaryLocations || []).map((l) => l.location)]
            .filter(Boolean)
            .join(' · '),
          j.jobUrl,
          j.applyUrl,
          {
            workplace: j.workplaceType || (j.isRemote ? 'Remote' : ''),
            salary: j.compensation?.compensationTierSummary || '',
            published: j.publishedAt || '',
          },
        ),
      );
  }
  if (s.type === 'greenhouse') {
    const data = await fetcher(
      'https://boards-api.greenhouse.io/v1/boards/' +
        s.board +
        '/jobs?content=true',
      'json',
    );
    if (!Array.isArray(data.jobs))
      throw Error('Incomplete Greenhouse response.');
    return data.jobs
      .filter((j) => j.internal_job_id !== null)
      .map((j) =>
        common(
          s,
          j.id,
          j.title,
          j.content,
          j.location?.name,
          j.absolute_url,
          j.absolute_url,
        ),
      );
  }
  if (s.type === 'lever') {
    const all = [];
    for (let offset = 0; offset < 10000; offset += 100) {
      const data = await fetcher(
        'https://api.' +
          (s.region === 'eu' ? 'eu.' : '') +
          'lever.co/v0/postings/' +
          s.board +
          '?mode=json&limit=100&skip=' +
          offset,
        'json',
      );
      if (!Array.isArray(data)) throw Error('Incomplete Lever response.');
      all.push(
        ...data.map((j) =>
          common(
            s,
            j.id,
            j.text,
            [
              j.description,
              ...(j.lists || []).map((l) => l.text + '\n' + l.content),
              j.additional,
            ].join('\n'),
            j.categories?.allLocations?.join(' · ') || j.categories?.location,
            j.hostedUrl,
            j.applyUrl,
            {
              workplace: j.workplaceType || '',
              salary: j.salaryRange
                ? [
                    j.salaryRange.currency,
                    j.salaryRange.min,
                    '–',
                    j.salaryRange.max,
                    j.salaryRange.interval,
                  ].join(' ')
                : '',
            },
          ),
        ),
      );
      if (data.length < 100) return all;
    }
    throw Error('Pagination exceeded safe limit; previous catalog preserved.');
  }
  const html = await fetcher(s.url);
  const $ = load(html);
  const postings = [];
  function collect(value) {
    if (Array.isArray(value)) {
      value.forEach(collect);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (
      value['@type'] === 'JobPosting' ||
      value['@type']?.includes?.('JobPosting')
    )
      postings.push(value);
    if (value['@graph']) collect(value['@graph']);
  }
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      collect(JSON.parse($(el).text()));
    } catch {}
  });
  if (!postings.length)
    throw Error(
      'This page needs a source adapter. Its original link is available.',
    );
  return postings
    .filter(
      (j) => !j.validThrough || new Date(j.validThrough).getTime() > Date.now(),
    )
    .map((j) => {
      const locations = [j.jobLocation]
        .flat()
        .filter(Boolean)
        .map((l) =>
          [
            l.address?.addressLocality,
            l.address?.addressRegion,
            l.address?.addressCountry,
          ]
            .filter(Boolean)
            .join(', '),
        );
      const salary = j.baseSalary?.value;
      return common(
        s,
        j.identifier?.value || hash(j.url || s.url).slice(0, 20),
        j.title,
        j.description,
        locations.join(' · '),
        j.url || s.url,
        j.url || s.url,
        {
          workplace: j.jobLocationType === 'TELECOMMUTE' ? 'Remote' : '',
          salary: salary
            ? [
                j.baseSalary.currency,
                salary.minValue || salary.value,
                salary.maxValue,
                salary.unitText,
              ]
                .filter(Boolean)
                .join(' ')
            : '',
          published: j.datePosted || '',
        },
      );
    });
}
export function replaceJobs(db, source, jobs, now = Date.now()) {
  if (new Set(jobs.map((j) => j.id)).size !== jobs.length)
    throw Error('Duplicate source identifiers.');
  db.exec('BEGIN IMMEDIATE');
  try {
    // Missing postings require a second complete successful snapshot on another day.
    const previous = db
      .prepare('SELECT id,checked,missing FROM jobs WHERE source=?')
      .all(source.id);
    const seen = new Set(jobs.map((j) => j.id));
    for (const p of previous)
      if (!seen.has(p.id) && now - p.checked >= 20 * 3600000) {
        db.prepare(
          'UPDATE jobs SET missing=missing+1,open=CASE WHEN missing>=1 THEN 0 ELSE open END,checked=?,updated=? WHERE id=?',
        ).run(now, now, p.id);
      }
    for (const j of jobs) {
      const data = JSON.stringify(j),
        digest = hash(JSON.stringify(withoutDescriptionLayout(j)));
      db.prepare(
        `INSERT INTO jobs(id,source,data,hash,firstSeen,checked,updated) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data,hash=excluded.hash,open=1,missing=0,checked=excluded.checked,updated=excluded.updated`,
      ).run(j.id, source.id, data, digest, now, now, now);
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw error;
  }
}
export async function syncSource(db, source, fetcher = fetchPublic) {
  const started = Date.now();
  try {
    const evidence = communityTypes.has(source.type)
      ? source.careerURL
      : await verifySource(source, fetcher);
    const jobs = await fetchJobs(source, fetcher);
    replaceJobs(db, source, jobs);
    db.prepare(
      'UPDATE sources SET verified=1,evidence=?,checked=?,error=? WHERE id=?',
    ).run(evidence, Date.now(), '', source.id);
    db.prepare(
      'INSERT INTO runs(source,started,finished,total,error,snapshot) VALUES(?,?,?,?,?,?)',
    ).run(
      source.id,
      started,
      Date.now(),
      jobs.length,
      '',
      JSON.stringify({ ids: jobs.map((j) => j.id) }),
    );
    return jobs.length;
  } catch (e) {
    db.prepare('UPDATE sources SET error=?,checked=? WHERE id=?').run(
      e.message,
      Date.now(),
      source.id,
    );
    db.prepare(
      'INSERT INTO runs(source,started,finished,total,error) VALUES(?,?,?,?,?)',
    ).run(source.id, started, Date.now(), 0, e.message);
    return 0;
  }
}

// Enrich only shortlisted summaries; keep failed attempts for a day and never replace
// a previously fetched description with an error or an empty response.
export async function enrichJobs(db, ids, fetcher = fetchPublic) {
  const selected = publicJobs(db).filter(
    (j) =>
      ids.includes(j.id) &&
      (j.detailLevel === 'summary' || j.needsDetailRefresh),
  );
  await Promise.all(
    selected.map(async (j) => {
      const url = canonicalURL(j.url),
        previous = db
          .prepare('SELECT checked FROM details WHERE url=?')
          .get(url);
      if (previous && Date.now() - previous.checked < 86400000) return;
      try {
        const u = new URL(url),
          parts = u.pathname.split('/').filter(Boolean);
        let description = '',
          descriptionHTML = '';
        if (
          ['boards.greenhouse.io', 'job-boards.greenhouse.io'].includes(
            u.hostname,
          ) &&
          parts[1] === 'jobs'
        ) {
          const data = await fetcher(
            `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(parts[0])}/jobs/${encodeURIComponent(parts[2])}`,
            'json',
          );
          descriptionHTML = data.content;
          description = plain(descriptionHTML);
        } else if (
          ['jobs.lever.co', 'jobs.eu.lever.co'].includes(u.hostname) &&
          parts.length >= 2
        ) {
          const data = await fetcher(
            `https://api.${u.hostname.includes('.eu.') ? 'eu.' : ''}lever.co/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}?mode=json`,
            'json',
          );
          descriptionHTML = [
            data.description,
            ...(data.lists || []).map(
              (l) => '<h3>' + l.text + '</h3>' + l.content,
            ),
            data.additional,
          ]
            .filter(Boolean)
            .join(' ');
          description = plain(
            [
              data.description,
              ...(data.lists || []).map((l) => l.text + ' ' + l.content),
              data.additional,
            ]
              .filter(Boolean)
              .join(' '),
          );
        } else {
          const html = await fetcher(url),
            $ = load(html);
          const postings = [];
          function collect(v) {
            if (Array.isArray(v)) {
              v.forEach(collect);
              return;
            }
            if (!v || typeof v !== 'object') return;
            if (
              v['@type'] === 'JobPosting' ||
              v['@type']?.includes?.('JobPosting')
            )
              postings.push(v);
            if (v['@graph']) collect(v['@graph']);
          }
          $('script[type="application/ld+json"]').each((_, el) => {
            try {
              collect(JSON.parse($(el).text()));
            } catch {}
          });
          // Never attach an arbitrary job from a multi-posting board to this listing.
          const match =
            postings.find((p) => p.url && canonicalURL(p.url) === url) ||
            (postings.length === 1 ? postings[0] : null);
          descriptionHTML = match?.description;
          description = plain(descriptionHTML);
        }
        if (description.length < 100)
          throw Error('Full description unavailable.');
        db.prepare('INSERT OR REPLACE INTO details VALUES(?,?,?,?)').run(
          url,
          JSON.stringify({
            description,
            detailLevel: 'full',
            descriptionBlocks: descriptionBlocks(descriptionHTML),
          }),
          Date.now(),
          '',
        );
      } catch (e) {
        db.prepare(
          'INSERT INTO details VALUES(?,NULL,?,?) ON CONFLICT(url) DO UPDATE SET checked=excluded.checked,error=excluded.error',
        ).run(url, Date.now(), e.message);
      }
    }),
  );
  return publicJobs(db).filter((j) => ids.includes(j.id));
}
