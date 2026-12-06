// One-time import for machines that already ran the private install.
// Reads the last private tag (v0.4.8) when it is still in this clone and writes
// ~/.config/t3tui/local.json. Values stay in that gitignored file. This module
// does not embed them. A public squashed snapshot has no such tag, so the import
// does nothing there.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEGACY_TAG = 'v0.4.8';

export function homeDir() { return process.env.T3TUI_HOME || os.homedir(); }
export function configDir() {
  if (process.env.T3TUI_CONFIG_DIR) return process.env.T3TUI_CONFIG_DIR;
  const base = process.env.XDG_CONFIG_HOME || path.join(homeDir(), '.config');
  return path.join(base, 't3tui');
}
export function localPath() { return process.env.T3TUI_LOCAL_FILE || path.join(configDir(), 'local.json'); }
export function appDir() {
  return process.env.T3TUI_APPDIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}
function expandHome(raw) {
  if (!raw) return '';
  if (raw === '~') return homeDir();
  if (raw.startsWith('~/')) return path.join(homeDir(), raw.slice(2));
  return raw;
}
/** Existing install directory, only when T3TUI_LEGACY_HOME or T3TUI_PREFIX points at one. */
export function resolveLegacyHome() {
  const raw = process.env.T3TUI_LEGACY_HOME || process.env.T3TUI_PREFIX || '';
  const home = expandHome(raw);
  if (!home) return '';
  try {
    if (!fs.existsSync(home) || !fs.statSync(home).isDirectory()) return '';
  } catch { return ''; }
  const marked = ['t3s.env', path.join('bin', 't3tui'), path.join('shell', 't3-greeting.zsh')].some(rel => fs.existsSync(path.join(home, rel)));
  return marked ? home : '';
}
export function legacyHome() { return resolveLegacyHome(); }

function gitShow(spec) {
  const r = spawnSync('git', ['show', spec], { cwd: appDir(), encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? r.stdout : null;
}
function parseEnv(text) {
  const o = {};
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    o[m[1]] = v;
  }
  return o;
}
function safeName(name) {
  const n = String(name || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,40}$/.test(n) ? n : '';
}
function matchHost(caseText, host) {
  const h = String(host || '').toLowerCase();
  for (const m of String(caseText || '').matchAll(/([^\s)]+)\)\s*n=([A-Za-z0-9_-]+)/g)) {
    for (const g of m[1].split('|')) {
      const re = new RegExp('^' + g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      if (re.test(h)) return m[2].toLowerCase();
    }
  }
  return '';
}

