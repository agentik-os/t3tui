// View and edit T3 Code server settings (userdata/settings.json), keybindings,
// and a few t3tui-local defaults. Secret-bearing keys are not in the catalog
// and are rejected. Reset deletes the key so T3's own default applies again.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const RUNTIME_MODES = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const STREAMING = ['paragraph', 'turn'];
export const BRANCH_MODES = ['static', 'semantic', 'custom'];
export const IDLE = ['onReturn', 'beforeCacheExpires', 'off'];

const bool = (def, label) => ({ scope: 'server', type: 'bool', def, label });
const en = (values, def, label) => ({ scope: 'server', type: 'enum', values, def, label });
const str = (def, label) => ({ scope: 'server', type: 'string', def, label });

export const CATALOG = [
  { key: 'defaultRuntimeMode', ...en(RUNTIME_MODES, 'full-access', 'Mode de permission des nouveaux fils') },
  { key: 'defaultModelSelection', scope: 'server', type: 'model', def: null, label: 'Fournisseur et modèle par défaut' },
  { key: 'fallbackModelSelection', scope: 'server', type: 'model', def: null, label: 'Fournisseur et modèle de repli' },
  { key: 'textGenerationModelSelection', scope: 'server', type: 'model', def: null, label: 'Modèle des titres et résumés' },
  { key: 'defaultEffort', scope: 't3tui', type: 'enum', values: EFFORTS, def: '', label: 'Effort de raisonnement des nouvelles sessions t3tui' },
  { key: 'responseStreamingMode', ...en(STREAMING, 'paragraph', 'Flux des réponses') },
  { key: 'branchNamingMode', ...en(BRANCH_MODES, 'static', 'Nommage des branches git') },
  { key: 'branchNamePrefix', ...str('t3', 'Préfixe des branches') },
  { key: 'branchNameInstructions', ...str('', 'Instructions de nommage des branches') },
  { key: 'threadTitleInstructions', ...str('', 'Instructions de titre des fils') },
  { key: 'idleCompaction', ...en(IDLE, 'onReturn', 'Compactage quand un fil est inactif') },
  { key: 'enableProviderUpdateChecks', ...bool(true, 'Vérifier les mises à jour des fournisseurs') },
  { key: 'continueThreadsAfterServerUpdate', ...bool(true, 'Continuer les fils après une mise à jour du serveur') },
  { key: 'keepAwakeWhileAgentsWork', ...bool(true, 'Garder la machine éveillée pendant qu’un agent travaille') },
  { key: 'requireConnectDeviceApproval', ...bool(false, 'Approuver les nouveaux appareils T3 Connect') },
  { key: 'enableAgentBrowserAccess', ...bool(true, 'Autoriser le navigateur aux agents') },
  { key: 'defaultAutoPull', ...bool(false, 'Git pull automatique des projets') },
  { key: 'promptSuggestionsEnabled', ...bool(false, 'Suggestions de prompt') },
  { key: 'guestSharingEnabled', ...bool(false, 'Liens invités') },
  { key: 'linkedEnvironmentsEnabled', ...bool(false, 'Environnements liés') },
  { key: 'hideTaggedThreads', ...bool(false, 'Masquer les fils étiquetés') },
  { key: 'snoozeLimitedThreads', ...bool(false, 'Mettre en pause les fils limités') },
  { key: 'autoResumeLimitedThreads', ...bool(false, 'Reprendre automatiquement les fils limités') },
  { key: 'reviewGuidesEnabled', ...bool(false, 'Guides de revue') },
  { key: 'newWorktreesStartFromOrigin', ...bool(true, 'Nouveaux worktrees depuis origin') },
  { key: 'fastWorktreeCheckout', ...bool(false, 'Checkout rapide des worktrees') },
  { key: 'ghqCloneLayout', ...bool(false, 'Clones au format ghq') },
  { key: 'worktreesDirectory', ...str('', 'Dossier des worktrees') },
  { key: 'addProjectBaseDirectory', ...str('', 'Dossier proposé pour un nouveau projet') },
  { key: 'keybindings', scope: 'keybindings', type: 'bindings', def: [], label: 'Raccourcis T3 (keybindings.json)' },
];

export const PROJECT_KEYS = ['defaultRuntimeMode', 'defaultModelSelection', 'fallbackModelSelection', 'branchNamePrefix', 'branchNameInstructions', 'threadTitleInstructions', 'enableAgentBrowserAccess', 'defaultAutoPull', 'responseStreamingMode', 'branchNamingMode'];

const SECRETISH = /secret|token|password|credential|api[_-]?key|authorization/i;

