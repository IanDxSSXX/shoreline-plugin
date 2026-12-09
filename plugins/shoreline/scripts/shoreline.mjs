#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  init,
  workspace,
  database,
  locked,
  writeJSON,
  json,
  VERSION,
} from '../lib/workspace.mjs';
import {
  collect,
  match,
  search,
  getJob,
  setStatus,
  addSource,
} from '../lib/jobs.mjs';
import { preview } from '../lib/preview.mjs';
import * as resumes from '../lib/resumes.mjs';
import { schedule, scheduleStatus, workerDue } from '../lib/schedule.mjs';
import { executable, run } from '../lib/process.mjs';

const help = `Shoreline ${VERSION}
  init --workspace <empty-directory>
  collect [--source <id>] [--force]
  match [--limit 40]
  refresh [--collect-only] [--limit 40]
  preview [--open]
  status | doctor
  config [--model <name>] [--codex <path>] [--tectonic <path>]
  jobs search [query] [--tag <tag>] [--status <status>] [--decision <decision>] [--limit 40]
  jobs show <id> [--enrich]
  jobs set <id> <new|read|saved|archived|applied|interview|rejected|offer>
  sources list
  sources add <board-url> --company <name> --career-url <employer-career-page>
  resume list | new <name>
  resume import <zip|folder|tex> --name <name> [--main <entry.tex>]
  resume duplicate <base> <name> [--job <job-id>]
  resume main <name> <entry.tex>
  resume checkpoint <name> [--message <text>]
  resume history <name> | diff <name> <snapshot> | restore <name> <snapshot>
  resume build <name> [--open]
  schedule enable [--time 09:00] [--ai] [--dry-run]
  schedule status | disable | remove

Use --workspace <directory>, or run ./shoreline inside an initialized workspace.
Preferences: profile/preferences.md. Confirmed experience: profile/experience.md.
Scheduling collects without AI unless --ai is explicitly selected.
`;
const opts = {
  workspace: 'string',
  source: 'string',
  force: 'boolean',
  limit: 'string',
  open: 'boolean',
  tag: 'string',
  status: 'string',
  decision: 'string',
  enrich: 'boolean',
  company: 'string',
  'career-url': 'string',
  name: 'string',
  main: 'string',
  job: 'string',
  message: 'string',
  time: 'string',
  ai: 'boolean',
  'dry-run': 'boolean',
  'collect-only': 'boolean',
  model: 'string',
  codex: 'string',
  tectonic: 'string',
  help: 'boolean',
};
const { values: o, positionals: p } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(
    Object.entries(opts).map(([k, type]) => [k, { type }]),
  ),
});
const [cmd, sub, ...rest] = p,
  progress = (s) => process.stderr.write(s + '\n');
