// Optional jobs plugin. Command names, critical units and report paths come from
// local config (filled by the legacy import on an existing private install).
// Nothing here prompts: t3tui confirms. No network calls besides the optional ssh target.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { loadLocal } from './local-config.mjs';

const ACTIONS = new Set(['start', 'stop', 'restart', 'reload']);
const UNIT_RE = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,80}$/;
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,120}$/;
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,32}$/;

function homeOf() { return process.env.T3TUI_HOME || os.homedir(); }
function expand(p, home) { return String(p || '').replace(/^~(?=$|\/)/, home).replaceAll('$HOME', home); }

export function jobsTarget(envHost, jobs) {
  const j = jobs === undefined ? (loadLocal().jobs || null) : jobs;
  const home = homeOf();
  if (j?.binDir && j?.unitsBin && fs.existsSync(path.join(expand(j.binDir, home), j.unitsBin))) {
    return { local: true, label: os.hostname().replace(/\.local$/, ''), jobs: j };
  }
  if (envHost && j?.unitsBin) return { local: false, host: envHost, label: envHost, jobs: j };
  return null;
}
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
function shellPath(tg) {
  const entry = tg.jobs?.pathEntry || '';
  return [entry, '$HOME/.local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].filter(Boolean).join(':');
}
function exec(tg, argv, timeout = 120000) {
  const home = homeOf();
  const cmd = `PATH="${shellPath(tg)}"; export PATH; ${argv.map(q).join(' ')}`;
  const [bin, args] = tg.local
    ? ['/bin/sh', ['-c', cmd.replaceAll('$HOME', home)]]
    : ['/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', tg.host, cmd]];
  return new Promise(res => execFile(bin, args, { encoding: 'utf8', timeout, maxBuffer: 8 << 20 }, (err, o, e) =>
    res({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, out: o || '', err: (e || (err && !e ? err.message : '') || '').trim() })));
}
export async function status(tg) {
  const bin = tg.jobs?.unitsBin;
  if (!bin) return { ok: false, head: '', units: [], err: 'jobs plugin has no status command' };
  const r = await exec(tg, [bin, 'status'], 30000);
  const lines = r.out.split('\n'); const head = lines[0] || '';
  const units = [];
  for (const l of lines.slice(1)) {
    const m = l.match(/^(\S+)\s+runs=(\d+)\s+fail=(\d+)\s+exit=(\S+)\s+(\S+)\s+last=(\S+)/);
    if (m) units.push({ name: m[1], runs: +m[2], fail: +m[3], exit: m[4], state: m[5], last: m[6].replace(/s$/, '') });
  }
  return { ok: r.ok && units.length > 0, head, units, err: r.err };
}
const EXIT = { 1: 'non chargée, délai dépassé ou refus launchd', 2: 'unité inconnue' };
export async function unit(tg, action, name) {
  if (!ACTIONS.has(action)) throw new Error(`action refusée: ${action}`);
  if (!UNIT_RE.test(name)) throw new Error(`nom d'unité refusé: ${name}`);
  const bin = tg.jobs?.unitsBin;
  if (!bin) throw new Error('jobs plugin has no unit command');
  const r = await exec(tg, [bin, action, name], 180000);
  return { ...r, why: r.ok ? '' : (r.err || EXIT[r.code] || `code ${r.code}`) };
}
export async function gatewayRestart(tg, which, { dry = true, reason = '' } = {}) {
  const names = tg.jobs?.gatewayNames || [];
  if (names.length && !names.includes(which)) throw new Error(`gateway refusée: ${which}`);
  if (!names.length && !NAME_RE.test(which)) throw new Error(`gateway refusée: ${which}`);
  const bin = tg.jobs?.gatewayBin;
  if (!bin) throw new Error('jobs plugin has no gateway command');
  const a = [bin, which]; if (dry) a.push('--dry-run'); if (reason) a.push('--reason', reason.slice(0, 200));
  const r = await exec(tg, a, 60000);
  const prefix = tg.jobs?.reportPrefix || '';
  const dir = tg.jobs?.reportDir || '';
  let report = '';
  if (prefix && dir) {
    const rep = await exec(tg, ['/bin/sh', '-c', `ls -t ${q(expand(dir, '$HOME'))}/${prefix}*.txt 2>/dev/null | head -1`], 15000);
    report = rep.out.trim().split('\n')[0] || '';
  }
  return { ...r, report };
}
export function reportAllowed(file, jobs, home = homeOf()) {
  const dir = expand(jobs?.reportDir || '', home);
  const prefix = jobs?.reportPrefix || '';
  if (!dir || !prefix || !file) return false;
  const resolved = path.resolve(file);
  const root = path.resolve(dir);
  const base = path.basename(resolved);
  return (resolved === root || resolved.startsWith(root + path.sep)) && base.startsWith(prefix) && /^[\w.-]+$/.test(base);
}
export async function readReport(tg, file) {
  if (!reportAllowed(file, tg.jobs)) return '';
  return (await exec(tg, ['tail', '-n', '40', file], 15000)).out;
}
export async function kickstart(tg, label, kill = false) {
  if (!LABEL_RE.test(label)) throw new Error(`label refusé: ${label}`);
  return exec(tg, ['/bin/sh', '-c', `launchctl kickstart ${kill ? '-k ' : ''}gui/$(id -u)/${label}`], 60000);
}
export function logAction(cfgdir, line) { try { fs.appendFileSync(path.join(cfgdir, 'actions.log'), `${new Date().toISOString()} jobs ${line}\n`); } catch {} }
export const _test = { UNIT_RE, exec, NAME_RE };
