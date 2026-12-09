import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hash } from './catalog.mjs';
import { json, writeJSON, atomic } from './workspace.mjs';
import { executable, system } from './process.mjs';
const escape = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export const scheduleID = (ws) =>
  'day.onemoreapp.shoreline.' + hash(ws.root).slice(0, 12);
export function plist(ws, { time = '09:00', ai = false } = {}) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw Error('Use a 24-hour local time, e.g. 09:00.');
  const [hour, minute] = time.split(':').map(Number),
    label = scheduleID(ws);
  const args = [
    process.execPath,
    path.join(ws.state, 'runtime/scripts/shoreline.mjs'),
    '--workspace',
    ws.root,
    'worker',
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${args.map((a) => '<string>' + escape(a) + '</string>').join('')}</array><key>WorkingDirectory</key><string>${escape(ws.root)}</string><key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict><key>RunAtLoad</key><true/><key>StandardOutPath</key><string>${escape(path.join(ws.state, 'schedule.log'))}</string><key>StandardErrorPath</key><string>${escape(path.join(ws.state, 'schedule-error.log'))}</string><key>EnvironmentVariables</key><dict><key>PATH</key><string>${escape(process.env.PATH || '/usr/bin:/bin')}</string></dict></dict></plist>\n`;
}
export function scheduleStatus(ws) {
  const file = path.join(ws.state, 'schedule.json'),
    config = fs.existsSync(file) ? json(file) : { enabled: false };
  let loaded = false,
    processState = null,
    lastExitCode = null;
  if (process.platform === 'darwin')
    try {
      const output = system('/bin/launchctl', [
        'print',
        `gui/${process.getuid()}/${scheduleID(ws)}`,
      ]);
      loaded = true;
      processState = output.match(/\n\s*state = ([^\n]+)/)?.[1] || null;
      const exit = output.match(/last exit code = (\d+)/)?.[1];
      lastExitCode = exit === undefined ? null : Number(exit);
    } catch {}
  return {
    ...config,
    loaded,
    processState,
    lastExitCode,
    ...(lastExitCode === 78
      ? {
          error:
            'launchd could not open the workspace or log paths. Use a workspace under ~/Developer, or resolve its macOS file-access permissions.',
        }
      : {}),
    label: scheduleID(ws),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
export function schedule(
  ws,
  action,
  { time = '09:00', ai = false, dryRun = false } = {},
) {
  if (action === 'status') return scheduleStatus(ws);
  if (process.platform !== 'darwin')
    throw Error(
      'Managed scheduling currently supports macOS. Run refresh from your OS scheduler on other platforms.',
    );
  const file = path.join(
      os.homedir(),
      'Library/LaunchAgents',
      scheduleID(ws) + '.plist',
    ),
    domain = `gui/${process.getuid()}`;
  if (action === 'enable') {
    const xml = plist(ws, { time, ai });
    if (dryRun) return { path: file, plist: xml };
    const config = { ...ws.config };
    if (ai) config.codex = executable(config.codex);
    writeJSON(path.join(ws.state, 'config.json'), config);
    try {
      system('/bin/launchctl', ['bootout', domain + '/' + scheduleID(ws)]);
    } catch {}
    atomic(file, xml);
    system('/usr/bin/plutil', ['-lint', file]);
    writeJSON(path.join(ws.state, 'schedule.json'), {
      enabled: true,
      time,
      ai,
      enabledAt: new Date().toISOString(),
    });
    try {
      system('/bin/launchctl', ['bootstrap', domain, file]);
    } catch (e) {
      writeJSON(path.join(ws.state, 'schedule.json'), {
        enabled: false,
        time,
        ai,
        error: e.message,
      });
      throw e;
    }
    return scheduleStatus(ws);
  }
  if (!['disable', 'remove'].includes(action))
    throw Error('Use schedule enable, disable, remove or status.');
  const config = scheduleStatus(ws);
  writeJSON(path.join(ws.state, 'schedule.json'), {
    ...config,
    enabled: false,
  });
  try {
    system('/bin/launchctl', ['bootout', domain + '/' + scheduleID(ws)]);
  } catch {}
  if (action === 'remove') fs.rmSync(file, { force: true });
  return scheduleStatus(ws);
}
export function workerDue(ws, now = new Date()) {
  const status = scheduleStatus(ws);
  if (!status.enabled) return false;
  const stateFile = path.join(ws.state, 'worker.json'),
    last = fs.existsSync(stateFile) ? json(stateFile).lastAttempt : 0;
  if (!last) return true;
  const start = new Date(now);
  const [hour, minute] = status.time.split(':').map(Number);
  start.setHours(hour, minute, 0, 0);
  if (now < start) start.setDate(start.getDate() - 1);
  return last < start.getTime();
}