function required(value, label) {
  if (!value) throw Error('Missing ' + label);
  return value;
}
async function open(file) {
  await run(
    process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open',
    [file],
    { timeout: 10000 },
  );
}
async function main() {
  if (!cmd || cmd === 'help' || o.help) return help;
  if (cmd === 'init') return init(required(o.workspace || sub, '--workspace'));
  const ws = workspace(o.workspace || process.cwd());
  if (cmd === 'schedule')
    return schedule(ws, sub, { time: o.time, ai: o.ai, dryRun: o['dry-run'] });
  if (cmd === 'doctor') {
    const checks = {
      node: process.version,
      workspace: ws.root,
      version: VERSION,
    };
    for (const [name, command] of Object.entries({
      codex: ws.config.codex,
      tectonic: ws.config.tectonic,
      python3: 'python3',
    }))
      try {
        checks[name] = executable(command);
      } catch (e) {
        checks[name] = { error: e.message };
      }
    if (typeof checks.codex === 'string')
      try {
        const login = await run(checks.codex, ['login', 'status'], {
          timeout: 10000,
        });
        checks.codexLogin = (login.stdout || login.stderr).trim();
      } catch (e) {
        checks.codexLogin = e.message;
      }
    return checks;
  }
  if (cmd === 'config') {
    const c = { ...ws.config };
    for (const key of ['model', 'codex', 'tectonic'])
      if (o[key])
        c[key] = o[key] === 'default' && key === 'model' ? null : o[key];
    writeJSON(path.join(ws.state, 'config.json'), c);
    return c;
  }
  const db = database(ws);
  try {
    if (cmd === 'status')
      return {
        workspace: ws.root,
        schedule: scheduleStatus(ws),
        sources: db
          .prepare('SELECT id,verified,checked,error FROM sources')
          .all(),
        recent: db
          .prepare('SELECT * FROM activity ORDER BY started DESC LIMIT 10')
          .all(),
      };
    // Read-only catalog queries stay responsive while the collector or model is working.
    if (cmd === 'jobs' && sub === 'search')
      return search(ws, db, {
        query: rest.join(' '),
        status: o.status,
        decision: o.decision,
        tag: o.tag,
        limit: o.limit === undefined ? 40 : Number(o.limit),
      });
    if (cmd === 'jobs' && sub === 'show' && !o.enrich)
      return await getJob(ws, db, required(rest[0], 'job ID'));
    if (cmd === 'resume' && sub === 'list') return resumes.resumeList(ws);
    if (cmd === 'resume' && sub === 'history')
      return resumes.history(ws, rest[0]);
    if (cmd === 'resume' && sub === 'diff')
      return resumes.diff(ws, rest[0], rest[1]);
    return await locked(ws, async () => {
      const limit = o.limit === undefined ? undefined : Number(o.limit);
      let result;
      if (cmd === 'collect')
        result = await collect(ws, db, {
          force: o.force,
          source: o.source,
          progress,
        });
      else if (cmd === 'match')
        result = await match(ws, db, { limit, progress });
      else if (cmd === 'refresh' || cmd === 'worker') {
        if (cmd === 'worker' && !workerDue(ws)) return { skipped: 'Not due' };
        const started = Date.now();
        if (cmd === 'worker')
          writeJSON(path.join(ws.state, 'worker.json'), {
            lastAttempt: started,
            running: true,
          });
        try {
          const collected = await collect(ws, db, {
            // A due calendar run must fetch today's postings even if a manual
            // collection happened yesterday evening (less than 24 hours ago).
            force: cmd === 'worker' || o.force,
            source: o.source,
            progress,
          });
          const withAI =
            cmd === 'worker' ? scheduleStatus(ws).ai : !o['collect-only'];
          result = {
            collection: collected,
            ...(withAI
              ? { matching: await match(ws, db, { limit, progress }) }
              : {}),
          };
          if (cmd === 'worker')
            writeJSON(path.join(ws.state, 'worker.json'), {
              lastAttempt: started,
              finished: Date.now(),
              result,
            });
        } catch (e) {
          if (cmd === 'worker')
            writeJSON(path.join(ws.state, 'worker.json'), {
              lastAttempt: started,
              finished: Date.now(),
              error: e.message,
            });
          throw e;
        }
      } else if (cmd === 'preview') {
        result = preview(ws, db);
        if (o.open) await open(result.path);
        return result;
      } else if (cmd === 'jobs') {
        if (sub === 'search')
          return search(ws, db, {
            query: rest.join(' '),
            status: o.status,
            decision: o.decision,
            tag: o.tag,
            limit: limit ?? 40,
          });
        if (sub === 'show')
          return getJob(ws, db, required(rest[0], 'job ID'), {
            enrich: o.enrich,
          });
        if (sub === 'set')
          result = await setStatus(
            ws,
            db,
            required(rest[0], 'job ID'),
            required(rest[1], 'status'),
          );
        else throw Error('Unknown jobs command.');
      } else if (cmd === 'sources') {
        if (sub === 'list')
          return json(path.join(ws.root, 'profile/sources.json'));
        if (sub === 'add')
          return addSource(
            ws,
            required(rest[0], 'board URL'),
            required(o.company, '--company'),
            required(o['career-url'], '--career-url'),
          );
        throw Error('Unknown sources command.');
      } else if (cmd === 'resume') {
        if (sub === 'list') return resumes.resumeList(ws);
        if (sub === 'new')
          return resumes.newResume(ws, required(rest[0], 'name'));
        if (sub === 'import')
          return resumes.importResume(
            ws,
            required(rest[0], 'source'),
            required(o.name, '--name'),
            { main: o.main },
          );
        if (sub === 'duplicate') {
          if (o.job) await getJob(ws, db, o.job);
          return resumes.duplicate(ws, rest[0], rest[1], o.job);
        }
        if (sub === 'main')
          return resumes.setMain(ws, rest[0], required(rest[1], 'entry file'));
        if (sub === 'checkpoint')
          return { snapshot: resumes.checkpoint(ws, rest[0], o.message) };
        if (sub === 'history') return resumes.history(ws, rest[0]);
        if (sub === 'diff') return resumes.diff(ws, rest[0], rest[1]);
        if (sub === 'restore') return resumes.restore(ws, rest[0], rest[1]);
        if (sub === 'build') {
          const built = await resumes.build(ws, rest[0]);
          if (o.open) await open(built.pdf);
          return built;
        }
        throw Error('Unknown resume command.');
      } else throw Error('Unknown command. Run ./shoreline help.');
      return { ...result, preview: preview(ws, db) };
    });
  } finally {
    try {
      if (['collect', 'match', 'refresh', 'worker'].includes(cmd))
        preview(ws, db);
    } finally {
      db.close();
    }
  }
}
try {
  const result = await main();
  console.log(
    typeof result === 'string' ? result : JSON.stringify(result, null, 2),
  );
} catch (e) {
  console.error('Shoreline: ' + e.message);
  process.exitCode = 1;
}
