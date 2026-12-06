// Gitignored per-machine configuration (~/.config/t3tui/local.json).
// Defaults are generic. A private install fills the file once via legacy-import.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localPath, maybeImportLegacy } from './legacy-import.mjs';

export const DEFAULTS = {
  defaultClaudeProvider: null,
  preferredProject: '',
  fleet: [],
  hermesReadOnlyHostPattern: '',
  timezone: '',
  prefix: '',
  runtimeSourceLabel: 'registry',
  localModelProviderId: '',
  localModelLabel: '',
  localModelModelPattern: '',
  seat: {
    namePattern: '^[a-z][a-z0-9-]{0,32}$',
    emailDomain: '',
    proxyOrigin: 'http://127.0.0.1:8790',
    authToken: '',
  },
  rotationDeny: {},
  nativeCli: {},
  healthHostDefault: '',
  jobs: null,
  launchd: {
    rotorLabel: 'com.t3tui.rotor',
    tunnelLabel: 'com.t3tui.seat-tunnel',
    somaxconnLabel: 'com.t3tui.sysctl-somaxconn',
  },
  paths: { runtimeDb: '', seatsDir: '' },
};

let cache = null;
export function resetLocalCache() { cache = null; }

export function homeDir() { return process.env.T3TUI_HOME || os.homedir(); }

/** XDG data dir, or ~/.local/share/t3tui. Never a machine-specific name. */
export function defaultPrefix(home = homeDir()) {
  const base = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(base, 't3tui');
}

/** Parent of bin/ when t3tui is invoked through a symlink. Does not name any install. */
export function prefixFromInvoked(invoked) {
  if (!invoked || typeof invoked !== 'string') return '';
  const abs = path.isAbsolute(invoked) ? path.normalize(invoked) : path.resolve(invoked);
  const parent = path.dirname(abs);
  if (path.basename(parent) !== 'bin') return '';
  return path.dirname(parent);
}

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = merge(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

export function loadLocal({ refresh = false } = {}) {
  if (cache && !refresh) return cache;
  try { maybeImportLegacy(); } catch {}
  let file = {};
  try { file = JSON.parse(fs.readFileSync(localPath(), 'utf8')); } catch {}
  const lc = merge(structuredClone(DEFAULTS), file);
  if (!file.prefix) lc.prefix = process.env.T3TUI_PREFIX || defaultPrefix();
  cache = lc;
  return lc;
}

export function saveLocal(patch) {
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(localPath(), 'utf8')); } catch {}
  const next = merge(cur, patch);
  fs.mkdirSync(path.dirname(localPath()), { recursive: true, mode: 0o700 });
  const tmp = `${localPath()}.tmp${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, localPath());
  cache = null;
  return loadLocal();
}