/** Pure extraction. `sources` are file texts from the old tag, never logged. */
export function extractFromSources(sources, { home, hostname = '' } = {}) {
  const main = sources.main || '';
  const rotor = sources.rotor || '';
  const jobs = sources.jobs || '';
  const inst = sources.install || '';
  const patch = {};
  const fleet = main.match(/CONF\.fleet \|\| '([^']*)'/);
  if (fleet?.[1]) patch.fleet = fleet[1].split(/[\s,]+/).filter(Boolean);
  const prov = main.match(/kind === 'cterm'\) \? '([^']+)'/);
  if (prov) patch.defaultClaudeProvider = prov[1];
  const proj = main.match(/\/([^/\n]+)\/i\.test\(p\.title\)/);
  if (proj) patch.preferredProject = proj[1];
  const ro = main.match(/\/([^/\n]+)\/i\.test\(HOSTNAME\)/);
  if (ro) patch.hermesReadOnlyHostPattern = ro[1];
  const tz = main.match(/timeZone: '([^']+)'/);
  if (tz) patch.timezone = tz[1];
  const sourcesLit = [...main.matchAll(/source: '([^']+)'/g)].map(m => m[1]).filter(Boolean);
  if (sourcesLit[0]) patch.runtimeSourceLabel = sourcesLit[0];
  const unlockId = main.match(/kind === 'unlock'\) return P\.filter\(p => p\.id === '([^']+)'\)/);
  const unlockLabel = main.match(/key: 'unlock', label: '([^']+)'/);
  if (unlockId || unlockLabel) {
    if (unlockId) patch.localModelProviderId = unlockId[1];
    if (unlockLabel) patch.localModelLabel = unlockLabel[1];
    const modelPat = main.match(/kind === 'unlock'\) return ms\.find\(m => \/([^/]+)\//);
    if (modelPat) patch.localModelModelPattern = modelPat[1];
  }
  const denyBlock = rotor.match(/export const DENY = \{([\s\S]*?)\n\};/);
  if (denyBlock) {
    const deny = {};
    for (const m of denyBlock[1].matchAll(/(\w+):\s*\[([^\]]*)\]/g)) deny[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map(x => x[1]);
    if (Object.keys(deny).length) patch.rotationDeny = deny;
  }
  const host = rotor.match(/host: '([^']+)'/);
  if (host) patch.healthHostDefault = host[1];
  const acctPat = rotor.match(/const m = \/\^([^/]+)\$\/\.exec/);
  if (acctPat) patch.accountIdPattern = `^${acctPat[1]}$`;
  const launchd = {};
  const rotorLabel = main.match(/getuid\(\)\}\/([^`$]+)`/);
  if (rotorLabel) launchd.rotorLabel = rotorLabel[1];
  const tun = inst.match(/L="([^"]+)"/);
  if (tun) launchd.tunnelLabel = tun[1];
  const soma = inst.match(/LaunchDaemons\/(com\.[A-Za-z0-9.-]+)\.plist/);
  if (soma) launchd.somaxconnLabel = soma[1];
  if (Object.keys(launchd).length) patch.launchd = launchd;
  const unlock = inst.match(/pairs="\$pairs ([A-Za-z0-9-]+):([A-Za-z0-9-]+)"/);
  if (unlock) { patch.hermesUnlockId = unlock[1]; patch.hermesUnlockProfile = unlock[2]; }
  const seat = {};
  const dom = inst.match(/seat\/\$s@([A-Za-z0-9.-]+)/);
  if (dom) seat.emailDomain = dom[1];
  const tok = inst.match(/ANTHROPIC_AUTH_TOKEN":"([^"]+)"/);
  if (tok) seat.authToken = tok[1];
  const seatName = main.match(/!\s*\/\^([^$/]+)\$\/\.test\(seat\)/);
  if (seatName) seat.namePattern = `^${seatName[1]}$`;
  if (Object.keys(seat).length) patch.seat = seat;
  if (home) {
    const seats = [...main.matchAll(/path\.join\(HOME, '([^']*seats[^']*)'\)/g)].map(m => path.join(home, m[1]));
    const hit = seats.find(p => { try { return fs.existsSync(p) && fs.statSync(p).isDirectory(); } catch { return false; } });
    if (hit) patch.paths = { ...(patch.paths || {}), seatsDir: hit };
    const rt = path.join(home, 'runtime.db');
    if (fs.existsSync(rt)) patch.paths = { ...(patch.paths || {}), runtimeDb: rt };
  }
  const binRel = jobs.match(/path\.join\(HOME, '([^']+)'\)/);
  if (binRel && home) {
    const unitsBin = path.basename(binRel[1]);
    const binDir = path.join(home, path.dirname(binRel[1]));
    const gwSet = jobs.match(/const GW = new Set\(\[([^\]]*)\]\)/);
    const names = gwSet ? [...gwSet[1].matchAll(/'([^']+)'/g)].map(m => m[1]) : [];
    const gwBin = jobs.match(/\['([^']+)', which\]/);
    const crit = main.match(/const CRIT_UNIT = \/(.+)\/;/);
    const gwUnit = main.match(/const GW_UNIT = \/(.+)\/;/);
    const report = jobs.match(/\/\\\.([^\\]+)\\\/([^\\]+)\\\/([A-Za-z0-9-]+)/);
    patch.jobs = {
      binDir, unitsBin,
      pathEntry: `$HOME/${path.dirname(binRel[1])}`,
      gatewayBin: gwBin?.[1] || '',
      gatewayNames: names,
      criticalPattern: crit?.[1] || '',
      gatewayPattern: gwUnit?.[1] || '',
      reportDir: report ? path.join(home, `.${report[1]}`, report[2]) : '',
      reportPrefix: report?.[3] || '',
    };
  }
  const caseText = (inst.match(/hostname[\s\S]{0,400}?esac/) || [])[0] || '';
  patch._profile = safeName(matchHost(caseText, hostname));
  return patch;
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function maybeImportLegacy() {
  if (process.env.T3TUI_NO_LEGACY === '1') return { skipped: 'disabled' };
  try { if (fs.existsSync(localPath())) return { skipped: 'present' }; } catch { return { skipped: 'unreadable' }; }
  const home = legacyHome();
  if (!fs.existsSync(home)) return { skipped: 'no-legacy-home' };
  const patch = { prefix: home, importedFrom: LEGACY_TAG };
  let envText = '';
  try { envText = fs.readFileSync(path.join(home, 't3s.env'), 'utf8'); } catch {}
  const t3s = parseEnv(envText);
  let profile = safeName(process.env.T3TUI_PROFILE || t3s.T3S_NAME || '');
  const sources = {
    main: gitShow(`${LEGACY_TAG}:t3tui.mjs`) || '',
    rotor: gitShow(`${LEGACY_TAG}:lib/rotor.mjs`) || '',
    jobs: gitShow(`${LEGACY_TAG}:lib/mbjobs.mjs`) || '',
    install: gitShow(`${LEGACY_TAG}:install/install.sh`) || '',
  };
  const extracted = extractFromSources(sources, { home, hostname: os.hostname() });
  if (!profile) profile = extracted._profile || '';
  delete extracted._profile;
  Object.assign(patch, extracted);
  if (profile && sources.install) {
    const blob = gitShow(`${LEGACY_TAG}:install/profiles/${profile}.env`);
    if (blob) {
      const dir = path.join(configDir(), 'profiles');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const dest = path.join(dir, `${profile}.env`);
      if (!fs.existsSync(dest)) fs.writeFileSync(dest, blob, { mode: 0o600 });
      try { fs.writeFileSync(path.join(configDir(), 'profile'), profile + '\n', { mode: 0o600 }); } catch {}
    }
  }
  writeJson(localPath(), patch);
  return { imported: true };
}

function dig(obj, key) {
  if (key === 'rotationDenyNames') {
    const d = obj.rotationDeny || {};
    return Object.values(d).flat().filter(s => typeof s === 'string').join(' ');
  }
  return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : ''), obj);
}

const GET_ALLOW = new Set(['prefix', 'seat.emailDomain', 'seat.authToken', 'seat.namePattern', 'launchd.rotorLabel', 'launchd.tunnelLabel', 'launchd.somaxconnLabel', 'jobs.binDir', 'jobs.unitsBin', 'jobs.gatewayBin', 'rotationDenyNames', 'healthHostDefault', 'paths.seatsDir', 'hermesUnlockProfile', 'hermesUnlockId']);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (arg === '--get') {
    const key = process.argv[3] || '';
    if (!GET_ALLOW.has(key)) process.exit(2);
    maybeImportLegacy();
    let obj = {};
    try { obj = JSON.parse(fs.readFileSync(localPath(), 'utf8')); } catch {}
    const v = dig(obj, key);
    process.stdout.write((v == null ? '' : String(v)) + '\n');
  } else {
    const r = maybeImportLegacy();
    console.log(r.imported ? 'imported' : `skipped: ${r.skipped || 'no'}`);
  }
}
