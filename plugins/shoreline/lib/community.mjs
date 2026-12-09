import { load } from 'cheerio';
import { descriptionBlocks } from './description.mjs';
const plain = (value) =>
  load(String(value || ''))
    .text()
    .replace(/\s+/g, ' ')
    .trim();
export const communityTypes = new Set(['simplify', 'landed', 'hn']);
export const communitySources = [
  ...['New-Grad-Positions', 'Summer2027-Internships'].map((repo) => ({
    id: 'simplify/' + repo,
    type: 'simplify',
    company:
      'Simplify · ' + (repo.startsWith('New') ? 'New grads' : 'Internships'),
    careerURL: 'https://github.com/SimplifyJobs/' + repo,
    url:
      'https://raw.githubusercontent.com/SimplifyJobs/' +
      repo +
      '/dev/.github/scripts/listings.json',
  })),
  {
    id: 'landed/visa-sponsorship',
    type: 'landed',
    company: 'Landed · Visa sponsorship',
    careerURL: 'https://github.com/landedjobs/visa-sponsorship-tech-jobs',
    url: 'https://raw.githubusercontent.com/landedjobs/visa-sponsorship-tech-jobs/main/jobs.json',
  },
  {
    id: 'hn/who-is-hiring',
    type: 'hn',
    company: 'Hacker News · Who is hiring',
    careerURL: 'https://news.ycombinator.com/submitted?id=whoishiring',
    url: 'https://hacker-news.firebaseio.com/v0/user/whoishiring.json',
  },
];
function https(value) {
  const url = new URL(value);
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:' || url.username || url.password)
    throw Error('Invalid listing URL.');
  return url.href;
}
function posting(
  s,
  id,
  company,
  title,
  description,
  location,
  url,
  extra = {},
) {
  if (!id || !company || !title) throw Error('Incomplete community listing.');
  return {
    id: s.id + '/' + id,
    sourceID: s.id,
    company: plain(company),
    title: plain(title),
    description: plain(description),
    location: location || 'Not specified',
    url: https(url),
    applyURL: https(url),
    ats: s.type,
    workplace: '',
    salary: '',
    published: '',
    verification: 'community',
    detailLevel: 'summary',
    ...extra,
    descriptionBlocks: descriptionBlocks(description),
  };
}
export async function fetchCommunityJobs(s, fetcher) {
  if (s.type === 'simplify') {
    const data = await fetcher(s.url, 'json');
    if (!Array.isArray(data)) throw Error('Incomplete Simplify response.');
    return data
      .filter((j) => j.active === true && j.is_visible !== false)
      .map((j) =>
        posting(
          s,
          j.id,
          j.company_name,
          j.title,
          `${j.title}. Locations: ${(j.locations || []).join('; ')}. Community listing summary; full requirements are not provided.`,
          (j.locations || []).join(' · '),
          j.url,
          {
            published: j.date_posted
              ? new Date(j.date_posted * 1000).toISOString()
              : '',
          },
        ),
      );
  }
  if (s.type === 'landed') {
    const data = await fetcher(s.url, 'json');
    if (!Array.isArray(data)) throw Error('Incomplete Landed response.');
    return data.map((j) =>
      posting(
        s,
        j.dedupeKey,
        j.company,
        j.role,
        `${j.role}. Location: ${j.location || ''}. Skills listed by the job board: ${(j.skills || []).join(', ')}. Community listing summary; employer requirements and sponsorship are unverified.`,
        (j.locations || []).join(' · ') || j.location,
        j.applyUrl,
        { workplace: j.remote || '', published: j.posted || '' },
      ),
    );
  }
  if (s.type === 'hn') {
    // Find threads from the publisher's own submitted IDs: no hard-coded month or search-index delay.
    const user = await fetcher(s.url, 'json');
    if (!Array.isArray(user?.submitted))
      throw Error('Incomplete HN publisher response.');
    const threads = [];
    for (const id of user.submitted.slice(0, 30)) {
      const item = await fetcher(
        `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
        'json',
      );
      if (
        item?.by === 'whoishiring' &&
        /^Ask HN: Who is hiring\?/i.test(item.title || '')
      )
        threads.push(item);
      if (threads.length === 2) break;
    }
    if (!threads.length) throw Error('Hiring thread unavailable.');
    const queue = threads.flatMap((t) =>
        (t.kids || []).map((id) => ({ id, parent: t.id })),
      ),
      jobs = [];
    // A failed item rejects the entire snapshot, preserving previously cached listings.
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        while (queue.length) {
          const { id, parent } = queue.shift();
          const j = await fetcher(
            `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
            'json',
          );
          if (!j) throw Error('Incomplete HN comment response.');
          if (j.deleted || j.dead) continue;
          if (j.parent !== parent || j.type !== 'comment' || !j.text)
            throw Error('Invalid HN hiring comment.');
          const header = plain(j.text.split(/<p[ >]/i)[0]);
          const company =
            header.split('|')[0].trim().slice(0, 120) || 'HN hiring post';
          jobs.push(
            posting(
              s,
              j.id,
              company,
              header.slice(0, 240),
              j.text,
              'See hiring post',
              `https://news.ycombinator.com/item?id=${j.id}`,
              {
                published: new Date(j.time * 1000).toISOString(),
                detailLevel: 'recruiter-post',
              },
            ),
          );
        }
      }),
    );
    return jobs;
  }
  throw Error('Unsupported community source.');
}