export function roots(opts = {}) {
  const home = opts.home || process.env.T3TUI_HOME || os.homedir();
  const t3home = opts.t3home || process.env.T3CODE_HOME || path.join(home, '.t3');
  const cfgdir = opts.cfgdir || process.env.T3TUI_CONFIG_DIR || path.join(home, '.config/t3tui');
  return {
    home, t3home, cfgdir,
    settings: path.join(t3home, 'userdata/settings.json'),
    keybindings: path.join(t3home, 'userdata/keybindings.json'),
    t3tui: path.join(cfgdir, 'config.json'),
    backup: path.join(cfgdir, 'backups'),
  };
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function backup(r, file) {
  try {
    if (!fs.existsSync(file)) return '';
    fs.mkdirSync(r.backup, { recursive: true, mode: 0o700 });
    const dest = path.join(r.backup, `${path.basename(file)}.${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}`);
    fs.copyFileSync(file, dest);
    return dest;
  } catch { return ''; }
}

export function findEntry(key) {
  if (SECRETISH.test(key)) return null;
  const prov = key.match(/^provider\.([A-Za-z0-9_.:-]{1,80})\.enabled$/);
  if (prov) return { key, scope: 'provider', type: 'bool', def: true, label: `Fournisseur ${prov[1]} activé`, providerId: prov[1] };
  return CATALOG.find(e => e.key === key) || null;
}

export function parseValue(entry, raw) {
  if (raw == null) throw new Error('valeur manquante');
  const text = String(raw).trim();
  if (entry.type === 'bool') {
    if (/^(1|true|yes|on|oui)$/i.test(text)) return true;
    if (/^(0|false|no|off|non)$/i.test(text)) return false;
    throw new Error('attendu : true ou false');
  }
  if (entry.type === 'enum') {
    if (text === '' && entry.def === '') return '';
    if (!entry.values.includes(text)) throw new Error(`attendu : ${entry.values.join(' | ')}`);
    return text;
  }
  if (entry.type === 'string') {
    if (text.length > 4000) throw new Error('4000 caractères maximum');
    return text;
  }
  if (entry.type === 'model') {
    if (!text || text === 'null' || text === '-') return null;
    const m = text.match(/^([A-Za-z0-9_.:-]{1,80})[ /\t]+([A-Za-z0-9_.:/@+-]{1,160})$/);
    if (!m) throw new Error('attendu : <fournisseur> <modèle>  ou  null');
    return { instanceId: m[1], model: m[2] };
  }
  if (entry.type === 'bindings') {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('JSON de raccourcis invalide'); }
    if (!Array.isArray(parsed)) throw new Error('attendu : une liste JSON');
    for (const rule of parsed) {
      if (!rule || typeof rule.key !== 'string' || typeof rule.command !== 'string') throw new Error('chaque raccourci a key et command');
      if (rule.when != null && typeof rule.when !== 'string') throw new Error('when doit être une chaîne');
      if (rule.key.length > 80 || rule.command.length > 120) throw new Error('raccourci trop long');
    }
    return parsed;
  }
  throw new Error('type inconnu');
}

export function formatValue(value) {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return value === '' ? '—' : value;
  if (Array.isArray(value)) return `${value.length} règle(s)`;
  if (typeof value === 'object' && value.instanceId && value.model) return `${value.instanceId} ${value.model}`;
  return JSON.stringify(value);
}

function currentOf(entry, r, projectId) {
  if (entry.scope === 't3tui') {
    const c = readJson(r.t3tui, {});
    const v = c.defaults?.[entry.key];
    return { value: v === undefined ? entry.def : v, source: v === undefined ? 'default' : 'config' };
  }
  if (entry.scope === 'keybindings') {
    if (!fs.existsSync(r.keybindings)) return { value: entry.def, source: 'default' };
    const v = readJson(r.keybindings, entry.def);
    return { value: Array.isArray(v) ? v : entry.def, source: 'file' };
  }
  if (entry.scope === 'provider') {
    const s = readJson(r.settings, {});
    const inst = s.providerInstances?.[entry.providerId];
    if (!inst || inst.enabled === undefined) return { value: entry.def, source: 'default' };
    return { value: inst.enabled !== false, source: 'settings' };
  }
  const s = readJson(r.settings, {});
  if (projectId) {
    const v = s.projectSettingsOverrides?.[projectId]?.[entry.key];
    return { value: v === undefined ? entry.def : v, source: v === undefined ? 'default' : 'project' };
  }
  if (!Object.prototype.hasOwnProperty.call(s, entry.key)) return { value: entry.def, source: 'default' };
  return { value: s[entry.key], source: 'settings' };
}

