import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
export function executable(command) {
  if (path.isAbsolute(command)) {
    fs.accessSync(command, fs.constants.X_OK);
    return command;
  }
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const file = path.resolve(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  }
  throw Error(
    command +
      ' was not found on PATH. Install it or set its absolute path in .shoreline/config.json.',
  );
}
export function run(
  command,
  args,
  { cwd, input = '', timeout = 240000, log } = {},
) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: process.env,
    });
    let stdout = '',
      stderr = '',
      timedOut = false;
    const stream = log ? fs.createWriteStream(log, { mode: 0o600 }) : null;
    const stop = () => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout);
    const interrupt = () => stop();
    process.once('SIGTERM', interrupt);
    process.once('SIGINT', interrupt);
    child.stdout.on('data', (v) => {
      stdout = (stdout + v).slice(-2000000);
      stream?.write(v);
    });
    child.stderr.on('data', (v) => {
      stderr = (stderr + v).slice(-20000);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const cleanup = () => {
      clearTimeout(timer);
      stream?.end();
      process.removeListener('SIGTERM', interrupt);
      process.removeListener('SIGINT', interrupt);
    };
    child.on('error', (e) => {
      cleanup();
      reject(e);
    });
    child.on('close', (code) => {
      cleanup();
      if (timedOut)
        reject(Error('Command timed out; cached results were preserved.'));
      else if (code !== 0)
        reject(Error('Command failed (' + code + '): ' + stderr.slice(-2500)));
      else resolve({ stdout, stderr });
    });
  });
}
export function system(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status) throw Error(r.stderr || command + ' failed');
  return r.stdout;
}
