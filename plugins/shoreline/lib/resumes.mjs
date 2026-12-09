import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { atomic, writeJSON, json, inside, ROOT } from './workspace.mjs';
import { executable, run } from './process.mjs';
const META = '.shoreline-resume.json';
export function project(ws, name) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name || ''))
    throw Error(
      'Use a resume name with letters, numbers, hyphens or underscores.',
    );
  return inside(path.join(ws.root, 'resumes'), name);
}
function copyProject(source, target) {
  fs.cpSync(source, target, {
    recursive: true,
    filter: (src) => {
      if (fs.lstatSync(src).isSymbolicLink())
        throw Error('Resume projects cannot contain symlinks.');
      return !['build', '.git'].includes(path.basename(src));
    },
  });
}
export function resumeList(ws) {
  return fs
    .readdirSync(path.join(ws.root, 'resumes'))
    .filter((n) => !n.startsWith('.'))
    .flatMap((name) => {
      const p = project(ws, name),
        f = path.join(p, META);
      return fs.existsSync(f) ? [{ name, ...json(f), path: p }] : [];
    });
}
export async function importResume(ws, source, name, { main } = {}) {
  const dest = project(ws, name);
  if (fs.existsSync(dest))
    throw Error('A resume with this name already exists.');
  const temp = path.join(ws.state, 'import-' + randomUUID());
  fs.mkdirSync(temp, { mode: 0o700 });
  try {
    const result = await run(
      executable('python3'),
      [
        path.join(ROOT, 'scripts/import_project.py'),
        path.resolve(source),
        temp,
      ],
      { timeout: 30000 },
    );
    const imported = JSON.parse(result.stdout);
    if (main && !imported.mainCandidates.includes(main))
      throw Error(
        'Entry file not found. Candidates: ' +
          imported.mainCandidates.join(', '),
      );
    const meta = {
      version: 1,
      created: new Date().toISOString(),
      main:
        main ||
        (imported.mainCandidates.length === 1
          ? imported.mainCandidates[0]
          : null),
      mainCandidates: imported.mainCandidates,
      parent: null,
      job: null,
    };
    writeJSON(path.join(temp, META), meta);
    fs.renameSync(temp, dest);
    const snapshot = checkpoint(ws, name, 'Imported project');
    return { name, ...imported, main: meta.main, snapshot };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
export function newResume(ws, name) {
  const dest = project(ws, name);
  if (fs.existsSync(dest))
    throw Error('A resume with this name already exists.');
  fs.mkdirSync(path.join(dest, 'sections'), { recursive: true, mode: 0o700 });
  atomic(
    path.join(dest, 'main.tex'),
    '\\documentclass[10pt,letterpaper]{article}\n\\usepackage[margin=0.7in]{geometry}\n\\usepackage[T1]{fontenc}\n\\usepackage{hyperref}\n\\pagestyle{empty}\n\\begin{document}\n\\begin{center}\\LARGE Your name\\end{center}\n\\input{sections/experience.tex}\n\\end{document}\n',
  );
  atomic(
    path.join(dest, 'sections/experience.tex'),
    '% Add only confirmed facts from profile/experience.md.\n\\section*{Experience}\n',
  );
  writeJSON(path.join(dest, META), {
    version: 1,
    created: new Date().toISOString(),
    main: 'main.tex',
    mainCandidates: ['main.tex'],
    parent: null,
    job: null,
  });
  return { name, path: dest, snapshot: checkpoint(ws, name, 'New project') };
}
export function duplicate(ws, base, name, job = null) {
  const source = project(ws, base),
    dest = project(ws, name);
  if (fs.existsSync(dest))
    throw Error('A resume with this name already exists.');
  const metadata = json(path.join(source, META));
  const temp = path.join(ws.state, 'duplicate-' + randomUUID());
  try {
    copyProject(source, temp);
    writeJSON(path.join(temp, META), {
      ...metadata,
      created: new Date().toISOString(),
      parent: base,
      job,
    });
    fs.renameSync(temp, dest);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return {
    name,
    path: dest,
    job,
    snapshot: checkpoint(ws, name, 'Copied from ' + base),
  };
}
export function checkpoint(ws, name, message = 'Before editing') {
  const source = project(ws, name);
  json(path.join(source, META));
  const id =
    new Date().toISOString().replaceAll(/[:.]/g, '-') +
    '-' +
    randomUUID().slice(0, 8);
  const dest = path.join(ws.state, 'resume-history', name, id);
  copyProject(source, path.join(dest, 'project'));
  writeJSON(path.join(dest, 'snapshot.json'), {
    id,
    created: new Date().toISOString(),
    message,
  });
  return id;
}
export function history(ws, name) {
  project(ws, name);
  const root = path.join(ws.state, 'resume-history', name);
  return fs.existsSync(root)
    ? fs
        .readdirSync(root)
        .sort()
        .reverse()
        .map((n) => json(path.join(root, n, 'snapshot.json')))
    : [];
}
function snapshotPath(ws, name, id) {
  if (!history(ws, name).some((s) => s.id === id))
    throw Error('Snapshot not found.');
  return inside(path.join(ws.state, 'resume-history', name), id + '/project');
}
export function restore(ws, name, id) {
  const source = snapshotPath(ws, name, id),
    current = project(ws, name),
    backup = checkpoint(ws, name, 'Before restoring ' + id);
  const temp = path.join(ws.state, 'restore-' + randomUUID()),
    old = path.join(ws.state, 'restore-old-' + randomUUID());
  copyProject(source, temp);
  fs.renameSync(current, old);
  try {
    fs.renameSync(temp, current);
  } catch (e) {
    fs.renameSync(old, current);
    throw e;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  fs.rmSync(old, { recursive: true, force: true });
  return { name, restored: id, backup };
}
export function diff(ws, name, id) {
  const source = snapshotPath(ws, name, id),
    current = project(ws, name);
  // Compare only source files, excluding generated build output.
  const temp = path.join(ws.state, 'diff-' + randomUUID());
  copyProject(current, temp);
  try {
    const result = spawnSync(
      'git',
      ['diff', '--no-index', '--no-ext-diff', '--', source, temp],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    if (result.error) throw result.error;
    if (result.status > 1) throw Error(result.stderr);
    return result.stdout;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
export function setMain(ws, name, main) {
  const p = project(ws, name),
    file = inside(p, main);
  if (!fs.existsSync(file) || !main.endsWith('.tex'))
    throw Error('Choose a .tex file inside the project.');
  const metadata = json(path.join(p, META));
  metadata.main = main;
  writeJSON(path.join(p, META), metadata);
  return { name, main };
}
export async function build(ws, name) {
  const p = project(ws, name),
    metadata = json(path.join(p, META));
  if (!metadata.main)
    throw Error(
      'Multiple entry files. Run resume main ' + name + ' <file.tex> first.',
    );
  inside(p, metadata.main);
  const binary = executable(ws.config.tectonic);
  const temp = path.join(ws.state, 'builds', randomUUID()),
    output = path.join(temp, 'output');
  copyProject(p, path.join(temp, 'project'));
  fs.mkdirSync(output, { recursive: true });
  try {
    const result = await run(
      binary,
      [
        '--untrusted',
        '--keep-logs',
        '--color',
        'never',
        '--outdir',
        output,
        metadata.main,
      ],
      { cwd: path.join(temp, 'project'), timeout: 180000 },
    );
    const basename = path.basename(metadata.main, '.tex') + '.pdf',
      pdf = path.join(output, basename);
    if (!fs.existsSync(pdf) || fs.statSync(pdf).size < 100)
      throw Error('Compiler produced no PDF.');
    const target = path.join(p, 'build', basename);
    atomic(target, fs.readFileSync(pdf));
    atomic(
      path.join(p, 'build/compile.log'),
      result.stdout + '\n' + result.stderr,
    );
    return { name, pdf: target };
  } catch (e) {
    atomic(path.join(p, 'build/compile-error.log'), e.message);
    throw e;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