export function list(opts = {}) {
  const r = roots(opts);
  const projectId = opts.project || null;
  return CATALOG.map(entry => {
    const cur = currentOf(entry, r, projectId && PROJECT_KEYS.includes(entry.key) ? projectId : null);
    return { key: entry.key, label: entry.label, type: entry.type, scope: entry.scope, value: cur.value, source: cur.source, display: formatValue(cur.value), def: entry.def };
  });
}

export function get(key, opts = {}) {
  const entry = findEntry(key);
  if (!entry) throw new Error(`réglage inconnu : ${key}`);
  if (opts.project && !PROJECT_KEYS.includes(entry.key)) throw new Error(`${key} n’a pas de réglage par projet`);
  const cur = currentOf(entry, roots(opts), opts.project || null);
  return { ...entry, ...cur, display: formatValue(cur.value) };
}

export function set(key, raw, opts = {}) {
  const entry = findEntry(key);
  if (!entry) throw new Error(`réglage inconnu : ${key}`);
  const value = parseValue(entry, raw);
  const r = roots(opts);
  const projectId = opts.project || null;
  if (projectId && entry.scope === 'server') {
    if (!PROJECT_KEYS.includes(entry.key)) throw new Error(`${key} n’a pas de réglage par projet`);
    if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(projectId)) throw new Error('identifiant de projet refusé');
    const bk = backup(r, r.settings);
    const s = readJson(r.settings, {});
    s.projectSettingsOverrides = s.projectSettingsOverrides || {};
    s.projectSettingsOverrides[projectId] = s.projectSettingsOverrides[projectId] || {};
    s.projectSettingsOverrides[projectId][entry.key] = value;
    writeJson(r.settings, s);
    return { key, value, source: 'project', backup: bk, display: formatValue(value) };
  }
  if (entry.scope === 't3tui') {
    const bk = backup(r, r.t3tui);
    const c = readJson(r.t3tui, {});
    c.defaults = c.defaults || {};
    if (value === '') delete c.defaults[entry.key]; else c.defaults[entry.key] = value;
    writeJson(r.t3tui, c);
    return { key, value, source: 'config', backup: bk, display: formatValue(value) };
  }
  if (entry.scope === 'keybindings') {
    const bk = backup(r, r.keybindings);
    writeJson(r.keybindings, value);
    return { key, value, source: 'file', backup: bk, display: formatValue(value) };
  }
  if (entry.scope === 'provider') {
    const bk = backup(r, r.settings);
    const s = readJson(r.settings, {});
    s.providerInstances = s.providerInstances || {};
    const cur = s.providerInstances[entry.providerId] || {};
    s.providerInstances[entry.providerId] = { ...cur, enabled: value };
    writeJson(r.settings, s);
    return { key, value, source: 'settings', backup: bk, display: formatValue(value) };
  }
  const bk = backup(r, r.settings);
  const s = readJson(r.settings, {});
  s[entry.key] = value;
  writeJson(r.settings, s);
  return { key, value, source: 'settings', backup: bk, display: formatValue(value) };
}

export function reset(key, opts = {}) {
  const entry = findEntry(key);
  if (!entry) throw new Error(`réglage inconnu : ${key}`);
  const r = roots(opts);
  const projectId = opts.project || null;
  if (entry.scope === 't3tui') {
    const c = readJson(r.t3tui, {});
    if (c.defaults) delete c.defaults[entry.key];
    writeJson(r.t3tui, c);
    return { key, value: entry.def, source: 'default', display: formatValue(entry.def) };
  }
  if (entry.scope === 'keybindings') {
    backup(r, r.keybindings);
    try { fs.rmSync(r.keybindings); } catch {}
    return { key, value: entry.def, source: 'default', display: formatValue(entry.def) };
  }
  const s = readJson(r.settings, {});
  backup(r, r.settings);
  if (entry.scope === 'provider') {
    if (s.providerInstances?.[entry.providerId]) delete s.providerInstances[entry.providerId].enabled;
  } else if (projectId) {
    if (s.projectSettingsOverrides?.[projectId]) delete s.projectSettingsOverrides[projectId][entry.key];
  } else delete s[entry.key];
  writeJson(r.settings, s);
  return { key, value: entry.def, source: 'default', display: formatValue(entry.def) };
}

export function appendBinding(rule, opts = {}) {
  const cur = get('keybindings', opts);
  const list = Array.isArray(cur.value) ? cur.value.slice() : [];
  list.push(rule);
  return set('keybindings', JSON.stringify(list), opts);
}

export function defaultRuntimeMode(opts = {}) {
  try { return get('defaultRuntimeMode', opts).value || 'full-access'; } catch { return 'full-access'; }
}
export function defaultEffort(opts = {}) {
  try { return get('defaultEffort', opts).value || ''; } catch { return ''; }
}
