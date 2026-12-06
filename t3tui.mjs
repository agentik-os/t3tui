#!/usr/bin/env node
// t3tui — gestionnaire de sessions T3 pour le terminal (Termius, SSH, Terminal.app).
// Les sessions sont des fils T3 : elles tournent dans le serveur T3 de ce Mac et apparaissent
// aussi dans T3 web et sur l'iPhone. Quitter t3tui n'arrête rien.
// Zéro dépendance : Node >= 22 (WebSocket et fetch intégrés), sqlite3 et la commande t3.
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import * as ROT from './lib/rotor.mjs';
import * as MB from './lib/mbjobs.mjs';
import * as REL from './lib/release.mjs';
import { loadLocal } from './lib/local-config.mjs';
import { buildNative } from './lib/native-cli.mjs';
import * as SET from './lib/t3settings.mjs';
import { spawnSync } from 'node:child_process';
const UTF8 = new StringDecoder('utf8');

const VERSION = '0.6.5';
const APPDIR = path.dirname(fileURLToPath(import.meta.url));
const TABPROXY = path.join(APPDIR, 'lib/tabproxy.py');
const PY = ['/usr/bin/python3', '/opt/homebrew/bin/python3'].find(p => fs.existsSync(p));
const HOME = process.env.T3TUI_HOME || os.homedir();
const LC = () => loadLocal();
const T3HOME = process.env.T3CODE_HOME || path.join(HOME, '.t3');
const DB = path.join(T3HOME, 'userdata/statev2.sqlite');
const PORT = Number(process.env.T3CODE_PORT || 3773);
const CFGDIR = process.env.T3TUI_CONFIG_DIR || path.join(HOME, '.config/t3tui');
const TOKEN_FILE = path.join(CFGDIR, 'token');
const CONF_FILE = path.join(CFGDIR, 'config.json');
const T3BIN = [path.join(HOME, '.local/bin/t3'), '/opt/homebrew/bin/t3', '/usr/local/bin/t3'].find(p => fs.existsSync(p)) || 't3';
function which(b) { for (const d of [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH || '').split(':')]) { const f = path.join(d, b); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {} } return null; }
const CLAUDE = process.env.T3TUI_CLAUDE_BIN || which('claude');
function seatArgs(provId) { // reprend la config du compte T3 (launchArgs, ex. --settings seats/<name>.json) pour une session Claude native
  try { const s = JSON.parse(fs.readFileSync(path.join(T3HOME, 'userdata/settings.json'), 'utf8')); const la = s.providerInstances?.[provId]?.config?.launchArgs || '';
    return la.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map(a => a.replace(/^["']|["']$/g, '')) || []; } catch { return []; } }
const SQLITE = fs.existsSync('/usr/bin/sqlite3') ? '/usr/bin/sqlite3' : 'sqlite3';

function readEnvFile(p) { const o = {}; try { for (const l of fs.readFileSync(p, 'utf8').split('\n')) { const m = l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/); if (m) o[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch {} return o; }
const ENVF = readEnvFile(process.env.T3TUI_ENV_FILE || path.join(LC().prefix || HOME, 't3s.env'));
const HOSTNAME = ENVF.T3S_NAME || os.hostname().split('.')[0];
const T3URL = ENVF.T3S_URL || '';
let ENVID = ''; try { ENVID = fs.readFileSync(path.join(T3HOME, 'userdata/environment-id'), 'utf8').trim(); } catch {}
let CONF = {}; try { CONF = JSON.parse(fs.readFileSync(CONF_FILE, 'utf8')); } catch {}
const saveConf = () => { try { fs.mkdirSync(CFGDIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(CONF_FILE, JSON.stringify(CONF, null, 2)); } catch {} };

const dbg = m => { if (process.env.T3TUI_DEBUG) try { fs.appendFileSync(path.join(CFGDIR, 'debug.log'), `${new Date().toISOString()} ${m}\n`); } catch {} };
// ───────────────────────── data ─────────────────────────
function sql(q, db = DB) {
  try { const out = execFileSync(SQLITE, ['-readonly', '-json', '-cmd', '.timeout 1500', db, q], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }); return out.trim() ? JSON.parse(out) : []; }
  catch { return null; }
}
const esc = s => String(s).replace(/'/g, "''");
function loadThreads(archived) {
  return sql(`SELECT t.thread_id id, COALESCE(NULLIF(replace(replace(t.title,char(10),' '),char(13),' '),''),'(sans titre)') title, t.project_id pid,
      COALESCE(p.title,'-') project, p.workspace_root root, t.provider_instance_id prov,
      json_extract(t.payload_json,'$.modelSelection.model') model, json_extract(t.payload_json,'$.activeProviderThreadId') apt, t.updated_at upd, t.created_at created, t.archived_at arch,
      (SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) run,
      (SELECT count(*) FROM orchestration_v2_projection_runtime_requests q WHERE q.thread_id=t.thread_id AND q.resolved_at IS NULL) pend
    FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id=t.project_id
    WHERE t.deleted_at IS NULL AND t.archived_at IS ${archived ? 'NOT ' : ''}NULL
      AND t.thread_id NOT LIKE 'thread:subagent:%' AND t.title NOT LIKE 'system:%'
    ORDER BY t.updated_at DESC LIMIT 200`);
}
function loadProjects() { return sql(`SELECT project_id id, title, workspace_root root FROM projection_projects WHERE deleted_at IS NULL ORDER BY title COLLATE NOCASE`) || []; }
// Sessions Claude vivantes : on lit ~/.claude/sessions/<pid>.json (pid, sessionId, name, status, kind, jobId…) — jamais `claude agents`,
// qui se bloque sur certaines machines et laisse des processus orphelins. Le contrôle « vivant » se fait avec ps (liveTerminals).
const SESS_DIR = path.join(HOME, '.claude', 'sessions');
let agentsCache = { t: 0, list: [], ok: false, busy: false, good: 0 }; let BUSY_NAMES = new Set();
const blockedCache = new Map();
function claudeBlocked(sid) { // dernière réponse = erreur 429 / limite d'usage ? (lecture de la fin du jsonl, mise en cache selon la date du fichier)
  if (!sid) return false;
  try { const root = path.join(HOME, '.claude/projects');
    for (const d of fs.readdirSync(root)) { const f = path.join(root, d, sid + '.jsonl'); let st; try { st = fs.statSync(f); } catch { continue; }
      const c = blockedCache.get(sid); if (c && c.m === st.mtimeMs) return c.v;
      const fd = fs.openSync(f, 'r'); const n = Math.min(st.size, 24576); const buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, st.size - n); fs.closeSync(fd);
      let v = false; const lines = buf.toString('utf8').split('\n').filter(Boolean).reverse();
      for (const l of lines) { let j; try { j = JSON.parse(l); } catch { continue; } if (j.type !== 'assistant' && j.type !== 'user') continue;
        if (j.type === 'user' && !j.isMeta) { const cc = j.message?.content; if (typeof cc === 'string' ? !cc.startsWith('<') : Array.isArray(cc) && cc.some(x => x.type === 'text')) { v = false; break; } continue; }
        const t = JSON.stringify(j.message?.content || ''); v = j.type === 'assistant' && (j.isApiErrorMessage === true || /API Error|rejected \(429\)|usage limit|hit your .*limit/i.test(t)) && /429|limit/i.test(t); break; }
      blockedCache.set(sid, { m: st.mtimeMs, v }); return v; }
  } catch {}
  return false;
}
function claudeAgents() {
  if (!CLAUDE) return [];
  let files; try { files = fs.readdirSync(SESS_DIR).filter(f => /^\d+\.json$/.test(f)); } catch { agentsCache.ok = false; return agentsCache.list; }
  const list = [];
  for (const f of files) { let j; try { j = JSON.parse(fs.readFileSync(path.join(SESS_DIR, f), 'utf8')); } catch { continue; } if (!j.pid || !j.sessionId) continue;
    const bg = j.kind === 'bg' || j.kind === 'background' || !!j.jobId;
    list.push({ pid: j.pid, sessionId: j.sessionId, cwd: j.cwd, startedAt: j.startedAt, name: j.name, status: j.status, kind: bg ? 'background' : 'interactive', id: j.jobId || null, state: bg && claudeBlocked(j.sessionId) ? 'blocked' : (claudeBlocked(j.sessionId) ? 'blocked' : undefined) }); }
  agentsCache = { t: Date.now(), list, ok: true, busy: false, good: Date.now() };
  BUSY_NAMES = new Set(list.filter(a => a.status === 'busy' && a.name).map(a => a.name));
  return list;
}
function procStats() { // pid -> état ps (Z = zombie) ; Map vide si ps échoue
  const m = new Map(); try { for (const l of execFileSync('/bin/ps', ['-axo', 'pid=,stat='], { encoding: 'utf8', timeout: 3000 }).split('\n')) { const x = l.trim().match(/^(\d+)\s+(\S+)/); if (x) m.set(Number(x[1]), x[2]); } } catch {}
  return m;
}
const titleCache = new Map();
function claudeTitle(sid) { // titre lisible d'une conversation Claude : /rename, sinon 1er message
  if (!sid) return null; if (titleCache.has(sid)) return titleCache.get(sid);
  let title = null;
  try { const root = path.join(HOME, '.claude/projects');
    for (const d of fs.readdirSync(root)) { const f = path.join(root, d, sid + '.jsonl'); if (!fs.existsSync(f)) continue;
      const fd = fs.openSync(f, 'r'); const buf = Buffer.alloc(262144); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
      for (const line of buf.slice(0, n).toString('utf8').split('\n')) { let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.type === 'custom-title' && j.customTitle) { title = j.customTitle; break; }
        if (!title && j.type === 'user' && !j.isMeta) { const c = j.message?.content; const t = typeof c === 'string' ? c : Array.isArray(c) ? (c.find(x => x.type === 'text')?.text || '') : '';
          if (t && !t.startsWith('<') && !t.startsWith('Caveat')) title = t.replace(/\s+/g, ' ').slice(0, 80); } }
      break; } } catch {}
  titleCache.set(sid, title); return title;
}
function t3ServerPid() { try { return JSON.parse(fs.readFileSync(path.join(T3HOME, 'userdata/server-runtime.json'), 'utf8')).pid || 0; } catch { return 0; } }
function parentMap() { const m = new Map(); try { for (const l of execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 3000 }).split('\n')) { const [a, b] = l.trim().split(/\s+/).map(Number); if (a) m.set(a, b); } } catch {} return m; }
function underPid(pid, root, pm) { for (let i = 0, p = pid; i < 6 && p > 1; i++) { p = pm.get(p); if (p === root) return true; } return false; }
const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
function nativeOf(t) { // id de la conversation Claude native reliée à un fil T3 (import:claudeAgent:<id> ou activeProviderThreadId natif)
  if (!t) return ''; const a = String(t.id || '').match(new RegExp(`^import:claudeAgent:(${UUID_RE})$`)) || String(t.apt || '').match(new RegExp(`native-thread:(${UUID_RE})`));
  return a ? a[1] : '';
}
let LIVE_NATIVE = new Map(); // id Claude natif -> { pid, tty } des sessions ouvertes dans un Terminal (non fond)
function liveTerminals(sync) {
  const t3titles = new Set((S.threads || []).map(t => t.title)); const t3pid = t3ServerPid(); const pm = parentMap(); const st = procStats();
  LIVE_NATIVE = new Map();
  const t3native = new Map((S.threads || []).map(t => [nativeOf(t), t]).filter(x => x[0]));
  const res = []; const alist = claudeAgents(); const fresh = agentsCache.ok;
  for (const a of alist) {
    const pid = Number(a.pid) || 0; const bg = a.kind === 'background';
    if (pid && st.size && (!st.has(pid) || /^Z/.test(st.get(pid)))) continue;                       // process mort ou zombie (<defunct>)
    if (!pid && (a.state === 'blocked' || Date.now() - Number(a.startedAt || 0) > 7 * 86400e3)) continue; // fond sans pid : bloqué ou ancien
    if (a.sessionId && !bg && pid && !(t3pid && underPid(pid, t3pid, pm))) LIVE_NATIVE.set(a.sessionId, { pid, tty: 'Terminal' });
    if ((a.name && t3titles.has(a.name)) || (a.sessionId && t3native.has(a.sessionId)) || (t3pid && underPid(pid, t3pid, pm))) continue; // c'est un fil T3 (déjà listé, par titre ou par session native)
    const busy = a.status === 'busy' || a.state === 'working';
    res.push({ live: true, claude: true, bg, blocked: a.state === 'blocked', id: `claude:${a.id || a.sessionId}`, cid: a.id || null, sid: a.sessionId, pid, kind: 'Claude', cwd: a.cwd,
      busy, title: (() => { if (a.name && !/^x-[0-9a-f]{2}$/.test(a.name)) return a.name; const s8 = (a.sessionId || '').slice(0, 8);
        const th = (S.threads || []).find(t => t.title.includes(`Terminal ${s8}`)); if (th) return `${th.title.replace(/\s*\(Terminal [0-9a-f]{8}\)/, '')} · Terminal ${s8}`;
        return claudeTitle(a.sessionId) || `Claude ${s8}`; })(), tty: bg ? 'fond' : 'Terminal', etime: a.startedAt ? new Date(Number(a.startedAt)).toISOString() : '' });
  }
  const seen = new Set([...res.map(r => r.pid), ...agentsCache.list.map(a => Number(a.pid)).filter(Boolean)]);
  // `claude agents` lent ou en échec : repli sur ps (process Claude avec un terminal, pas zombie) pour ne pas perdre un orchestrateur vivant
  const ps = psTerminals().filter(r => !seen.has(r.pid) && !t3native.has((String(r.title).match(new RegExp(`--resume (${UUID_RE})`)) || [])[1]) && !(t3pid && underPid(r.pid, t3pid, pm)) && (!st.size || (st.has(r.pid) && !/^Z/.test(st.get(r.pid)))));
  return [...res, ...ps.filter(r => r.kind !== 'Claude' || !fresh).map(r => r.kind === 'Claude' ? { ...r, claude: false, fallback: true } : r)];
}
function psTerminals() {
  try {
    const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,tty=,etime=,command='], { encoding: 'utf8', timeout: 3000 });
    const res = [];
    for (const l of out.split('\n')) {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/); if (!m) continue;
      const [, pid, ppid, tty, et, cmd] = m;
      if (tty === '??' || Number(pid) === process.pid || /<defunct>/.test(cmd)) continue;
      const bin = cmd.split(/\s+/)[0]; const base = path.basename(bin);
      let kind = null;
      if (base === 'claude' || /\/claude(\s|$)/.test(bin)) kind = 'Claude';
      else if (base === 'codex') kind = 'Codex';
      else if (base === 'hermes' || /hermes(-agent)?\/.*python.* -m hermes|bin\/hermes( |$)/.test(cmd)) kind = 'Hermès';
      if (!kind || / (acp|serve|gateway|mcp|app-server|bg-spare|attach|agents|\/?login|logout|setup-token|doctor|update)( |$)/.test(cmd) || / -p | --print /.test(` ${cmd} `)) continue;
      res.push({ live: true, id: `pid:${pid}`, pid: Number(pid), ppid: Number(ppid), tty, etime: et, kind, title: `${kind} ${cmd.split(/\s+/).slice(1).join(' ').replace(/--dangerously-\S+/g, '').trim()}`.trim() });
    }
    // garder un seul process par tty (le parent)
    const byTty = new Map(); for (const r of res) { const o = byTty.get(r.tty); if (!o || r.pid < o.pid) byTty.set(r.tty, r); }
    return [...byTty.values()];
  } catch { return []; }
}

// ───────────────────────── T3 RPC ─────────────────────────
function token() { try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; } }
async function rpc(tag, payload = {}, timeoutMs = 10000) {
  const tok = token(); if (!tok) throw new Error(`jeton T3 absent (${TOKEN_FILE}) — lance: t3tui --setup`);
  const r = await fetch(`http://127.0.0.1:${PORT}/api/auth/websocket-ticket/rpc`, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`T3 a refusé le jeton (${r.status})`);
  const { ticket } = await r.json();
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('T3 ne répond pas')); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] }));
    ws.onmessage = e => { let j; try { j = JSON.parse(String(e.data)); } catch { return; }
      if (j._tag === 'Ping') { ws.send(JSON.stringify({ _tag: 'Pong' })); return; }
      if (j._tag !== 'Exit') return; clearTimeout(t); try { ws.close(); } catch {}
      if (j.exit?._tag === 'Success') resolve(j.exit.value);
      else { const c = j.exit?.cause; const msg = JSON.stringify(c || j).slice(0, 300); reject(new Error(msg)); } };
    ws.onerror = () => { clearTimeout(t); reject(new Error('connexion T3 impossible')); };
  });
}
const dispatch = cmd => rpc('orchestration.dispatchCommand', { ...cmd, commandId: crypto.randomUUID() });

function run(bin, args, input, timeout = 30000, opts = {}) {
  return new Promise(res => { const p = execFile(bin, args, { encoding: 'utf8', timeout, maxBuffer: 8 << 20, ...opts }, (err, o, e) => res({ ok: !err, out: o || '', err: (e || err?.message || '').trim() })); if (input !== undefined) p.stdin.end(input); });
}
function t3(args, input, timeout = 30000) {
  return new Promise(res => {
    const p = execFile(T3BIN, args, { encoding: 'utf8', timeout, maxBuffer: 32 << 20 }, (err, out, errout) => res({ ok: !err, out: out || '', err: (errout || err?.message || '').trim() }));
    if (input !== undefined) { p.stdin.end(input); }
  });
}

let PROVIDERS = null; // [{id, driver, name, enabled, ready, models:[{slug,def}]}]
async function loadProviders() {
  try {
    const v = await rpc('server.getConfig');
    PROVIDERS = (v.providers || []).map(p => ({ id: p.instanceId, driver: p.driver, name: p.displayName || p.instanceId, enabled: p.enabled !== false, ready: p.status === 'ready', group: p.continuation?.groupKey || '',
      models: (p.models || []).map(m => ({ slug: m.slug, def: !!(m.isDefault || m.default) })) }));
    try { fs.writeFileSync(path.join(CFGDIR, 'providers-cache.json'), JSON.stringify(PROVIDERS)); } catch {}
  } catch (e) { try { PROVIDERS = JSON.parse(fs.readFileSync(path.join(CFGDIR, 'providers-cache.json'), 'utf8')); } catch { PROVIDERS = []; } }
}
function sessionKinds() {
  const lc = LC();
  const kinds = [
    { key: 'claude', label: 'Claude', hint: 'vrai Claude Code en direct (compte au choix ← →) · Ctrl-T = chat T3' },
    { key: 'cterm', label: 'Claude terminal', hint: 'vrai Claude Code en tâche de fond, attachable (claude attach)' },
    { key: 'codex', label: 'Codex', hint: 'OpenAI Codex' },
    { key: 'hermes', label: 'Hermès', hint: 'Hermes Agent (profil par défaut)' },
  ];
  if (lc.localModelProviderId) kinds.push({ key: 'unlock', label: lc.localModelLabel || 'Modèle local', hint: 'profil local configuré sur cette machine' });
  const skip = new Set(['hermes', lc.localModelProviderId].filter(Boolean));
  for (const p of (PROVIDERS || []).filter(x => x.enabled)) {
    if (p.driver === 'claudeAgent' || p.driver === 'codex' || skip.has(p.id)) continue;
    kinds.push({ key: `prov:${p.id}`, label: p.name || p.id, hint: p.driver || 'fournisseur T3' });
  }
  kinds.push(
    { key: 'term', label: 'Terminal T3 (sans provider)', hint: 'shell persistant géré par T3 : liste, renommer, archiver, rattacher (aussi dans T3 web)' },
    { key: 'shell', label: 'Shell local', hint: 'quitter le menu vers un terminal normal (non géré)' },
  );
  return kinds;
}
function hermesProviderId(name) {
  if (!name || name === 'default') return 'hermes';
  const lc = LC();
  if (lc.hermesUnlockProfile && name === lc.hermesUnlockProfile) return lc.hermesUnlockId || lc.localModelProviderId || `hermes-${name}`;
  return `hermes-${name}`;
}
function providersFor(kind) {
  const P = (PROVIDERS || []).filter(p => p.enabled);
  if (kind === 'claude' || kind === 'cterm') return P.filter(p => p.driver === 'claudeAgent');
  if (kind === 'codex') return P.filter(p => p.driver === 'codex');
  if (kind === 'hermes') return P.filter(p => p.id === 'hermes');
  if (kind === 'unlock') return P.filter(p => p.id && p.id === LC().localModelProviderId);
  if (kind.startsWith('prov:')) return P.filter(p => p.id === kind.slice(5));
  return [];
}
function defaultProvider(kind) {
  const list = providersFor(kind); if (!list.length) return null;
  const want = CONF[kind]?.provider || CONF.claude?.provider || ((kind === 'claude' || kind === 'cterm') ? LC().defaultClaudeProvider : null);
  return list.find(p => p.id === want) || list.find(p => p.ready) || list[0];
}
function modelFor(kind, prov) {
  const ms = prov.models || []; const want = CONF[kind]?.model;
  const pick = s => ms.find(m => m.slug === s)?.slug;
  if (want && pick(want)) return want;
  if (kind === 'claude' || kind === 'cterm') return pick('claude-opus-5-5') || ms.find(m => m.def)?.slug || ms[0]?.slug;
  if (kind === 'unlock' && LC().localModelModelPattern) { try { const re = new RegExp(LC().localModelModelPattern); const hit = ms.find(m => re.test(m.slug)); if (hit) return hit.slug; } catch {} }
  if (kind === 'unlock') return ms.find(m => m.def)?.slug || ms[0]?.slug;
  return ms.find(m => m.def)?.slug || ms[0]?.slug;
}

// ───────────────────────── terminal ─────────────────────────
const out = s => process.stdout.write(s);
const E = { clear: '\x1b[2J\x1b[H', home: '\x1b[H', el: '\x1b[K', hide: '\x1b[?25l', show: '\x1b[?25h', alt: '\x1b[?1049h', noalt: '\x1b[?1049l', bpOn: '\x1b[?2004h', bpOff: '\x1b[?2004l' };
const C = process.env.NO_COLOR ? new Proxy({}, { get: () => '' }) : { b: '\x1b[1m', d: '\x1b[2m', i: '\x1b[7m', r: '\x1b[0m', cy: '\x1b[36m', ye: '\x1b[33m', gr: '\x1b[32m', re: '\x1b[31m', ma: '\x1b[35m', bl: '\x1b[34m' };
const cols = () => process.stdout.columns || 80, rows = () => process.stdout.rows || 24;
const wide = cp => (cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)));
const strip = s => String(s ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
function w(s) { let n = 0; for (const ch of strip(s)) { const cp = ch.codePointAt(0); if (cp < 32 || (cp >= 0x300 && cp <= 0x36f) || cp === 0xfe0f || cp === 0x200d) continue; n += wide(cp) ? 2 : 1; } return n; }
function cut(s, n) { // tronque un texte SANS séquences ANSI
  if (w(s) <= n) return s; let o = '', k = 0; for (const ch of s) { const d = w(ch); if (k + d > n - 1) break; o += ch; k += d; } return o + '…';
}
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - w(s)));
function wrap(text, width) {
  const res = []; for (const para of String(text).replace(/\t/g, '  ').split('\n')) {
    if (!para) { res.push(''); continue; } let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (w(line + word) <= width) { line += word; continue; }
      if (line.trim()) res.push(line.trimEnd()); line = word.trimStart();
      while (w(line) > width) { let a = ''; for (const ch of line) { if (w(a + ch) > width) break; a += ch; } res.push(a); line = line.slice(a.length); }
    } res.push(line.trimEnd()); }
  return res;
}
function ago(iso) { if (!iso) return ''; const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000); if (s < 60) return 'now'; if (s < 3600) return `${Math.floor(s / 60)} min`; if (s < 86400) return `${Math.floor(s / 3600)} h`; return `${Math.floor(s / 86400)} j`; }
const turl = id => `${T3URL}${ENVID ? '/' + ENVID : ''}${id ? '/' + encodeURIComponent(id) : ''}`;
const provName = id => (PROVIDERS || []).find(p => p.id === id)?.name || id || '?';
function status(t) {
  if (t.summary) return { ic: t.open ? '▾' : '▸', col: C.d, txt: 'sessions Hermès plus anciennes' };
  if (t.hgw) return { ic: '◈', col: C.ma, txt: t.rt && !t.hermesProf ? `${t.rlabel || t.rtype || 'rmux'} · ${LC().runtimeSourceLabel || 'registry'}${t.archivedRt ? ' (archivé dans le registre)' : ''}` : `Hermès ${t.profile} · ${t.source}` };
  if (t.live && t.blocked) return { ic: '⊘', col: C.re, txt: 'bloqué (limite)' };
  if (!t.live && TERMS.has(t.id)) return { ic: '⌨', col: C.cy, txt: 'terminal T3' };
  if (t.live) return t.busy ? { ic: '◆', col: C.ye, txt: t.bg ? 'Claude natif · travaille' : 'terminal · travaille' } : { ic: '◇', col: C.bl, txt: t.bg ? 'Claude natif · en attente' : 'terminal' };
  if (t.pend > 0) return { ic: '?', col: C.ma, txt: 'attend ta réponse' };
  if (BUSY_NAMES.has(t.title)) return { ic: '●', col: C.ye, txt: 'travaille' };
  const r = t.run || '';
  if (!r) return { ic: '○', col: C.d, txt: 'vide' };
  if (r === 'completed') return { ic: '✓', col: C.gr, txt: 'prêt' };
  if (r === 'failed') return { ic: '✗', col: C.re, txt: 'échec' };
  if (r === 'cancelled' || r === 'interrupted') return { ic: '■', col: C.d, txt: 'arrêté' };
  return { ic: '●', col: C.ye, txt: 'travaille' };
}
const working = t => !t.live && status(t).ic === '●';

// ───────────────────────── activité : workflows, sous-agents, outil en cours, todos ─────────────────────────
// T3 projette déjà tout ça (tables orchestration_v2_projection_subagents / turn_items) : on le lit en lecture seule.
function loadActivity(ids) {
  const m = new Map(); if (!ids.length) return m;
  const list = ids.map(i => `'${esc(i)}'`).join(',');
  const subs = sql(`SELECT thread_id tid, status, provider, json_extract(payload_json,'$.title') title, json_extract(payload_json,'$.workflow.name') wf,
      json_extract(payload_json,'$.progress') progress, started_at st, completed_at done, updated_at upd
    FROM orchestration_v2_projection_subagents WHERE thread_id IN (${list})
      AND (status IN ('running','starting','queued') OR completed_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 minutes'))
    ORDER BY updated_at DESC LIMIT 300`) || [];
  const tools = sql(`SELECT thread_id tid, type, json_extract(payload_json,'$.title') title, json_extract(payload_json,'$.toolName') tool, updated_at upd
    FROM orchestration_v2_projection_turn_items WHERE thread_id IN (${list}) AND status='running'
      AND type IN ('dynamic_tool','command_execution','compaction','web_search','file_change','mcp_tool_call')
    ORDER BY updated_at DESC LIMIT 200`) || [];
  const get = id => { if (!m.has(id)) m.set(id, { subs: [], tools: [] }); return m.get(id); };
  for (const r of subs) get(r.tid).subs.push(r); for (const r of tools) get(r.tid).tools.push(r);
  return m;
}
function loadTodos(tid) { // dernière liste de tâches (Claude TodoWrite, Codex update_plan, Hermès todo)
  const r = sql(`SELECT json_extract(payload_json,'$.input') input FROM orchestration_v2_projection_turn_items WHERE thread_id='${esc(tid)}' AND type='dynamic_tool'
    AND json_extract(payload_json,'$.toolName') IN ('TodoWrite','todo','update_plan','TaskCreate','TaskUpdate') ORDER BY updated_at DESC LIMIT 1`);
  try { const inp = typeof r?.[0]?.input === 'string' ? JSON.parse(r[0].input) : r?.[0]?.input; const td = inp?.todos || inp?.plan || [];
    return td.map(x => ({ text: clean(x.content || x.step || x.text || x.title || ''), st: x.status || '' })).filter(x => x.text); } catch { return []; }
}
const recent = (iso, min) => iso && Date.now() - Date.parse(iso) < min * 60000;
function liveSubs(t) { const a = S.act.get(t.id); if (!a) return [];
  return a.subs.filter(x => /running|starting|queued/.test(x.status) ? (working(t) || recent(x.upd, 30)) : true); }
function activityLines(t, PW, max = 6, noTools = false) {
  const a = S.act.get(t.id); const L = [];
  for (const x of liveSubs(t).slice(0, 4)) { const run = /running|starting|queued/.test(x.status);
    const what = x.wf ? `workflow ${x.wf}` : (x.provider === 'claudeAgent' ? 'sous-agent' : 'tâche');
    L.push(`${run ? C.ye + '⚙' : C.gr + '✓'}${C.r} ${cut(`${what}${x.progress ? ' · ' + clean(x.progress) : (x.title ? ' · ' + clean(x.title) : '')}`, PW - 10)} ${C.d}${ago(x.upd)}${C.r}`); }
  if (!noTools) for (const x of (a?.tools || []).slice(0, 2)) L.push(`${C.cy}▸${C.r} ${C.d}${cut(clean(x.title || x.tool || x.type), PW - 2)}${C.r}`);
  const td = S.todos.get(t.id) || [];
  if (td.some(x => x.st !== 'completed')) { const done = td.filter(x => x.st === 'completed').length; L.push(`${C.d}tâches ${done}/${td.length}${C.r}`);
    for (const x of td.filter(x => x.st !== 'completed').slice(0, 3)) L.push(` ${x.st === 'in_progress' ? C.ye + '◐' : C.d + '☐'}${C.r} ${cut(x.text, PW - 3)}`); }
  return L.slice(0, max);
}

// ───────────────────────── commandes « / » des fournisseurs ─────────────────────────
// T3 transmet tel quel un message qui commence par « / » ou « $ » au fournisseur (vérifié : /compact /context /cost
// pour Claude, /version /status /usage pour Hermès, /compact pour Codex). Il publie aussi la liste des commandes de
// chaque fournisseur (server.refreshProviders → workspaceSnapshots[].slashCommands / skills) : on l'utilise.
const slashCache = new Map();
const LOCAL_CMDS = [ // gérées par t3tui lui-même via l'API T3 (les vraies commandes interactives ne passent pas par l'API)
  { ins: '/model', desc: 'changer de modèle pour cette session (T3)', kind: 'local' },
  { ins: '/plan', desc: 'basculer le mode plan (T3 interaction mode)', kind: 'local' },
  { ins: '/clear', desc: 'repartir à zéro : nouvelle session, même compte et projet', kind: 'local' },
  { ins: '/rename', desc: 'renommer la session', kind: 'local' },
  { ins: '/stop', desc: 'arrêter le tour en cours', kind: 'local' },
  { ins: '/terminal', desc: 'ouvrir le vrai terminal natif de cette conversation (toutes les commandes natives) · /terminal copie = en fork', kind: 'local' },
  { ins: '/compte', desc: 'changer de compte / instance dans cette conversation (état 5 h / semaine, épingle) · alias /account', kind: 'local' },
  { ins: '/account', desc: 'alias de /compte', kind: 'local' },
  { ins: '/mode', desc: 'mode de permission (approval-required, auto-accept-edits, auto, full-access)', kind: 'local' },
  { ins: '/effort', desc: 'niveau de raisonnement pour cette session', kind: 'local' },
  { ins: '/approve', desc: 'accepter la demande en attente', kind: 'local' },
  { ins: '/deny', desc: 'refuser la demande en attente', kind: 'local' },
  { ins: '/mcp', desc: 'serveurs MCP publiés par le fournisseur', kind: 'local' },
];
const TERM_ONLY = { // commandes natives qui n'existent qu'en terminal interactif
  claudeAgent: ['/config', '/mcp', '/agents', '/memory', '/permissions', '/hooks', '/resume', '/login', '/logout', '/doctor', '/ide', '/vim', '/theme', '/rewind', '/export'],
  codex: ['/status', '/diff', '/review', '/mcp', '/approvals', '/init', '/mention', '/new'],
};
const DIRECT = { claudeAgent: ['/context', '/cost', '/usage', '/init', '/review', '/security-review', '/pr-comments', '/release-notes'] }; // testées : marchent par l'API
async function loadSlash(prov, cwd) {
  const key = `${prov}|${cwd || ''}`; const c = slashCache.get(key); if (c && Date.now() - c.t < 300000) return c.list;
  let p = null;
  try { const v = await rpc('server.refreshProviders', cwd ? { instanceId: prov, cwd } : { instanceId: prov }, 30000); const ps = Array.isArray(v) ? v : (v?.providers || []); p = ps.find(x => x.instanceId === prov); } catch {}
  if (!p) { try { const v = await rpc('server.getConfig'); p = (v.providers || []).find(x => x.instanceId === prov); } catch {} }
  const snap = (p?.workspaceSnapshots || []).find(x => x.cwd === cwd);
  const cmds = snap?.slashCommands?.length ? snap.slashCommands : (p?.slashCommands || []); const skills = snap?.skills?.length ? snap.skills : (p?.skills || []);
  const mcpRaw = snap?.mcpServers || p?.mcpServers || p?.config?.mcpServers || [];
  const mcp = (Array.isArray(mcpRaw) ? mcpRaw : []).map(x => typeof x === 'string' ? x : (x?.name || x?.id || '')).filter(Boolean);
  const driver = p?.driver || ''; const out = []; const seen = new Set();
  const add = (ins, desc, kind, hint) => { if (seen.has(ins)) return; seen.add(ins); out.push({ ins, desc: clean(desc || '').replace(/\s+/g, ' '), kind, hint: hint || '' }); };
  for (const x of LOCAL_CMDS) if (!x.drivers || x.drivers.includes(driver)) add(x.ins, x.desc, 'local');
  for (const x of cmds) add('/' + x.name, x.description, 'cmd', x.input?.hint);
  for (const x of DIRECT[driver] || []) add(x, 'commande Claude Code (marche dans T3)', 'cmd');
  if (driver === 'codex') { for (const x of skills) if (x.enabled !== false) add('$' + x.name, x.description, 'skill'); }
  else if (driver === 'claudeAgent') { for (const x of skills) add('/' + x.name, x.description, 'skill'); }
  for (const x of TERM_ONLY[driver] || []) add(x, driver === 'claudeAgent' ? 'interactive : /terminal pour l’avoir' : 'seulement dans le terminal Codex', 'term');
  const res = { t: Date.now(), list: out, driver, mcp }; slashCache.set(key, res); return out;
}
function slashMatches(list, q) {
  q = q.toLowerCase(); const a = [], b = [];
  for (const x of list) { const n = x.ins.slice(1).toLowerCase(); if (n.startsWith(q)) a.push(x); else if (q && (n.includes(q) || x.desc.toLowerCase().includes(q))) b.push(x); }
  return [...a, ...b];
}

// ───────────────────────── state ─────────────────────────
const clean = s => String(s || '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
const S = { mode: 'list', threads: [], live: [], sel: 0, top: 0, filter: '', archived: false, msg: '', msgT: 0, qq: 0, focus: 'list',
  preview: new Map(), act: new Map(), todos: new Map(), last: null, chat: null, input: null, confirm: null, picker: null, help: false, busy: '' };
function note(m) { S.msg = m; S.msgT = Date.now(); }
function items() {
  const f = S.filter.toLowerCase();
  const th = (S.threads || []).filter(t => !S.proj || t.pid === S.proj.id).filter(t => !f || `${t.title} ${t.project} ${provName(t.prov)}`.toLowerCase().includes(f));
  const lv = S.archived ? [] : S.live.filter(t => !S.proj || (t.cwd && S.proj.root && (t.cwd + '/').startsWith(S.proj.root + '/'))).filter(t => !f || t.title.toLowerCase().includes(f));
  return [...th, ...lv];
}
function refresh() {
  const t = loadThreads(S.archived);
  if (t === null) note(`${C.re}T3 illisible (${DB})${C.r}`); else S.threads = t;
  S.live = [...liveTerminals(), ...gatewayRecent()];
  try { S.act = loadActivity((S.threads || []).slice(0, 80).map(t => t.id)); } catch {}
  const sel = items()[S.sel]; if (sel && !sel.live) S.todos.set(sel.id, loadTodos(sel.id));
  if (S.chat) S.todos.set(S.chat.t.id, loadTodos(S.chat.t.id));
  const n = items().length; if (S.sel >= n) S.sel = Math.max(0, n - 1);
}

// ───────────────────────── rendering ─────────────────────────
function header(extra = '') {
  const run = S.threads.filter(working).length;
  const left = ` ${C.cy}${C.b}T3${C.r} · ${C.b}${HOSTNAME}${C.r}${run ? `  ${C.ye}● ${run} en cours${C.r}` : ''}${extra}`;
  const right = cols() >= 70 && T3URL ? `${C.d}${T3URL.replace(/^https?:\/\//, '')}${C.r} ` : '';
  return pad(left, cols() - w(right)) + right;
}
function footerLine(parts, compact) {
  const W = cols(); let s = ' '; for (const p of (W < 70 ? compact : parts)) { const add = `${p}  `; if (w(s + add) > W) break; s += add; }
  return `${C.d}${s}${C.r}`;
}
function renderList() {
  const W = cols(), H = rows(); const its = items(); const lines = [];
  lines.push(header((S.archived ? `  ${C.ma}[archivés]${C.r}` : '') + (S.proj ? `  ${C.cy}[${S.proj.title}]${C.r}` : '')));
  lines.push(S.filter || S.mode === 'search' ? ` ${C.cy}/${C.r}${S.mode === 'search' ? S.input.text + '█' : S.filter}` : `${C.d}${'─'.repeat(W)}${C.r}`);
  const showPrev = W >= 110 && S.focus !== 'hidden';
  const LW = showPrev ? Math.min(70, Math.floor(W * 0.5)) : W;
  const bodyH = H - 4;
  if (S.sel < S.top) S.top = S.sel; if (S.sel >= S.top + bodyH) S.top = S.sel - bodyH + 1;
  const left = [];
  if (!its.length) left.push(` ${C.d}${S.archived ? 'aucun fil archivé' : 'aucune session — n pour en créer une'}${C.r}`);
  let firstLive = its.findIndex(t => t.live);
  for (let i = S.top; i < Math.min(its.length, S.top + bodyH); i++) {
    const t = its[i]; const st = status(t); const selc = i === S.sel;
    if (i === firstLive && left.length < bodyH - 1) left.push(` ${C.d}── hors T3 : terminaux, Claude natif, Hermès en cours ──${C.r}`);
    let meta = t.summary ? '' : t.hgw ? (LW < 70 ? ago(t.upd) : `${t.rt && !t.hermesProf ? (t.rlabel || t.rtype || 'rmux') : 'Hermès ' + t.profile} · ${t.source} · ${ago(t.upd)}`) : LW < 70 ? (t.live ? (t.claude ? ago(t.etime) : t.etime) : ago(t.upd)) : t.live ? `${t.blocked ? 'bloqué (limite) · ' : ''}${t.claude ? (t.bg ? 'Claude natif' : 'Claude · Terminal') : t.kind + ' · ' + t.tty} · ${t.claude ? ago(t.etime) : t.etime}` : `${t.project} · ${provName(t.prov).replace(/^Claude /, '')} · ${ago(t.upd)}`;
    const nsub = t.live ? 0 : liveSubs(t).filter(x => /running|starting|queued/.test(x.status)).length; if (nsub) meta = `⚙${nsub} ${meta}`;
    const metaW = Math.min(w(meta), Math.max(10, Math.floor(LW * 0.38)));
    const titleW = LW - 6 - metaW - 1;
    const row = `${selc ? '▸' : ' '} ${st.col}${st.ic}${C.r} ${pad(cut(clean(t.title).replace(/\s+/g, ' ').replace(/^⌨\s*/, ''), titleW), titleW)} ${C.d}${cut(meta, metaW)}${C.r}`;
    left.push(selc ? `${C.i}${strip(row)}${C.r}` : row);
  }
  while (left.length < bodyH) left.push('');
  let right = [];
  if (showPrev) right = renderPreview(its[S.sel], W - LW - 3, bodyH);
  for (let i = 0; i < bodyH; i++) lines.push(showPrev ? pad(left[i].slice(0), LW) + ` ${C.d}│${C.r} ` + (right[i] || '') : left[i]);
  lines.push(S.msg && Date.now() - S.msgT < 6000 ? ` ${S.msg}` : (S.busy ? ` ${C.ye}${S.busy}…${C.r}` : ''));
  lines.push(footerLine(['Entrée ouvrir', 'Tab dernière session', 'n nouvelle', 'H Hermès', 'P fournisseurs', 'O réglages', 'r renommer', 'a titre auto', 'x archiver', 'D supprimer', 's stop', 'o lien', '/ chercher', 'p projet', 'A archivés', 'v aperçu', '? aide', 'q q quitter'],
                        ['Entrée', 'Tab ↩', 'n new', 'O', 'H', '? aide', 'qq']));
  return lines;
}
function renderPreview(t, PW, H) {
  if (!t) return [];
  const st = status(t); const L = [];
  if (t.summary) return [`${C.b}${cut(t.title, PW)}${C.r}`, '', ...wrap('Ces conversations Hermès sont ouvertes mais sans activité récente : elles ne tournent pas. Entrée les déplie / les replie. H = profils Hermès. t3tui ls --all-hermes les liste toutes.', PW).map(l => `${C.d}${l}${C.r}`)];
  if (t.hgw) return gwPreview(t, PW, H);
  if (t.live) { L.push(`${C.b}${cut(t.title, PW)}${C.r}`); L.push(`${st.col}${st.ic} ${st.txt}${C.r}`); L.push(`${C.d}${cut(`pid ${t.pid}${t.cwd ? ' · ' + t.cwd.replace(HOME, '~') : ''}${t.cid ? ' · id ' + t.cid : ''}`, PW)}${C.r}`); L.push('');
    const txt = t.bg ? 'Session Claude Code native en tâche de fond. Entrée l’ouvre ici en plein écran (vrai Claude Code) ; ← ou Ctrl+Z revient au menu, elle continue de tourner. x l’arrête (conversation gardée), D la retire de la liste.'
      : t.claude ? 'Claude Code ouvert dans une fenêtre Terminal. On ne peut pas s’y attacher d’ici : il continue dans sa fenêtre. x le ferme (après confirmation).'
      : 'Session lancée dans un terminal (hors T3). On ne peut pas s’y attacher d’ici : elle continue dans sa fenêtre Terminal. x la ferme (après confirmation).';
    for (const l of wrap(txt, PW)) L.push(`${C.d}${l}${C.r}`); return L; }
  if (TERMS.has(t.id)) { L.push(`${C.b}${cut(t.title, PW)}${C.r}`); L.push(`${C.cy}⌨ terminal T3 sans provider${C.r}${C.d} · ${t.project} · ${ago(t.upd)}${C.r}`); L.push('');
    for (const l of wrap('Shell tenu par le serveur T3 (survit à la déconnexion, visible dans le tiroir Terminal de T3 web). Entrée s’y rattache, Tab revient au menu, x l’archive (ferme le shell), D le supprime.', PW)) L.push(`${C.d}${l}${C.r}`); return L; }
  L.push(`${C.b}${cut(t.title, PW)}${C.r}`);
  L.push(`${st.col}${st.ic} ${st.txt}${C.r}${C.d} · ${cut(`${provName(t.prov)} · ${t.model || ''}`, PW - w(st.txt) - 5)}${C.r}`);
  L.push(`${C.d}${cut(`${t.project} · ${ago(t.upd)}`, PW)}${C.r}`);
  const al = activityLines(t, PW); if (al.length) L.push(...al); const rl = rotLines(t, PW); if (rl.length) L.push(...rl); L.push('');
  const pv = S.preview.get(t.id);
  if (!pv || pv.upd !== t.upd) { if (!pv?.loading) loadPreview(t); if (!pv) { L.push(`${C.d}…${C.r}`); return L; } }
  const body = [];
  for (const m of (pv.msgs || []).slice(-6)) { body.push(m.role === 'user' ? `${C.cy}Toi${C.r}` : `${C.gr}Agent${C.r}`); for (const l of wrap(m.text || '', PW).slice(0, 12)) body.push(l); body.push(''); }
  return [...L, ...body.slice(-(H - L.length))];
}
async function loadPreview(t) {
  const prev = S.preview.get(t.id); S.preview.set(t.id, { ...(prev || {}), loading: true });
  const r = await t3(['thread', 'show', '--json', '--messages', '6', t.id], undefined, 8000);
  let msgs = prev?.msgs || []; try { msgs = JSON.parse(r.out).messages || msgs; } catch {}
  S.preview.set(t.id, { upd: t.upd, msgs, loading: false }); draw();
}
// ───────────────────────── flux en direct d'un tour T3 (outils, texte partiel) ─────────────────────────
// Quand T3 pilote lui-même l'agent (pas de terminal natif), on lit les éléments du tour dans la projection T3
// (même source que l'app web) et on les montre comme le fait le vrai terminal : ⏺ Outil(args) / ⎿ sortie / texte au fil de l'eau.
function loadStream(tid) {
  const rows = sql(`SELECT i.type, i.status, json_extract(i.payload_json,'$.startedAt') st, json_extract(i.payload_json,'$.streaming') sm,
      substr(json_extract(i.payload_json,'$.text'),1,2400) text, json_extract(i.payload_json,'$.toolName') tool,
      substr(CASE json_type(i.payload_json,'$.input') WHEN 'text' THEN json_extract(i.payload_json,'$.input') ELSE json_extract(i.payload_json,'$.input') END,1,500) inp,
      substr(CASE json_type(i.payload_json,'$.output') WHEN 'text' THEN json_extract(i.payload_json,'$.output') ELSE json_extract(i.payload_json,'$.output') END,-400) outp,
      json_extract(i.payload_json,'$.fileName') fn, json_extract(i.payload_json,'$.title') title, json_extract(i.payload_json,'$.failure.message') fail,
      json_extract(i.payload_json,'$.retry.attempt') ra, json_extract(i.payload_json,'$.retry.maxAttempts') rm, json_extract(i.payload_json,'$.message') msg
    FROM orchestration_v2_projection_turn_items i
    WHERE i.thread_id='${esc(tid)}' AND i.run_id=(SELECT r.run_id FROM orchestration_v2_projection_runs r WHERE r.thread_id='${esc(tid)}' ORDER BY r.ordinal DESC LIMIT 1)
      AND i.type NOT IN ('checkpoint','run_interrupt_request','run_interrupt_result','notification')
    ORDER BY st, i.ordinal LIMIT 80`);
  return rows || [];
}
function streamLines(items, W) {
  const L = []; const one = x => clean(String(x ?? '')).replace(/\s+/g, ' ').trim();
  const dot = st => st === 'failed' ? C.re + '⏺' : /running|pending|waiting/.test(st) ? C.ye + '⏺' : C.gr + '⏺';
  let lastReason = -1; items.forEach((x, i) => { if (x.type === 'reasoning') lastReason = i; });
  items.forEach((x, i) => {
    const run = /running|pending|waiting/.test(x.status);
    if (x.type === 'command_execution' && /^Preparing workspace/.test(String(x.inp || ''))) return;
    if (x.type === 'user_message') { for (const l of wrap(String(x.text || ''), W - 3).slice(0, 4)) L.push(`${C.cy}${L.length && L[L.length - 1].startsWith(C.cy) ? ' ' : '❯'}${C.r} ${l}`); L.push(''); }
    else if (x.type === 'reasoning') { if (i === lastReason && (run || x.sm)) L.push(`${C.d}✻ ${cut(one((x.text || '').split('\n').filter(Boolean).pop() || 'réflexion…'), W - 4)}${C.r}`); }
    else if (x.type === 'assistant_message') { const ls = wrap(String(x.text || ''), W - 3); ls.forEach((l, j) => L.push(`${j ? ' ' : dot(x.status)}${C.r} ${l}`)); if (x.sm || run) L[L.length - 1] += `${C.ye}▍${C.r}`; L.push(''); }
    else if (x.type === 'command_execution') { L.push(`${dot(x.status)}${C.r} ${C.b}Bash${C.r}${C.d}(${cut(one(x.inp), W - 12)})${C.r}`); const o = String(x.outp || '').split('\n').map(one).filter(Boolean).slice(-2); for (const l of o) L.push(`  ${C.d}⎿ ${cut(l, W - 6)}${C.r}`); if (run) L.push(`  ${C.d}⎿ en cours…${C.r}`); }
    else if (x.type === 'dynamic_tool') { L.push(`${dot(x.status)}${C.r} ${C.b}${cut(one(x.tool || 'outil'), 28)}${C.r}${C.d}(${cut(one(x.inp), W - 36)})${C.r}`); const o = one(x.outp); if (o) L.push(`  ${C.d}⎿ ${cut(o, W - 6)}${C.r}`); else if (run) L.push(`  ${C.d}⎿ en cours…${C.r}`); }
    else if (x.type === 'file_change') L.push(`${dot(x.status)}${C.r} ${C.b}Édition${C.r}${C.d}(${cut(one(x.fn), W - 14)})${C.r}`);
    else if (x.type === 'subagent') L.push(`${C.d}⚙ ${cut(one(x.title || 'sous-agent'), W - 4)}${run ? ' …' : ''}${C.r}`);
    else if (x.type === 'error') L.push(`${C.re}✗ ${cut(one(x.title || 'erreur') + (x.fail ? ' · ' + one(x.fail) : '') + (x.ra ? ` · essai ${x.ra}/${x.rm}` : ''), W - 4)}${C.r}`);
    else if (x.type === 'system_notice') L.push(`${C.d}· ${cut(one(x.msg || x.title), W - 4)}${C.r}`);
  });
  return L;
}
function renderChat() {
  const W = cols(), H = rows(), c = S.chat; const t = c.t; const st = status(t); const L = [];
  L.push(header());
  L.push(`${C.b}${cut(t.title, W - 2)}${C.r}`);
  L.push(`${C.d}${cut(`${st.ic} ${st.txt} · ${provName(t.prov)} · ${t.model || ''} · ${t.project}`, W)}${C.r}`.replace(st.ic, `${st.col}${st.ic}${C.d}`));
  const inLines = wrap('> ' + c.input.text + '█', W - 1); const inH = Math.min(6, inLines.length);
  const act = [...activityLines(t, W - 2, 5, working(t) && S.stream?.tid === t.id && S.stream.items.length > 0), ...rotLines(t, W - 2)].slice(0, 6);
  const sl = slashState(c); const slH = sl ? Math.min(8, Math.max(1, sl.items.length)) + 1 : 0;
  const bodyH = H - 3 - inH - 2 - act.length - slH;
  const body = [];
  for (const m of c.msgs) { body.push(m.role === 'user' ? `${C.cy}${C.b}Toi${C.r}` : `${C.gr}${C.b}Agent${C.r}`); for (const l of wrap(m.text || '', W - 1)) body.push(l); body.push(''); }
  if (!c.msgs.length) body.push(c.loading ? `${C.d}chargement…${C.r}` : `${C.d}(aucun message)${C.r}`);
  if (working(t)) {
    const si = S.stream?.tid === t.id ? S.stream.items : [];
    if (si.length) { let lu = -1; c.msgs.forEach((m, i) => { if (m.role === 'user') lu = i; });
      // l'historique avant le tour en cours reste visible, puis le flux du tour (remplace le message partiel déjà dans c.msgs)
      body.length = 0; for (const m of c.msgs.slice(0, Math.max(0, lu))) { body.push(m.role === 'user' ? `${C.cy}${C.b}Toi${C.r}` : `${C.gr}${C.b}Agent${C.r}`); for (const l of wrap(m.text || '', W - 1)) body.push(l); body.push(''); }
      body.push(`${C.d}── tour en cours · flux en direct ──${C.r}`); body.push(...streamLines(si, W - 1)); }
    else body.push(`${C.ye}● l’agent travaille…${C.r}`);
  }
  const maxScroll = Math.max(0, body.length - bodyH); c.scroll = Math.min(c.scroll, maxScroll);
  const start = Math.max(0, body.length - bodyH - c.scroll);
  const view = body.slice(start, start + bodyH); while (view.length < bodyH) view.push('');
  L.push(...view);
  for (const a of act) L.push(' ' + a);
  if (sl) { L.push(`${C.d}${cut(`commandes ${provName(t.prov)} · ↑↓ choisir · Entrée lancer · ${sl.loading ? 'chargement…' : sl.items.length + ' résultat(s)'}`, W - 1)}${C.r}`);
    if (!sl.items.length) L.push(` ${C.d}${sl.loading ? '…' : 'aucune commande ne correspond (Entrée envoie le texte tel quel)'}${C.r}`);
    const top = Math.max(0, Math.min(sl.sel - 3, sl.items.length - 8));
    for (let i = top; i < Math.min(sl.items.length, top + 8); i++) { const x = sl.items[i]; const tag = x.kind === 'term' ? `${C.ma}[terminal]${C.r} ` : x.kind === 'local' ? `${C.cy}[t3tui]${C.r} ` : x.kind === 'skill' ? `${C.gr}[skill]${C.r} ` : '';
      const row = ` ${i === sl.sel ? '▸' : ' '} ${pad(cut(x.ins, 30), 30)} ${tag}${C.d}${cut(x.desc + (x.hint ? ' ' + x.hint : ''), W - 46)}${C.r}`; L.push(i === sl.sel ? `${C.i}${strip(row)}${C.r}` : row); } }
  L.push(S.msg && Date.now() - S.msgT < 6000 ? ` ${S.msg}` : `${C.d}${'─'.repeat(W)}${C.r}`);
  L.push(...inLines.slice(-inH));
  L.push(footerLine(working(t) ? ['Tab menu', 'Ctrl-T terminal natif (arrête le tour)', 'Ctrl-X stop', 'PgUp/PgDn défiler'] : ['Tab menu', 'Entrée envoyer', '/ commandes', 'Ctrl-T terminal natif', 'Ctrl-J nouvelle ligne', 'PgUp/PgDn défiler', 'Ctrl-X stop'], ['Tab menu', 'Ctrl-T natif', 'Ctrl-X stop']));
  return L;
}
function renderPicker() {
  const p = S.picker, W = cols(), H = rows(); const L = [header(), `${C.d}${'─'.repeat(W)}${C.r}`, ` ${C.b}${p.title}${C.r}`, ''];
  const bodyH = H - 7; if (p.sel < p.top) p.top = p.sel; if (p.sel >= p.top + bodyH) p.top = p.sel - bodyH + 1;
  for (let i = p.top; i < Math.min(p.items.length, p.top + bodyH); i++) {
    const it = p.items[i]; const row = ` ${i === p.sel ? '▸' : ' '} ${p.numbers && i < 9 ? `${C.cy}${i + 1}${C.r} ` : ''}${pad(cut(it.label, 28), 28)} ${C.d}${cut(it.hint || '', W - 36)}${C.r}`;
    L.push(i === p.sel ? `${C.i}${strip(row)}${C.r}` : it.dim ? `${C.d}${strip(row)}${C.r}` : row);
  }
  while (L.length < H - 2) L.push('');
  L.push(S.msg && Date.now() - S.msgT < 6000 ? ` ${S.msg}` : '');
  L.push(footerLine([p.numbers ? '↑↓ ou 1-9 choisir' : '↑↓ choisir', 'Entrée valider', ...(p.extraKeys || []), 'Tab retour'], ['↑↓', 'Entrée', 'Tab']));
  return L;
}
function renderForm() {
  const f = S.form, W = cols(), H = rows(); const L = [header(), `${C.d}${'─'.repeat(W)}${C.r}`];
  L.push(` ${C.b}Nouvelle session ${f.kindLabel}${C.r}`); L.push('');
  const fields = f.kind === 'term' ? [['Projet', `${f.project.title}  ${C.d}(${f.project.root.replace(HOME, '~')})${C.r}`], ['Titre', f.title.text + (f.field === 'title' ? '█' : '') || '']] : [['Compte', f.prov ? `${f.prov.name}${f.provs.length > 1 ? '  ← →' : ''}` : '(aucun)'], ['Modèle', f.model || '?'], ['Projet', `${f.project.title}  ${C.d}(${f.project.root.replace(HOME, '~')})${C.r}`], ['Titre', f.title.text + (f.field === 'title' ? '█' : '') || ''], ...(f.kind === 'cterm' ? [] : [['Mode', f.native ? `${C.gr}terminal natif${C.r} ${C.d}(Ctrl-T : chat T3)${C.r}` : `chat T3 ${C.d}(Ctrl-T : terminal natif)${C.r}`]]), ['Message', '']];
  for (const [k, v] of fields) { const act = (k === 'Titre' && f.field === 'title') || (k === 'Message' && f.field === 'msg');
    L.push(` ${act ? C.cy + '▸' : ' '} ${pad(k, 8)}${C.r} ${k === 'Message' ? '' : v}`); }
  if (f.kind !== 'term') for (const l of wrap(f.msg.text + (f.field === 'msg' ? '█' : ''), W - 6).slice(-(H - 14))) L.push(`     ${l}`);
  while (L.length < H - 3) L.push('');
  L.push(` ${C.d}${f.kind === 'term' ? 'Shell dans le dossier du projet, tenu par T3 (survit à la déconnexion). Entrée crée et ouvre. Tab = retour au menu.' : f.kind === 'cterm' ? 'Titre = nom de la session. Message facultatif. Entrée crée la session et l’ouvre en plein écran.' : 'Le titre est facultatif (vide = titre automatique). Ctrl-P change de projet.'}${C.r}`);
  L.push(S.msg && Date.now() - S.msgT < 6000 ? ` ${S.msg}` : '');
  L.push(footerLine(['↑↓ champ', 'Entrée lancer', 'Ctrl-J nouvelle ligne', 'Ctrl-P projet', '← → compte', 'Ctrl-T mode', 'Tab menu'], ['↑↓', 'Entrée lancer', 'Tab menu']));
  return L;
}
function renderHelp() {
  const L = [header(), `${C.d}${'─'.repeat(cols())}${C.r}`];
  const H = [
    ['Partout', ''], ['Tab', 'revenir au menu (depuis une conversation, un terminal Claude/Hermès, un formulaire) · dans la liste : rouvre la dernière session'],
    ['Tab Tab', 'dans un vrai terminal (Claude terminal, Hermès natif) : envoie une vraie tabulation à l’agent'], ['Échap Maj+Tab', 'jamais interceptés : ils vont toujours à l’agent'], ['', ''],
    ['Liste', ''], ['↑ ↓  j k', 'choisir une session'], ['Entrée', 'ouvrir le VRAI terminal du fournisseur (Claude Code, Codex, Hermès) sur le même compte et la même conversation · Tab revient, la session continue'], ['v', 'vue chat T3 (lire / écrire dans le fil) · V masque l’aperçu'], ['H', 'vue Hermès : profils, gateway, cron, kanban, conversations'], ['P', 'fournisseurs et comptes : état, 5 h / semaine, ajouter, supprimer, connexion, primaire, rotation'], ['n', 'nouvelle session : Claude, Claude terminal, Codex, Hermès, chaque fournisseur T3 activé, Terminal T3, shell'],
    ['O', 'réglages T3 (permission, modèle, effort, raccourcis) · t3tui settings'],
    ['r', 'renommer (titre libre)'], ['a', 'titre automatique (T3 le régénère)'], ['x', 'archiver (récupérable avec A puis u)'], ['D', 'supprimer définitivement (demande « y »)'],
    ['s', 'arrêter le tour en cours'], ['o', 'lien T3 web / iPhone de la session'], ['/', 'chercher'], ['p', 'filtrer par projet'], ['A', 'voir les archivés · u désarchive'], ['⚙', 'workflow ou sous-agent en cours (détail dans l’aperçu)'],
    ['F5  Ctrl-R', 'rafraîchir'], ['q q', 'quitter vers le shell (les sessions continuent)'], ['', ''],
    ['Session ouverte', ''], ['Ctrl-T', 'passer dans le terminal natif de cette conversation (/login, /usage, /resume… marchent)'], ['/compte', 'changer de compte dans la conversation (5 h / semaine, p épingle, r renvoie le message)'], ['Terminal natif', 'Ctrl-] = changer de compte (le CLI redémarre sur le nouveau compte et reprend la conversation si possible) · Tab = menu'], ['Entrée', 'envoyer le message'], ['/', 'commandes du fournisseur (Claude, Codex, Hermès…) · [t3tui] /model /plan /clear /terminal'], ['Ctrl-J', 'nouvelle ligne'], ['PgUp PgDn', 'défiler'], ['Ctrl-X', 'arrêter le tour'], ['Échap', 'efface la saisie (ne quitte jamais)'], ['', ''],
    ['Fournisseurs (P)', ''], ['a D r L', 'ajouter · supprimer (y, sauvegarde) · rafraîchir · connexion dans un terminal T3'], ['p f [ ] e', 'primaire · dans/hors rotation · ordre · activer/désactiver'], ['↻ ↩', 'basculement automatique de compte / retour au primaire (aperçu de la session)'], ['', ''],
    ['◈', 'session Hermès en cours (Discord, Telegram…) · Entrée la reprend'], ['', ''],
    ['/', 'commandes du fournisseur · [t3tui] /model /plan /mode /effort /approve /deny /mcp /terminal'],
    ['J', 'plugin jobs (s’il est configuré) : start/stop/restart, gateway (simulation puis confirmation)'], ['', ''],
    ['Vue Hermès (H)', ''],
    ['badges', '● servi par la gateway · ⏱ crons · ▣ tâches kanban ouvertes · ◈ conversations en cours · D relié à Discord'], ['Entrée', 'conversations du profil → Entrée reprend dans Hermès natif (Tab revient) · n nouvelle · t dans T3'], ['c', 'tâches cron du profil : p pause/reprise · r lancer (confirmation)'],
    ['L E i K', 'logs gateway · erreurs · statut · kanban'], ['g', 'gateway : statut, profils, redémarrer/arrêter (confirmation « y » ; avec le plugin jobs : simulation d’abord)'], ['', ''],
    ['Shell', 't3tui relance le menu · touch ~/.config/t3tui/off le coupe au login · T3TUI=0 pour une fois'],
  ];
  for (const [k, v] of H) L.push(v ? ` ${C.cy}${pad(k, 12)}${C.r} ${cut(v, cols() - 15)}` : ` ${C.b}${k}${C.r}`);
  while (L.length < rows() - 1) L.push(''); L.push(footerLine(['une touche pour revenir'], ['une touche']));
  return L;
}
function renderConfirm(base) { const c = S.confirm; const L = base; L[L.length - 2] = ` ${C.ye}${C.b}${c.text}${C.r} ${C.d}${c.hint}${C.r}`; return L; }
function renderPrompt(base) { const p = S.input; const L = base; L[L.length - 2] = ` ${C.cy}${p.label}${C.r} ${p.text}█`; L[L.length - 1] = footerLine(['Entrée valider', 'Échap annuler'], ['Entrée', 'Échap']); return L; }
let drawPending = false;
function draw() {
  if (drawPending) return; drawPending = true;
  setImmediate(() => { drawPending = false; let L;
    if (S.help) L = renderHelp();
    else if (S.mode === 'chat') L = renderChat();
    else if (S.mode === 'picker') L = renderPicker();
    else if (S.mode === 'form') L = renderForm();
    else if (S.mode === 'hermes' || S.mode === 'hsearch') L = renderHermes();
    else if (S.mode === 'prov' || (S.mode === 'prompt' && S.prevMode === 'prov')) L = renderProviders();
    else if (S.mode === 'settings' || (S.mode === 'prompt' && S.prevMode === 'settings')) L = renderSettings();
    else if (S.mode === 'jobs') L = renderJobs();
    else L = renderList();
    if (S.confirm) L = renderConfirm(L);
    else if (S.mode === 'prompt') L = renderPrompt(L);
    const H = rows(); L = L.slice(0, H); while (L.length < H) L.push('');
    out(E.home + L.map(l => l + C.r + E.el).join('\r\n'));
  });
}

// ───────────────────────── actions ─────────────────────────
const cur = () => items()[S.sel];
function ask(text, hint, onYes, strict = false) { S.confirm = { text, hint, onYes, strict }; draw(); }
function prompt(label, init, onOk, mode = 'prompt') { S.prevMode = S.mode; S.mode = mode; S.input = { label, text: init || '', onOk }; draw(); }
async function act(label, fn) { S.busy = label; draw(); try { await fn(); } catch (e) { note(`${C.re}${String(e.message || e).slice(0, 160)}${C.r}`); } S.busy = ''; refresh(); draw(); }

function renameCur() { const t = cur(); if (!t || t.live) return; prompt('Nouveau titre :', t.title, v => { v = v.trim(); if (!v) return; act('Renommage', async () => { await dispatch({ type: 'thread.metadata.update', threadId: t.id, title: v.slice(0, 120) }); note(`${C.gr}Renommé.${C.r}`); }); }); }
function autoTitleCur() { const t = cur(); if (!t || t.live) return; act('Titre automatique', async () => { await dispatch({ type: 'thread.metadata.update', threadId: t.id, regenerateTitle: true }); note(`${C.gr}Titre en cours de régénération par T3.${C.r}`); }); }
function archiveCur() {
  const t = cur(); if (!t) return;
  if (t.live && t.bg) return ask(`Arrêter « ${cut(t.title, 36)} » ?`, 'Entrée/y = oui (conversation gardée, claude attach la relance)', () => act('Arrêt', async () => { const r = await run(CLAUDE, ['stop', t.cid]); note(r.ok ? `${C.gr}Arrêtée.${C.r}` : `${C.re}${cut(r.err, 140)}${C.r}`); agentsCache.t = 0; }));
  if (t.hgw) { note(`${C.ye}Session Hermès / registre : gérée par sa passerelle, t3tui ne la ferme pas d’ici.${C.r}`); return draw(); }
  if (t.live && !t.pid) { note(`${C.ye}Pas de process à fermer.${C.r}`); return draw(); }
  if (t.live) return ask(`Fermer ${t.kind} (pid ${t.pid}, ${t.tty}) ?`, 'Entrée/y = oui · autre touche = non', () => { try { process.kill(t.pid, 'SIGTERM'); note(`${C.gr}Signal envoyé à ${t.pid}.${C.r}`); } catch (e) { note(`${C.re}${e.message}${C.r}`); } setTimeout(() => { refresh(); draw(); }, 800); });
  if (S.archived) return;
  ask(`Archiver « ${cut(t.title, 40)} » ?`, 'Entrée/y = oui · autre touche = non (récupérable : A puis u)', () => act('Archivage', async () => { if (working(t)) await dispatch({ type: 'thread.stop', threadId: t.id, reason: 'archived from t3tui' }).catch(() => {}); if (TERMS.has(t.id)) await closeT3Term(t.id); if (NT[t.id]) { await closeT3Term(t.id, 'native'); delete NT[t.id]; saveNT(); } await dispatch({ type: 'thread.archive', threadId: t.id }); note(`${C.gr}Archivé.${C.r}`); }));
}
function unarchiveCur() { const t = cur(); if (!t || !S.archived) return; act('Désarchivage', async () => { await dispatch({ type: 'thread.unarchive', threadId: t.id }); note(`${C.gr}Désarchivé.${C.r}`); }); }
function deleteCur() { const t = cur(); if (!t) return;
  if (t.live && t.bg) return ask(`Retirer « ${cut(t.title, 36)} » de la liste ?`, 'tape y (la conversation reste dans claude --resume)', () => act('Retrait', async () => { if (t.busy) await run(CLAUDE, ['stop', t.cid]); const r = await run(CLAUDE, ['rm', t.cid]); note(r.ok ? `${C.gr}Retirée.${C.r}` : `${C.re}${cut(r.err || r.out, 140)}${C.r}`); agentsCache.t = 0; }), true);
  if (t.live) return; ask(`SUPPRIMER DÉFINITIVEMENT « ${cut(t.title, 36)} » ?`, 'tape y pour confirmer · autre touche = non', () => act('Suppression', async () => { if (working(t)) await dispatch({ type: 'thread.stop', threadId: t.id, reason: 'deleted from t3tui' }).catch(() => {}); if (TERMS.has(t.id)) { await closeT3Term(t.id); TERMS.delete(t.id); saveTerms(); } if (NT[t.id]) { await closeT3Term(t.id, 'native'); delete NT[t.id]; saveNT(); } await dispatch({ type: 'thread.delete', threadId: t.id }); S.preview.delete(t.id); note(`${C.gr}Supprimé.${C.r}`); }), true); }
function stopThread(t) { if (!t || t.live) return; if (!working(t)) return note('Rien en cours sur cette session.'); act('Arrêt', async () => { await dispatch({ type: 'thread.stop', threadId: t.id, reason: 'stopped from t3tui' }); note(`${C.gr}Arrêté.${C.r}`); }); }
function linkThread(t) {
  if (!t || t.live) return; const u = turl(t.id);
  if (!process.env.SSH_CONNECTION && process.platform === 'darwin' && T3URL) { execFile('/usr/bin/open', [u], () => {}); note(`ouvert : ${u}`); }
  else note(`${C.cy}${u}${C.r}`);
}

// new session flow
function startNew() {
  S.picker = { title: 'Nouvelle session', numbers: true, sel: 0, top: 0, items: sessionKinds().map(k => ({ ...k, hint: k.key === 'shell' || k.key === 'term' ? k.hint : (providersFor(k.key).length ? k.hint : `${k.hint} — indisponible sur cette machine`) })),
    onPick: k => { if (k.key === 'shell') return quit(); if (k.key === 'term') return openForm(k); if (k.key === 'cterm' && !CLAUDE) return note(`${C.re}claude introuvable sur ce Mac.${C.r}`); if (!providersFor(k.key).length) return note(`${C.re}${k.label} n’est pas configuré dans T3 sur ce Mac.${C.r}`); openForm(k); } };
  S.mode = 'picker'; draw();
  if (!PROVIDERS?.length) loadProviders().then(draw);
}
function defaultProject() {
  const ps = loadProjects(); const cwd = process.cwd();
  const t = cur(); const fromSel = t && !t.live ? ps.find(p => p.id === t.pid) : null;
  return ps.filter(p => p.root && (cwd + '/').startsWith(p.root + '/')).sort((a, b) => b.root.length - a.root.length)[0]
    || ps.find(p => p.id === CONF.lastProject) || fromSel || (LC().preferredProject && ps.find(p => p.title.toLowerCase().includes(String(LC().preferredProject).toLowerCase()))) || ps[0];
}
function openForm(k) {
  const prov = defaultProvider(k.key); const proj = defaultProject();
  if (!proj) return note(`${C.re}Aucun projet T3 sur ce Mac.${C.r}`);
  S.form = { kind: k.key, kindLabel: k.label, provs: providersFor(k.key), prov, model: prov ? modelFor(k.key, prov) : null, project: proj, title: { text: '' }, msg: { text: '' }, field: 'title' };
  S.form.native = nativeMode() && !!prov && !['cterm', 'term'].includes(k.key) && !!nativeSpec(prov.id, {});
  S.mode = 'form'; draw();
  // un compte dont le proxy est arrêté ne peut pas répondre : on propose d'office le premier qui répond
  if (prov && provDriver(prov.id) === 'claudeAgent') { const f0 = S.form; ROT.proxyProbeCached().then(px => { const down = new Set((px || []).filter(x => !x.up).flatMap(x => x.providers));
    if (S.form !== f0 || !down.has(f0.prov?.id)) return; const alt = f0.provs.find(p => !down.has(p.id)); if (!alt) return;
    f0.prov = alt; f0.model = modelFor(f0.kind, alt); f0.native = nativeMode() && !!nativeSpec(alt.id, {}) && !['cterm', 'term'].includes(f0.kind); note(`${C.ye}${provName(prov.id)} injoignable (proxy de comptes) → ${provName(alt.id)}.${C.r}`); draw(); }).catch(() => {}); }
}
function pickProject(after) {
  const ps = loadProjects();
  S.picker = { title: 'Projet', sel: Math.max(0, ps.findIndex(p => p.id === S.form.project.id)), top: 0, items: ps.map(p => ({ label: p.title, hint: (p.root || '').replace(HOME, '~'), p })), onPick: it => { S.form.project = it.p; S.mode = 'form'; draw(); }, onCancel: () => { S.mode = 'form'; draw(); } };
  S.mode = 'picker'; draw();
}
async function launchForm() {
  const f = S.form; const msg = f.msg.text.trim();
  if (f.kind === 'term') return createT3Term(f);
  if (f.native && f.kind !== 'cterm') { if (!f.prov || !f.model) return note(`${C.re}Fournisseur ou modèle introuvable.${C.r}`); CONF[f.kind] = { ...(CONF[f.kind] || {}), provider: f.prov.id }; saveConf(); return createNativeSession(f, msg); }
  if (!msg && f.kind !== 'cterm') return note(`${C.ye}Écris le premier message pour l’agent.${C.r}`);
  if (!f.prov || !f.model) return note(`${C.re}Fournisseur ou modèle introuvable.${C.r}`);
  CONF[f.kind] = { ...(CONF[f.kind] || {}), provider: f.prov.id }; CONF.lastProject = f.project.id; saveConf();
  if (f.kind === 'cterm') return launchClaudeTerm(f, msg);
  const args = ['thread', 'start', '--json', '--provider', f.prov.id, '--model', f.model];
  if (f.title.text.trim()) args.push('--title', f.title.text.trim()); else args.push('--generate-title');
  args.push(f.project.id, '-');
  S.busy = `Création de la session ${f.kindLabel}`; draw();
  const r = await t3(args, msg, 60000); S.busy = '';
  let id = null; try { id = JSON.parse(r.out).threadId; } catch {}
  if (!r.ok || !id) { note(`${C.re}Échec : ${cut((r.err || r.out).replace(/\s+/g, ' '), 140)}${C.r}`); draw(); return; }
  await applyEffort(id, f.prov.id, f.model);
  refresh(); const t = S.threads.find(x => x.id === id) || { id, title: f.title.text || msg.split('\n')[0], prov: f.prov.id, model: f.model, project: f.project.title, run: 'running', pend: 0, upd: new Date().toISOString() };
  openChat(t); note(`${C.gr}Session créée — visible aussi dans T3 web et sur l’iPhone.${C.r}`);
}

// attacher une session Claude native (plein écran, vrai Claude Code), puis revenir au menu
function suspendTui() { clearInterval(refreshTimer); process.stdin.removeListener('data', onData); try { process.stdin.setRawMode(false); } catch {} process.stdin.pause(); out(E.bpOff + E.show + E.noalt); }
function resumeTui() { out(E.alt + E.hide + E.bpOn + E.clear); try { process.stdin.setRawMode(true); } catch {} process.stdin.resume(); process.stdin.on('data', onData); agentsCache.t = 0; refresh(); draw(); startTimer(); }
// lance un vrai programme terminal (claude attach, hermes…) derrière le proxy Tab : Tab = retour au menu, Tab Tab = tabulation
function runTerminal(bin, args, cwd, label, after) {
  suspendTui();
  out(`${C.d}── ${label} · Tab = retour au menu · Tab Tab = tabulation · Échap va à l’agent ──${C.r}\r\n`);
  const useProxy = PY && fs.existsSync(TABPROXY) && process.env.T3TUI_TABPROXY !== '0';
  const p = useProxy ? spawn(PY, [TABPROXY, '--', bin, ...args], { stdio: 'inherit', cwd: cwd && fs.existsSync(cwd) ? cwd : HOME })
                     : spawn(bin, args, { stdio: 'inherit', cwd: cwd && fs.existsSync(cwd) ? cwd : HOME });
  p.on('exit', code => { resumeTui(); if (code === 100) note(`${C.gr}Retour au menu — ${label} continue (Tab dans la liste pour y revenir).${C.r}`); if (after) after(code); draw(); });
  p.on('error', e => { resumeTui(); note(`${C.re}${e.message}${C.r}`); });
}
function attachClaude(id, cwd) { S.last = { kind: 'claude', id, cwd }; runTerminal(CLAUDE, ['attach', id], cwd, 'Claude terminal'); }
function trustDir(dir) { // équivaut à accepter l'invite « Do you trust this folder? » de Claude Code
  const f = path.join(HOME, '.claude.json');
  try { const bdir = path.join(CFGDIR, 'backups'); fs.mkdirSync(bdir, { recursive: true }); const b = path.join(bdir, 'claude.json.before-trust');
    if (!fs.existsSync(b)) fs.copyFileSync(f, b, fs.constants.COPYFILE_EXCL);
    const j = JSON.parse(fs.readFileSync(f, 'utf8')); j.projects = j.projects || {}; j.projects[dir] = { ...(j.projects[dir] || {}), hasTrustDialogAccepted: true };
    const tmp = f + '.t3tui.tmp'; fs.writeFileSync(tmp, JSON.stringify(j, null, 2), { mode: 0o600 }); fs.renameSync(tmp, f);
    fs.appendFileSync(path.join(CFGDIR, 'actions.log'), `${new Date().toISOString()} trusted ${dir} in ~/.claude.json\n`); return true; } catch { return false; }
}
async function launchClaudeTerm(f, msg) {
  const name = f.title.text.trim() || (msg ? msg.split('\n')[0].slice(0, 50) : `${f.project.title} · ${new Date().toTimeString().slice(0, 5)}`);
  const args = ['--bg', ...seatArgs(f.prov.id), '--dangerously-skip-permissions', '-n', name]; if (f.model) args.push('--model', f.model); if (msg) args.push(msg);
  S.busy = 'Création de la session Claude terminal'; draw();
  const r = await run(CLAUDE, args, undefined, 60000, { cwd: f.project.root && fs.existsSync(f.project.root) ? f.project.root : HOME }); S.busy = '';
  const id = (r.out.match(/\b([0-9a-f]{8})\b/) || [])[1];
  if (!r.ok && /not trusted/i.test(r.err + r.out) && !f.trustTried) {
    const dir = f.project.root;
    return ask(`Claude ne fait pas encore confiance à ${dir.replace(HOME, '~')}. Lui faire confiance ?`, 'Entrée/y = oui (comme accepter l’invite de Claude)', () => { f.trustTried = true; if (trustDir(dir)) launchClaudeTerm(f, msg); else { note(`${C.re}Impossible de modifier ~/.claude.json.${C.r}`); draw(); } });
  }
  if (!r.ok || !id) { note(`${C.re}Échec : ${cut((r.err || r.out).replace(/\s+/g, ' '), 140)}${C.r}`); S.mode = 'list'; draw(); return; }
  S.mode = 'list'; attachClaude(id, f.project.root);
}
// chat
function openChat(t, force) { if (t?.rt && !t.sid) { if (t.nsid && /claude/.test(t.rtype)) return runTerminal(CLAUDE, ['--resume', t.nsid], t.cwd, `Claude · ${cut(t.title, 30)}`); note(`${C.ye}Session du registre sans reprise native (${t.rtype}).${C.r}`); return draw(); }
  if (t?.summary) { S.hAll = !S.hAll; GWC.t = 0; refresh(); draw(); return; }
  if (t?.hgw) return hermesResume(t.profile, t.sid);
  if (t?.live && t.bg) return attachClaude(t.cid, t.cwd);
  if (t && !t.live && TERMS.has(t.id)) return attachT3Term(t);
  if (!t || t.live) { if (t?.live) note('Session ouverte dans une fenêtre Terminal : impossible de s’y attacher d’ici.'); draw(); return; }
  const ln = !force && LIVE_NATIVE.get(nativeOf(t)); if (ln) return ask('Session ouverte dans un Terminal — Tab pour revenir, ou reprendre ici ?', `pid ${ln.pid} : la reprendre ici peut brouiller le terminal · Entrée/y = reprendre ici · autre touche = rester dans le menu`, () => openChat(t, true));
  S.last = { kind: 'chat', t }; S.todos.set(t.id, loadTodos(t.id));
  S.chat = { t, msgs: S.preview.get(t.id)?.msgs || [], scroll: 0, loading: true, input: { text: '' }, timer: null }; S.mode = 'chat'; ensureSlash(S.chat); pollChat(); }
async function pollChat() {
  const c = S.chat; if (!c || S.mode !== 'chat') return; clearTimeout(c.timer);
  const r = await t3(['thread', 'show', '--json', '--messages', '40', c.t.id], undefined, 10000);
  dbg(`poll ok=${r.ok} len=${r.out.length} err=${r.err.slice(0,120)}`); if (S.chat !== c) return; c.loading = false;
  try { const j = JSON.parse(r.out); c.msgs = j.messages || c.msgs; const th = j.thread || {};
    c.t = { ...c.t, title: th.title || c.t.title, run: th.status === 'completed' ? 'completed' : th.status === 'failed' ? 'failed' : th.activeRunId ? 'running' : (th.status || c.t.run), pend: th.pendingRequestCount || 0, model: th.model || c.t.model, upd: th.updatedAt || c.t.upd };
    if (j.error || th.status === 'failed') { const er = j.error?.message || j.error || ''; if (er) note(`${C.re}${cut(String(er), 150)}${C.r}`); }
  } catch (e) { dbg('poll parse ' + e.message); }
  dbg(`status run=${c.t.run} msgs=${c.msgs.length}`); draw(); c.timer = setTimeout(pollChat, working(c.t) || Date.now() < (c.fastUntil || 0) ? 1500 : 6000);
}
async function sendChat() {
  const c = S.chat; const text = c.input.text.trim(); if (!text) return;
  if (await localSlash(c, text)) return;
  c.input.text = ''; c.fastUntil = Date.now() + 15000; c.msgs = [...c.msgs, { role: 'user', text }]; c.t = { ...c.t, run: 'running' }; c.scroll = 0; draw();
  const r = await t3(['thread', 'send', c.t.id, '-'], text, 30000);
  if (!r.ok) note(`${C.re}Envoi échoué : ${cut(r.err.replace(/\s+/g, ' '), 140)}${C.r}`); else note(working(c.t) ? 'Envoyé.' : 'Envoyé.');
  pollChat();
}
function closeChat() { if (S.chat) clearTimeout(S.chat.timer); S.chat = null; S.mode = 'list'; refresh(); draw(); }

function reopenLast() {
  const l = S.last; if (!l) { note('Aucune session ouverte récemment — Entrée pour en ouvrir une.'); draw(); return; }
  if (l.kind === 'chat') { const t = S.threads.find(x => x.id === l.t.id) || l.t; return openChat(t); }
  if (l.kind === 'claude') return attachClaude(l.id, l.cwd);
  if (l.kind === 'hermes') return hermesResume(l.profile, l.sid);
}
const provDriver = id => (PROVIDERS || []).find(p => p.id === id)?.driver || '';
function slashState(c) { // la palette s'affiche quand la saisie commence par / (ou $ pour Codex) sans espace
  const txt = c.input.text; if (!/^[\/$][^\s]*$/.test(txt)) { c.slash = null; return null; }
  if (txt.startsWith('$') && provDriver(c.t.prov) !== 'codex') { c.slash = null; return null; }
  const all = slashCache.get(`${c.t.prov}|${c.t.root || ''}`)?.list;
  if (!c.slash) c.slash = { sel: 0, items: [], loading: !all };
  c.slash.items = all ? slashMatches(all.filter(x => x.ins[0] === txt[0]), txt.slice(1)) : []; c.slash.loading = !all;
  if (c.slash.sel >= c.slash.items.length) c.slash.sel = Math.max(0, c.slash.items.length - 1);
  return c.slash;
}
function ensureSlash(c) { const key = `${c.t.prov}|${c.t.root || ''}`; if (slashCache.has(key) || c.slashLoading) return;
  c.slashLoading = true; loadSlash(c.t.prov, c.t.root || undefined).then(() => { c.slashLoading = false; draw(); }, () => { c.slashLoading = false; }); }
async function localSlash(c, text) { // commandes /model /plan /clear /rename /stop /terminal gérées par t3tui (API T3)
  { const tok = text.trim().split(/\s+/)[0]; const list = slashCache.get(`${c.t.prov}|${c.t.root || ''}`)?.list || []; const it = list.find(x => x.ins === tok && x.kind === 'term');
    if (it && nativeCapable(c.t) && nativeSpec(c.t.prov, {})) { c.input.text = ''; c.slash = null; closeChat(); openNative(c.t, { autoType: text.trim(), takeover: true }); return true; } }
  const m = text.match(/^\/(model|plan|clear|rename|stop|terminal|mode|effort|approve|deny|mcp|compte|account)(?:\s+([\s\S]*))?$/); if (!m) return false;
  const [, cmd, arg = ''] = m; c.input.text = ''; c.slash = null; const t = c.t;
  if (cmd === 'stop') { stopThread(t); return true; }
  if (cmd === 'compte' || cmd === 'account') { await compteCommand(c, arg); return true; }
  if (cmd === 'rename') { if (!arg.trim()) { c.input.text = '/rename '; note('Écris le nouveau titre après /rename.'); draw(); return true; }
    await act('Renommage', async () => { await dispatch({ type: 'thread.metadata.update', threadId: t.id, title: arg.trim().slice(0, 120) }); c.t = { ...c.t, title: arg.trim() }; note(`${C.gr}Renommé.${C.r}`); }); S.mode = 'chat'; draw(); return true; }
  if (cmd === 'plan') { const cur = sql(`SELECT json_extract(payload_json,'$.interactionMode') m FROM orchestration_v2_projection_threads WHERE thread_id='${esc(t.id)}'`)?.[0]?.m || 'default';
    const next = arg.trim() === 'off' ? 'default' : arg.trim() === 'on' ? 'plan' : (cur === 'plan' ? 'default' : 'plan');
    try { await dispatch({ type: 'thread.interaction-mode.set', threadId: t.id, interactionMode: next }); note(`${C.gr}Mode ${next === 'plan' ? 'plan activé (l’agent propose un plan avant d’agir)' : 'normal'}.${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
    draw(); return true; }
  if (cmd === 'model') { const p = (PROVIDERS || []).find(x => x.id === t.prov); const ms = p?.models || [];
    if (!ms.length) { note(`${C.re}Modèles inconnus pour ${provName(t.prov)}.${C.r}`); draw(); return true; }
    const want = arg.trim(); const direct = want && ms.find(x => x.slug === want || x.slug.endsWith(want));
    const apply = async slug => { try { await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: t.prov, model: slug } }); c.t = { ...c.t, model: slug }; note(`${C.gr}Modèle : ${slug} (prochain message).${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); } S.mode = 'chat'; draw(); };
    if (direct) { await apply(direct.slug); return true; }
    S.picker = { title: `Modèle pour « ${cut(t.title, 40)} » (${provName(t.prov)})`, sel: Math.max(0, ms.findIndex(x => x.slug === t.model)), top: 0, items: ms.map(x => ({ label: x.slug, hint: x.slug === t.model ? 'actuel' : (x.def ? 'par défaut' : '') , slug: x.slug })),
      onPick: it => apply(it.slug), onCancel: () => { S.mode = 'chat'; draw(); } }; S.mode = 'picker'; draw(); return true; }
  if (cmd === 'clear') { const p = (PROVIDERS || []).find(x => x.id === t.prov); const kind = p?.driver === 'claudeAgent' ? 'claude' : p?.driver === 'codex' ? 'codex' : (LC().localModelProviderId && t.prov === LC().localModelProviderId) ? 'unlock' : t.prov === 'hermes' ? 'hermes' : `prov:${t.prov}`;
    closeChat(); const k = sessionKinds().find(x => x.key === kind); if (k) { openForm(k); if (S.form && p) { S.form.prov = p; S.form.model = t.model || S.form.model; const pr = loadProjects().find(x => x.id === t.pid); if (pr) S.form.project = pr; draw(); } } return true; }
  if (cmd === 'mode') {
    const next = arg.trim();
    if (!SET.RUNTIME_MODES.includes(next)) { note(`Mode : ${SET.RUNTIME_MODES.join(', ')}`); draw(); return true; }
    try { await dispatch({ type: 'thread.runtime-mode.set', threadId: t.id, runtimeMode: next, createdAt: new Date().toISOString() }); note(`${C.gr}Permission : ${next}.${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
    draw(); return true;
  }
  if (cmd === 'effort') {
    const next = arg.trim();
    if (!SET.EFFORTS.includes(next)) { note(`Effort : ${SET.EFFORTS.join(', ')}`); draw(); return true; }
    if (!t.model) { note('Modèle inconnu pour cette session.'); draw(); return true; }
    try { await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: t.prov, model: t.model, options: [{ id: 'reasoningEffort', value: next }] } }); note(`${C.gr}Effort : ${next}.${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
    draw(); return true;
  }
  if (cmd === 'approve' || cmd === 'deny') { await respondApproval(t, cmd === 'approve' ? (arg.trim() === 'session' ? 'acceptForSession' : 'accept') : 'decline'); return true; }
  if (cmd === 'mcp') {
    const names = slashCache.get(`${t.prov}|${t.root || ''}`)?.mcp || [];
    note(names.length ? `MCP : ${names.join(', ')}` : 'Aucun serveur MCP publié par T3 pour ce fournisseur. /terminal ouvre l’interface native.');
    draw(); return true;
  }
  if (cmd === 'terminal' && !/^copie|fork/.test(arg.trim())) { if (!nativeCapable(t) || !nativeSpec(t.prov, {})) { note('/terminal : pas de terminal natif pour ce fournisseur.'); draw(); return true; } closeChat(); openNative(t, { takeover: true }); return true; }
  if (cmd === 'terminal') { if (provDriver(t.prov) !== 'claudeAgent' || !CLAUDE) { note('/terminal copie : seulement pour les sessions Claude.'); draw(); return true; }
    const sid = sql(`SELECT json_extract(payload_json,'$.nativeThreadRef.nativeId') sid FROM orchestration_v2_projection_provider_threads WHERE thread_id='${esc(t.id)}' AND driver='claudeAgent' ORDER BY last_run_ordinal DESC LIMIT 1`)?.[0]?.sid;
    if (!sid) { note(`${C.re}Conversation Claude introuvable pour ce fil (envoie d’abord un message).${C.r}`); draw(); return true; }
    const cwd = t.root && fs.existsSync(t.root) ? t.root : HOME; clearTimeout(c.timer);
    S.busy = 'Copie de la conversation vers Claude terminal'; draw();
    const r = await run(CLAUDE, ['--bg', ...seatArgs(t.prov), '--dangerously-skip-permissions', '--resume', sid, '--fork-session', '-n', `${cut(t.title, 40)} · terminal`, ...(t.model ? ['--model', t.model] : [])], undefined, 60000, { cwd }); S.busy = '';
    const id = (r.out.match(/\b([0-9a-f]{8})\b/) || [])[1];
    if (!r.ok || !id) { note(`${C.re}Échec : ${cut((r.err || r.out).replace(/\s+/g, ' '), 140)}${C.r}`); draw(); return true; }
    S.chat = null; S.mode = 'list'; attachClaude(id, cwd); return true; }
  return false;
}

async function respondApproval(t, decision) {
  const row = (sql(`SELECT * FROM orchestration_v2_projection_runtime_requests WHERE thread_id='${esc(t.id)}' AND resolved_at IS NULL LIMIT 1`) || [])[0];
  if (!row) { note('Aucune demande en attente.'); draw(); return; }
  let payload = {};
  try { payload = typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : (row.payload_json || {}); } catch {}
  const requestId = row.request_id || row.id || payload.requestId || payload.id;
  if (!requestId) { note('Demande en attente sans identifiant exposé par ce serveur T3.'); draw(); return; }
  try { await dispatch({ type: 'thread.approval.respond', threadId: t.id, requestId, decision, createdAt: new Date().toISOString() }); note(`${C.gr}${decision}.${C.r}`); }
  catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
  draw();
}
function applyEffort(threadId, instanceId, model) {
  const effort = SET.defaultEffort({ home: HOME, t3home: T3HOME, cfgdir: CFGDIR });
  if (!effort || !threadId || !instanceId || !model) return Promise.resolve();
  return dispatch({ type: 'thread.model-selection.set', threadId, modelSelection: { instanceId, model, options: [{ id: 'reasoningEffort', value: effort }] } }).catch(() => {});
}

// ───────────────────────── vue Hermès (profils, conversations, gateway, cron, kanban, logs) ─────────────────────────
const HH = process.env.HERMES_HOME || path.join(HOME, '.hermes');
// Plusieurs installations Hermès sur une machine (~/.hermes et ~/.hermes-<nom>) :
// chaque HERMES_HOME est lu ; ses profils sont nommés « label/profil » (label = suffixe du dossier).
function hermesHomes() {
  const list = (ENVF.T3TUI_HERMES_HOMES || process.env.T3TUI_HERMES_HOMES || '').split(/[\s,:]+/).filter(Boolean).map(p => p.replace(/^~/, HOME));
  const cand = list.length ? list : [HH, ...(() => { try { return fs.readdirSync(HOME).filter(d => /^\.hermes-[a-z0-9]+$/.test(d) && !/install|backup|old|bak/.test(d)).sort().map(d => path.join(HOME, d)); } catch { return []; } })()];
  return [...new Set(cand)].filter(h => fs.existsSync(path.join(h, 'state.db')) || fs.existsSync(path.join(h, 'profiles')) || fs.existsSync(path.join(h, 'config.yaml')))
    .map(h => ({ home: h, label: h === HH ? '' : path.basename(h).replace(/^\.hermes-?/, '') || path.basename(h) }));
}
const qname = (label, n) => label ? `${label}/${n}` : n;
function hsplit(name) { const i = String(name || '').indexOf('/'); if (i < 0) return { home: HH, label: '', pname: name || 'default' };
  const label = name.slice(0, i); const h = hermesHomes().find(x => x.label === label); return { home: h ? h.home : path.join(HOME, `.hermes-${label}`), label, pname: name.slice(i + 1) }; }
const hbin = args => args[0]?.startsWith?.('HERMES_HOME=') ? ['/usr/bin/env', [args[0], HERMES, ...args.slice(1)]] : [HERMES, args];
const HERMES = which('hermes');
// Passerelle en lecture seule (fichier, variable, ou motif d’hôte dans la config locale).
const HERMES_RO = ENVF.T3TUI_HERMES_READONLY === '1' || CONF.hermes?.readOnly === true || fs.existsSync(path.join(CFGDIR, 'hermes-readonly')) || (!!LC().hermesReadOnlyHostPattern && safeTest(LC().hermesReadOnlyHostPattern, HOSTNAME));
function safeTest(re, s) { try { return new RegExp(re, 'i').test(s || ''); } catch { return false; } }
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const pidAlive = pid => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const epochIso = v => v == null ? '' : (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v))) ? new Date(Number(v) * 1000).toISOString() : String(v);
function yamlBlock(y, key) { const m = y.match(new RegExp(`^${key}:[^\\n]*\\n((?:(?:[ \\t]+[^\\n]*)?\\n)*)`, 'm')); return m ? m[1] : ''; }
function hermesProfileInfo(dir) {
  let y = ''; try { y = fs.readFileSync(path.join(dir, 'config.yaml'), 'utf8'); } catch {}
  const mb = yamlBlock(y, 'model');
  const model = mb.match(/^\s+(?:default|model):\s*["']?([^"'\s#]+)/m)?.[1] || y.match(/^model:\s*["']?([^"'\s#\n]+)/m)?.[1] || '';
  const provider = mb.match(/^\s+provider:\s*["']?([^"'\s#]+)/m)?.[1] || '';
  const mcp = [...yamlBlock(y, 'mcp_servers').matchAll(/^  ([A-Za-z0-9_.-]+):/gm)].map(m => m[1]);
  let skills = 0; try { skills = fs.readdirSync(path.join(dir, 'skills')).filter(f => !f.startsWith('.')).length; } catch {}
  let desc = ''; try { desc = (fs.readFileSync(path.join(dir, 'profile.yaml'), 'utf8').match(/^description:\s*["']?(.+?)["']?\s*$/m) || [])[1] || ''; } catch {}
  return { model, provider, mcp, skills, desc };
}
function cronJobs(dir) { const j = readJson(path.join(dir, 'cron/jobs.json')); const jobs = Array.isArray(j) ? j : (j?.jobs || []);
  return jobs.map(x => ({ id: x.id, name: x.name || x.id, sched: x.schedule_display || x.schedule?.display || '', enabled: x.enabled !== false && !x.paused_at, state: x.state || '', last: x.last_status || '', lastAt: x.last_run_at, next: x.next_run_at, err: x.last_error || '', fails: x.failure_streak || 0 })); }
let HCACHE = null;
function loadHermes(force) {
  if (!force && HCACHE && Date.now() - HCACHE.t < 5000) return HCACHE;
  const gw = readJson(path.join(HH, 'gateway_state.json')) || {};
  const served = new Set(gw.served_profiles || []);
  const profiles = []; const kanTotals = {}; const homes = [];
  for (const { home, label } of hermesHomes()) {
    const g = home === HH ? gw : (readJson(path.join(home, 'gateway_state.json')) || {});
    const sv = new Set(g.served_profiles || []); const pk = g.parked_profiles || {};
    homes.push({ label: label || 'hermes', alive: g.pid ? pidAlive(g.pid) : false, served: sv.size, version: g.code_version || '' });
    const names = fs.existsSync(path.join(home, 'config.yaml')) ? ['default'] : [];
    try { for (const d of fs.readdirSync(path.join(home, 'profiles')).sort()) if (fs.existsSync(path.join(home, 'profiles', d, 'config.yaml'))) names.push(d); } catch {}
    const kan = fs.existsSync(path.join(home, 'kanban.db')) ? (sql(`SELECT COALESCE(assignee,'') a, status s, count(*) n FROM tasks GROUP BY 1,2`, path.join(home, 'kanban.db')) || []) : [];
    for (const k of kan) kanTotals[k.s] = (kanTotals[k.s] || 0) + k.n;
    for (const n of names) { const dir = n === 'default' ? home : path.join(home, 'profiles', n);
      const open = kan.filter(k => (k.a || 'default') === n && !/done|archived|cancel/.test(k.s)).reduce((a, k) => a + k.n, 0);
      const gs = n === 'default' ? {} : (readJson(path.join(dir, 'gateway_state.json')) || {}); const own = !!(gs.pid && pidAlive(gs.pid));
      let dbAge = null; try { dbAge = Date.now() - fs.statSync(path.join(dir, 'state.db')).mtimeMs; } catch {}
      profiles.push({ name: qname(label, n), pname: n, home, hlabel: label, dir, ...hermesProfileInfo(dir), cron: cronJobs(dir), served: sv.has(n), parked: !!pk[n], kanOpen: open, own, ownDiscord: own && /connected|running/i.test(gs.platforms?.discord?.state || ''), dbAge }); }
  }
  const alive = gw.pid ? pidAlive(gw.pid) : false;
  HCACHE = { t: Date.now(), profiles, kan: kanTotals, homes,
    gw: { state: alive ? (gw.gateway_state || 'running') : (gw.pid ? 'arrêtée' : 'absente'), alive, pid: gw.pid, version: gw.code_version || '', upd: gw.updated_at, agents: Number(gw.active_agents || 0), platforms: Object.keys(gw.platforms || {}), served: served.size, restart: gw.restart_requested === true } };
  return HCACHE;
}
function hermesSessions(p) {
  const db = path.join(p.dir, 'state.db'); if (!fs.existsSync(db)) return [];
  const where = (p.pname || p.name) === 'default' ? `(profile_name IS NULL OR profile_name IN ('default',''))` : '1=1';
  return (sql(`SELECT id, COALESCE(NULLIF(title,''),'(sans titre)') title, source, message_count n, COALESCE(last_activity_at, started_at) la, model,
      COALESCE(input_tokens,0)+COALESCE(output_tokens,0) tok, ended_at FROM sessions WHERE ${where} AND COALESCE(archived,0)=0 AND COALESCE(hidden,0)=0
      AND COALESCE(source,'') NOT IN ('oneshot','cron') AND parent_session_id IS NULL ORDER BY la DESC LIMIT 60`, db) || []).map(r => ({ ...r, la: epochIso(r.la), title: clean(r.title) }));
}
const hprof = () => { const h = S.h; const ps = hItems(); return ps[h.sel]; };
const GRP_FILE = path.join(CFGDIR, 'hermes-groups.json'); let GRP = { m: -1, map: new Map() };
function hermesGroupMap() { // ~/.config/t3tui/hermes-groups.json : { "1 Direction & orchestration": ["director", …], … }
  try { const st = fs.statSync(GRP_FILE); if (st.mtimeMs !== GRP.m) { const j = JSON.parse(fs.readFileSync(GRP_FILE, 'utf8')); const map = new Map(); for (const [g, ns] of Object.entries(j)) if (Array.isArray(ns)) for (const n of ns) map.set(n, g); GRP = { m: st.mtimeMs, map }; } } catch { GRP = { m: -1, map: new Map() }; }
  return GRP.map;
}
const groupNum = g => { const m = String(g).match(/^(\d+)\s/); return m ? Number(m[1]) : /^Autres$/.test(g) ? 70 : 50; };
const groupLabel = g => String(g).replace(/^\d+\s+/, '');
function hItems() { const f = (S.h.filter || '').toLowerCase(); const gm = hermesGroupMap(); const all = loadHermes().profiles; const gwc = gatewayConvs();
  const pre = n => { const b = n.replace(/^[a-z0-9]+\//, ''); return b.includes('-') ? b.split('-')[0].toUpperCase() : ''; };
  const cnt = new Map(); for (const p of all) if (!gm.has(p.name)) { const k = pre(p.name); if (k) cnt.set(k, (cnt.get(k) || 0) + 1); }
  let hidden = 0;
  const res = all.map(p => { const live = gwc.filter(r => r.profile === p.name); const q = { ...p, live, discord: discordLinked(p) || p.ownDiscord || live.some(r => r.source === 'discord') };
    q.group = gm.get(p.name) || hGroup(q, cnt); q.inactive = !q.live.length && !q.own && !q.served && !q.cron.length && !q.kanOpen && !q.discord && (q.dbAge == null || q.dbAge > 30 * 86400e3 || groupNum(q.group) === 9); return q; })
  .filter(p => { if (!S.h.showAll && p.inactive) { hidden++; return false; } return !f || `${p.name} ${p.model} ${p.desc} ${p.group}`.toLowerCase().includes(f); })
  .sort((a, b) => groupNum(a.group) - groupNum(b.group) || groupLabel(a.group).localeCompare(groupLabel(b.group)) || (b.live.length > 0) - (a.live.length > 0) || (b.own - a.own) || a.name.localeCompare(b.name));
  S.h.hidden = hidden; return res; }
function openHermes() {
  if (!hermesHomes().length) { note(`${C.re}Hermès n’est pas installé ici (${HH.replace(HOME, '~')}).${C.r}`); draw(); return; }
  S.h = S.h || { sel: 0, top: 0, sub: null, filter: '' }; S.h.sub = null; loadHermes(true); S.mode = 'hermes'; draw();
}
const hArgs = (p, ...a) => { const q = hsplit(p); const base = q.pname && q.pname !== 'default' ? ['-p', q.pname, ...a] : a; return q.label ? [`HERMES_HOME=${q.home}`, ...base] : base; };
function hermesResume(profile, sid) { S.last = { kind: 'hermes', profile, sid };
  { const [hb, ha] = hbin(hArgs(profile, ...(sid ? ['--resume', sid] : []))); runTerminal(hb, ha, HOME, `Hermès ${profile}${sid ? '' : ' (nouvelle conversation)'}`, () => { HCACHE = null; }); } }
function hermesPager(title, args) {
  S.h.sub = 'pager'; S.h.pager = { title, lines: ['chargement…'], scroll: 0 }; draw();
  run(...hbin(args), undefined, 30000).then(r => { if (S.h.sub !== 'pager') return;
    const txt = (r.out + (r.err && !r.ok ? '\n' + r.err : '')).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    S.h.pager.lines = txt.split('\n').map(l => clean(l).replace(/(token|key|secret|password)(["'=:\s]+)\S+/gi, '$1$2••••')); S.h.pager.scroll = 0; draw(); });
}
function hermesMutate(label, args, strict) {
  const hh = args[0]?.startsWith?.('HERMES_HOME=') ? args[0].slice(12) : ''; const plain = args.filter((a, k) => !a.startsWith('HERMES_HOME=') && !(a === '-p' || args[k - 1] === '-p')); const action = plain.slice(0, 2).join('-'); const prof = args.includes('-p') ? args[args.indexOf('-p') + 1] : 'default'; const target = plain[2] ? `${prof}:${plain[2]}` : (plain[0] === 'gateway' ? 'gateway' : prof);
  const jc = jobCommand(action, target, args);
  if (jc?.[0] === '@mbgw') { S.mode = 'jobs'; S.j = S.j || { sel: 0, top: 0, filter: '', typing: false, data: null, out: [], t: 0 }; jobsLoad(true); const lb = hh ? path.basename(hh).replace(/^\.hermes-?/, '') : ''; return jobsGateway((LC().jobs?.gatewayNames || []).includes(lb) ? lb : undefined); }
  if (!jc) { note(`${C.ye}Plugin jobs non configuré (docs/JOBS.md). Le reste (voir, discuter, nouvelles sessions) marche.${C.r}`); draw(); return; }
  ask(`${label} ?`, strict ? 'tape y pour confirmer · autre touche = non' : 'Entrée/y = oui · autre touche = non', () => act(label, async () => {
    const r = await run(jc[0], jc[1], undefined, 90000);
    try { fs.appendFileSync(path.join(CFGDIR, 'actions.log'), `${new Date().toISOString()} hermes ${args.join(' ')} -> ${r.ok ? 'ok' : 'fail'}\n`); } catch {}
    note(r.ok ? `${C.gr}${label} : fait.${C.r}` : `${C.re}${cut((r.err || r.out).replace(/\s+/g, ' '), 150)}${C.r}`); HCACHE = null; S.mode = 'hermes'; }), strict);
}
function hermesT3(p) { // conversation T3 (visible web + iPhone) avec ce profil Hermès
  if (p.hlabel) { note(`${C.ye}Profil de ${p.home.replace(HOME, '~')} : discussion en terminal Hermès (le fournisseur T3 ne sert que ~/.hermes).${C.r}`); return hermesResume(p.name, null); }
  const id = hermesProviderId(p.pname || p.name);
  const prov = (PROVIDERS || []).find(x => x.id === id);
  if (prov) return openForm({ key: id === 'hermes' ? 'hermes' : id === 'hermes-unlock' ? 'unlock' : `prov:${id}`, label: `Hermès ${p.name}` });
  ask(`Ajouter le profil « ${p.name} » comme fournisseur T3 (${id}) ?`, 'Entrée/y = oui (sauvegarde de settings.json avant)', () => {
    const f = path.join(T3HOME, 'userdata/settings.json');
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); const base = j.providerInstances?.hermes;
      if (!base) throw new Error('fournisseur « hermes » absent de T3 : rien à copier');
      const bdir = path.join(CFGDIR, 'backups'); fs.mkdirSync(bdir, { recursive: true });
      fs.copyFileSync(f, path.join(bdir, `settings.json.${new Date().toISOString().replace(/[:.]/g, '-')}`));
      j.providerInstances[id] = { ...base, displayName: `Hermès ${p.name}`, config: { ...base.config, agentId: id, commandArgs: ['-p', p.name, ...(base.config.commandArgs || []).filter((a, i, arr) => !(a === '-p' || arr[i - 1] === '-p'))] } };
      const tmp = f + '.t3tui.tmp'; fs.writeFileSync(tmp, JSON.stringify(j, null, 2)); fs.renameSync(tmp, f);
      fs.appendFileSync(path.join(CFGDIR, 'actions.log'), `${new Date().toISOString()} added T3 provider ${id} (hermes -p ${p.name})\n`);
      note(`${C.gr}Ajouté. T3 le charge (quelques secondes), puis t pour créer la conversation.${C.r}`); setTimeout(() => loadProviders().then(draw), 4000);
    } catch (e) { note(`${C.re}${cut(e.message, 150)}${C.r}`); }
    S.mode = 'hermes'; draw(); });
}
function renderHermes() {
  const W = cols(), H = rows(), h = S.h, d = loadHermes(); const L = [];
  const g = d.gw; const gcol = g.alive ? C.gr : C.re;
  const kanS = Object.entries(d.kan).filter(([k]) => !/done|archived/.test(k)).map(([k, n]) => `${k} ${n}`).join(' · ');
  L.push(header(`  ${C.ma}${C.b}Hermès${C.r}${HERMES_RO ? `  ${C.ye}[${JT()?.local ? `gateway via ${LC().jobs?.gatewayBin || 'plugin jobs'} · J = jobs` : jobAdapter() ? 'jobs via l’adaptateur' : 'plugin jobs non configuré'}]${C.r}` : ''}`));
  L.push(` gateway ${gcol}● ${g.state}${C.r}${C.d}${g.version ? ' v' + g.version : ''}${g.alive ? ` · ${g.served} profils servis · ${g.agents} agent(s) actif(s)` : ''}${g.platforms.length ? ' · ' + g.platforms.join(', ') : ''}${g.upd ? ' · maj ' + ago(g.upd) : ''}${kanS ? ' · kanban ' + kanS : ''}${C.r}`);
  { const hs = loadHermes().homes || []; if (hs.length > 1) L.push(` ${C.d}installations : ${hs.map(h => `${h.label} ${h.alive ? '●' : '○'} ${h.served}`).join(' · ')}${C.r}`); }
  if (h.sub === 'pager') { const pg = h.pager; L.push(` ${C.b}${pg.title}${C.r}`); const bodyH = H - 5; const max = Math.max(0, pg.lines.length - bodyH); pg.scroll = Math.min(pg.scroll, max);
    const start = Math.max(0, pg.lines.length - bodyH - pg.scroll); for (const l of pg.lines.slice(start, start + bodyH)) L.push(' ' + cut(l, W - 2));
    while (L.length < H - 1) L.push(''); L.push(footerLine(['Tab retour', '↑↓ PgUp PgDn défiler', 'F5 recharger'], ['Tab', '↑↓'])); return L; }
  const p = hprof();
  if (h.sub === 'conv' || h.sub === 'cron') {
    const list = h.sub === 'conv' ? (h.convs || []) : (p?.cron || []);
    L.push(` ${C.b}${h.sub === 'conv' ? `Conversations · ${p?.name}` : `Tâches planifiées · ${p?.name}`}${C.r} ${C.d}(${list.length})${C.r}`);
    const bodyH = H - 5; if (h.csel >= list.length) h.csel = Math.max(0, list.length - 1); if (h.csel < h.ctop) h.ctop = h.csel; if (h.csel >= h.ctop + bodyH) h.ctop = h.csel - bodyH + 1;
    if (!list.length) L.push(` ${C.d}${h.sub === 'conv' ? 'aucune conversation — n en démarre une' : 'aucune tâche planifiée pour ce profil'}${C.r}`);
    for (let i = h.ctop; i < Math.min(list.length, h.ctop + bodyH); i++) { const x = list[i]; let row;
      if (h.sub === 'conv') { const meta = `${x.source || ''} · ${x.n || 0} msg${x.tok ? ' · ' + (x.tok > 999 ? Math.round(x.tok / 1000) + 'k' : x.tok) + ' tok' : ''} · ${ago(x.la)}`;
        const tw = W - 6 - Math.min(w(meta), 40); row = `${i === h.csel ? '▸' : ' '} ${pad(cut(x.title, tw), tw)} ${C.d}${cut(meta, 40)}${C.r}`; }
      else { const st = !x.enabled ? `${C.d}⏸ en pause` : x.last === 'ok' ? `${C.gr}✓ ok` : x.last ? `${C.re}✗ ${x.last}` : `${C.d}○`;
        row = `${i === h.csel ? '▸' : ' '} ${pad(cut(x.name, 34), 34)} ${pad(cut(x.sched, 14), 14)} ${st}${C.r}${C.d} · dernier ${ago(x.lastAt) || '—'} · prochain ${x.next ? new Date(x.next).toTimeString().slice(0, 5) : '—'}${x.fails ? ' · échecs ' + x.fails : ''}${C.r}`; }
      L.push(i === h.csel ? `${C.i}${strip(row)}${C.r}` : row); }
    while (L.length < H - 2) L.push('');
    L.push(S.msg && Date.now() - S.msgT < 6000 ? ` ${S.msg}` : (S.busy ? ` ${C.ye}${S.busy}…${C.r}` : ''));
    L.push(h.sub === 'conv' ? footerLine(['Entrée reprendre (Hermès natif)', 'n nouvelle', 't nouvelle dans T3', 'Tab retour'], ['Entrée', 'n', 'Tab'])
                            : footerLine(['p pause/reprise', 'r lancer maintenant', 'Entrée détails', 'Tab retour'], ['p', 'r', 'Tab']));
    return L; }
  const ps = hItems(); const showPrev = W >= 100; const LW = showPrev ? Math.min(60, Math.floor(W * 0.45)) : W; const bodyH = H - 5;
  L.push(h.filter || S.mode === 'hsearch' ? ` ${C.cy}/${C.r}${S.mode === 'hsearch' ? S.input.text + '█' : h.filter}` : `${C.d}${h.hidden ? ' ' + h.hidden + ' profils inactifs masqués · a = tout afficher ' : h.showAll ? ' tous les profils · a = masquer les inactifs ' : ''}${'─'.repeat(Math.max(0, W - (h.hidden ? 46 : h.showAll ? 46 : 0)))}${C.r}`);
  if (h.sel >= ps.length) h.sel = Math.max(0, ps.length - 1); if (h.sel < h.top) h.top = h.sel; if (h.sel >= h.top + bodyH) h.top = h.sel - bodyH + 1;
  const left = [];
  if (!ps.length) left.push(` ${C.d}aucun profil Hermès${C.r}`);
  for (let i = h.top; i < Math.min(ps.length, h.top + bodyH); i++) { const x = ps[i];
    const badges = `${x.served || x.own ? C.gr + '●' : C.d + '○'}${C.r}${x.cron.length ? ` ${C.cy}⏱${x.cron.length}${C.r}` : ''}${x.kanOpen ? ` ${C.ye}▣${x.kanOpen}${C.r}` : ''}${x.live.length ? ` ${C.ma}◈${x.live.length}${C.r}` : ''}${x.discord ? ` ${C.b}D${C.r}` : ''}`;
    const mw = Math.max(0, Math.min(LW >= 58 ? 22 : 16, LW - 30)); const nw = LW - 4 - mw - 8;
    const gw = LW >= 58 ? 11 : 0; const gt = gw ? `${C.d}${pad(cut(groupLabel(x.group), 10), 10)}${C.r} ` : ''; const row = `${i === h.sel ? '▸' : ' '} ${gt}${pad(cut(x.name, nw - gw), nw - gw)} ${C.d}${pad(cut(x.model.replace(/^.*\//, ''), mw), mw)}${C.r} ${badges}`;
    left.push(i === h.sel ? `${C.i}${strip(row)}${C.r}` : row); }
  while (left.length < bodyH) left.push('');
  let right = [];
  if (showPrev && p) { const PW = W - LW - 3;
    right.push(`${C.b}${cut(p.name, PW)}${C.r}${p.desc ? C.d + ' · ' + cut(p.desc, PW - w(p.name) - 3) + C.r : ''}`);
    right.push(`${C.d}${cut(`${p.model || 'modèle ?'}${p.provider ? ' (' + p.provider + ')' : ''} · ${p.discord ? 'relié à Discord · ' : ''}${p.own ? 'gateway propre (own gateway)' + (p.ownDiscord ? ' · Discord connecté' : '') : p.served ? 'servi par la gateway' : p.parked ? 'en veille dans la gateway' : 'pas dans la gateway'}`, PW)}${C.r}`);
    right.push(`${C.d}${cut(`${p.skills} skills · MCP : ${p.mcp.length ? p.mcp.join(', ') : 'aucun'}`, PW)}${C.r}`); right.push('');
    if (!h.convCache || h.convCache.name !== p.name || Date.now() - h.convCache.t > 10000) h.convCache = { name: p.name, t: Date.now(), list: hermesSessions(p) };
    if (p.live?.length) { right.push(`${C.ma}◈ En cours (messagerie)${C.r} ${C.d}(${p.live.length}) · Entrée → c pour les reprendre${C.r}`); for (const x of p.live.slice(0, 4)) right.push(` ${cut(x.title, PW - 18)} ${C.d}${x.source} · ${ago(x.upd)}${C.r}`); right.push(''); }
    right.push(`${C.cy}Conversations${C.r} ${C.d}(${h.convCache.list.length}) · groupe ${groupLabel(p.group)}${C.r}`);
    for (const x of h.convCache.list.slice(0, 6)) right.push(` ${cut(x.title, PW - 16)} ${C.d}${x.source || ''} · ${ago(x.la)}${C.r}`);
    if (p.cron.length) { right.push(''); right.push(`${C.cy}Cron${C.r} ${C.d}(${p.cron.length})${C.r}`);
      for (const x of p.cron.slice(0, 5)) right.push(` ${!x.enabled ? C.d + '⏸' : x.last && x.last !== 'ok' ? C.re + '✗' : C.gr + '✓'}${C.r} ${cut(`${x.name} · ${x.sched}`, PW - 4)}`); }
    if (p.kanOpen) { right.push(''); right.push(`${C.ye}▣ ${p.kanOpen} tâche(s) kanban ouvertes${C.r}`); } }
  for (let i = 0; i < bodyH; i++) L.push(showPrev ? pad(left[i], LW) + ` ${C.d}│${C.r} ` + (right[i] || '') : left[i]);
  L.push(S.msg && Date.now() - S.msgT < 6000 ? ` ${S.msg}` : (S.busy ? ` ${C.ye}${S.busy}…${C.r}` : ''));
  L.push(footerLine(['Entrée conversations', 'n nouvelle', 't dans T3', 'c cron', 'K kanban', 'L logs', 'E erreurs', 'i statut', 'g gateway', 'a inactifs', '/ chercher', 'Tab sessions', '? aide'], ['Entrée', 'n', 't T3', 'c', 'g', 'Tab']));
  return L;
}
function onHermesKey(k, raw) {
  const h = S.h; const key = k === 'char' ? raw : k;
  if (h.sub === 'pager') { const pg = h.pager;
    if (key === 'tab' || key === 'q') { h.sub = null; }
    else if (key === 'up' || key === 'k') pg.scroll += 1; else if (key === 'down' || key === 'j') pg.scroll = Math.max(0, pg.scroll - 1);
    else if (key === 'pgup') pg.scroll += rows() - 6; else if (key === 'pgdn') pg.scroll = Math.max(0, pg.scroll - (rows() - 6));
    draw(); return; }
  const p = hprof();
  if (h.sub === 'conv' || h.sub === 'cron') { const list = h.sub === 'conv' ? (h.convs || []) : (p?.cron || []); const x = list[h.csel];
    switch (key) {
      case 'tab': case 'q': h.sub = null; break;
      case 'up': case 'k': h.csel = Math.max(0, h.csel - 1); break;
      case 'down': case 'j': h.csel = Math.min(list.length - 1, h.csel + 1); break;
      case 'pgup': h.csel = Math.max(0, h.csel - (rows() - 6)); break; case 'pgdn': h.csel = Math.min(list.length - 1, h.csel + (rows() - 6)); break;
      case 'enter': if (h.sub === 'conv' && x) return hermesResume(p.name, x.id); if (h.sub === 'cron' && x) return hermesPager(`cron ${x.name}`, hArgs(p.name, 'cron', 'list')); break;
      case 'n': if (h.sub === 'conv') return hermesResume(p.name, null); break;
      case 't': if (h.sub === 'conv') return hermesT3(p); break;
      case 'p': if (h.sub === 'cron' && x) return hermesMutate(`${x.enabled ? 'Mettre en pause' : 'Reprendre'} « ${x.name} » (${p.name})`, hArgs(p.name, 'cron', x.enabled ? 'pause' : 'resume', x.id)); break;
      case 'r': if (h.sub === 'cron' && x) return hermesMutate(`Lancer « ${x.name} » au prochain tick (${p.name})`, hArgs(p.name, 'cron', 'run', x.id)); break;
    } draw(); return; }
  const n = hItems().length;
  switch (key) {
    case 'up': case 'k': h.sel = Math.max(0, h.sel - 1); break;
    case 'down': case 'j': h.sel = Math.min(n - 1, h.sel + 1); break;
    case 'pgup': h.sel = Math.max(0, h.sel - (rows() - 6)); break; case 'pgdn': h.sel = Math.min(n - 1, h.sel + (rows() - 6)); break;
    case 'home': case 'g0': h.sel = 0; break; case 'end': case 'G': h.sel = Math.max(0, n - 1); break;
    case 'enter': case 'l': if (p) { h.convs = hermesSessions(p); h.csel = 0; h.ctop = 0; h.sub = 'conv'; } break;
    case 'n': if (p) return hermesResume(p.name, null); break;
    case 't': if (p) return hermesT3(p); break;
    case 'c': if (p) { h.csel = 0; h.ctop = 0; h.sub = 'cron'; } break;
    case 'k': break;
    case 'K': return hermesPager('Kanban', ['kanban', 'list']);
    case 'L': return hermesPager(`Logs gateway${p && p.name !== 'default' ? ' · ' + p.name : ''}`, hArgs(p?.name, 'logs', 'gateway', '-n', '200'));
    case 'E': return hermesPager('Erreurs', hArgs(p?.name, 'logs', 'errors', '-n', '200'));
    case 'i': return hermesPager(`Statut${p && p.name !== 'default' ? ' · ' + p.name : ''}`, hArgs(p?.name, 'status'));
    case 'g': { const g = loadHermes().gw; S.pickerBack = 'hermes';
      S.picker = { title: `Gateway Hermès (${g.state}${g.alive ? ', ' + g.served + ' profils' : ''}) — sert Discord/Telegram pour tous les profils`, sel: 0, top: 0,
        items: [{ label: 'Statut détaillé', hint: 'hermes gateway status', a: 'status' }, { label: 'Liste des profils', hint: 'hermes gateway list', a: 'list' },
          { label: 'Redémarrer', hint: HERMES_RO ? `via ${jobsCmd('gateway')} (simulation, puis y)` : 'coupe les bots ~10 s', a: 'restart' }, { label: g.alive ? 'Arrêter' : 'Démarrer', hint: HERMES_RO ? `via ${jobsCmd('gateway')} (simulation, puis y)` : (g.alive ? 'les bots Discord ne répondront plus' : 'service launchd'), a: g.alive ? 'stop' : 'start' }],
        onPick: it => { S.mode = 'hermes'; S.pickerBack = null; if (it.a === 'status' || it.a === 'list') return hermesPager(`gateway ${it.a}`, ['gateway', it.a]);
          hermesMutate(`${it.label} la gateway Hermès de ${HOSTNAME}`, ['gateway', it.a], true); }, onCancel: () => { S.mode = 'hermes'; S.pickerBack = null; draw(); } };
      S.mode = 'picker'; break; }
    case 'a': h.showAll = !h.showAll; h.sel = 0; h.top = 0; break;
    case '/': S.input = { label: '/', text: h.filter }; S.mode = 'hsearch'; break;
    case 'f5': case 'R': case 'C-r': loadHermes(true); h.convCache = null; note('Rafraîchi.'); break;
    case 'esc': if (h.filter) h.filter = ''; break;
    case 'tab': case '1': S.mode = 'list'; refresh(); break;
    case '?': S.help = true; break;
    case 'q': if (S.qq && Date.now() - S.qq < 1500) return quit(); S.qq = Date.now(); note('Encore q pour quitter vers le shell.'); break;
  }
  if (key === 'K') return; // (kanban pager handled above)
  draw();
}

// ───────────────────────── Terminal T3 (sans provider) ─────────────────────────
// Un fil T3 vide + un terminal T3 (terminal.open/attach/write/resize). Le shell tourne dans le serveur T3 :
// il survit à t3tui, à la déconnexion SSH, et se voit aussi dans le tiroir Terminal de T3 web.
const TERMS_FILE = path.join(CFGDIR, 'terminals.json');
let TERMS = new Set(); try { TERMS = new Set(JSON.parse(fs.readFileSync(TERMS_FILE, 'utf8'))); } catch {}
const saveTerms = () => { try { fs.writeFileSync(TERMS_FILE, JSON.stringify([...TERMS])); } catch {} };
async function createT3Term(f) {
  const prov = defaultProvider('claude') || (PROVIDERS || []).find(p => p.enabled && p.models?.length);
  if (!prov) return note(`${C.re}Aucun fournisseur T3 pour porter le fil.${C.r}`);
  const threadId = 'mcp:' + crypto.randomUUID(); const title = `⌨ ${f.title.text.trim() || f.project.title + ' · ' + new Date().toTimeString().slice(0, 5)}`;
  S.busy = 'Création du terminal T3'; draw();
  try { await dispatch({ type: 'thread.create', threadId, projectId: f.project.id, title, modelSelection: { instanceId: prov.id, model: modelFor('claude', prov) || prov.models[0].slug },
      runtimeMode: SET.defaultRuntimeMode({ home: HOME, t3home: T3HOME, cfgdir: CFGDIR }), interactionMode: 'default', branch: null, worktreePath: null, createdBy: 'user', creationSource: 'web' });
    TERMS.add(threadId); saveTerms(); CONF.lastProject = f.project.id; saveConf();
  } catch (e) { S.busy = ''; note(`${C.re}${cut(e.message, 150)}${C.r}`); draw(); return; }
  S.busy = ''; S.mode = 'list'; refresh(); attachT3Term({ id: threadId, title, root: f.project.root, initCmd: f.initCmd });
}
async function wsOpen() {
  const tok = token(); if (!tok) throw new Error('jeton T3 absent — t3tui --setup');
  const r = await fetch(`http://127.0.0.1:${PORT}/api/auth/websocket-ticket/rpc`, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`T3 a refusé le jeton (${r.status})`); const { ticket } = await r.json();
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('connexion T3 impossible')); }); return ws;
}
async function attachT3Term(t) {
  S.last = { kind: 'chat', t }; let ws;
  try { ws = await wsOpen(); } catch (e) { note(`${C.re}${e.message}${C.r}`); draw(); return; }
  suspendTui(); process.stdin.setRawMode(true); process.stdin.resume();
  out(`\x1b[2J\x1b[H${C.d}── ${clean(t.title)} · ${t.nativeLabel ? `${t.nativeLabel} natif (terminal T3)` : 'terminal T3'} · Tab = menu · Tab Tab = tabulation${t.onChord ? ' · Ctrl-] = compte' : ''} ──${C.r}\r\n`);
  const cwd = t.root && fs.existsSync(t.root) ? t.root : HOME; const base = { threadId: t.id, terminalId: t.terminalId || 'default' };
  let n = 100, done = false, pending = 0, pasting = false, timer = null; const dec = new StringDecoder('utf8');
  const send = (tag, payload) => { try { ws.send(JSON.stringify({ _tag: 'Request', id: String(++n), tag, payload, headers: [] })); } catch {} };
  const write = data => { if (data) send('terminal.write', { ...base, data }); };
  const finish = (msg) => { if (done) return; done = true; clearTimeout(timer); process.stdin.removeListener('data', onIn); process.stdout.removeListener('resize', onResize);
    try { ws.close(); } catch {} out('\x1b[0m\r\n'); resumeTui(); if (msg) note(msg); draw(); };
  const onResize = () => send('terminal.resize', { ...base, cols: process.stdout.columns, rows: process.stdout.rows });
  const toMenu = () => finish(`${C.gr}Retour au menu — le terminal T3 continue (Tab dans la liste pour y revenir).${C.r}`);
  const onIn = buf => { const sIn = dec.write(buf); let o = ''; let i = 0;
    while (i < sIn.length) { const rest = sIn.slice(i);
      if (pasting) { const e = rest.indexOf('\x1b[201~'); if (e < 0) { o += rest; break; } o += rest.slice(0, e + 6); i += e + 6; pasting = false; continue; }
      if (rest.startsWith('\x1b[200~')) { pasting = true; o += '\x1b[200~'; i += 6; continue; }
      if (rest[0] === '\x1d' && t.onChord) { write(o); finish(); t.onChord(); return; }
      const tl = rest[0] === '\t' ? 1 : rest.startsWith('\x1b[9u') ? 4 : rest.startsWith('\x1b[9;1u') ? 6 : 0;
      if (tl) { i += tl; if (pending) { clearTimeout(timer); pending = 0; o += '\t'; } else { pending = Date.now(); timer = setTimeout(() => { if (pending) toMenu(); }, 200); } continue; }
      if (pending) { clearTimeout(timer); pending = 0; write(o); return toMenu(); }
      const ch = String.fromCodePoint(rest.codePointAt(0)); o += ch; i += ch.length; }
    write(o); };
  ws.onmessage = e => { let j; try { j = JSON.parse(String(e.data)); } catch { return; }
    if (j._tag === 'Ping') { try { ws.send('{"_tag":"Pong"}'); } catch {} return; }
    if (j._tag === 'Chunk') { try { ws.send(JSON.stringify({ _tag: 'Ack', requestId: j.requestId })); } catch {}
      for (const v of j.values || []) {
        if (v.type === 'snapshot') { if (v.snapshot?.history) out(v.snapshot.history); const fresh = !String(v.snapshot?.history || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
          if (t.initCmd && !t.initDone && (!t.initIfEmpty || fresh)) { t.initDone = true; setTimeout(() => write(t.initCmd + '\r'), 400); if (t.afterMsg) setTimeout(() => write(t.afterMsg + '\r'), t.afterDelay || 6000); }
          if (t.autoType && !t.autoDone) { t.autoDone = true; setTimeout(() => write(t.autoType + '\r'), t.initDone && t.initCmd ? 9000 : 700); } }
        else if (v.type === 'output' && v.data) out(v.data);
        else if (v.type === 'exited' || v.status === 'exited') return finish(`${C.d}Terminal T3 terminé (exit). Entrée dessus le relance.${C.r}`);
      } return; }
    if (j._tag === 'Exit' && j.requestId === '1') { if (j.exit?._tag !== 'Success') finish(`${C.re}Terminal T3 : ${cut(JSON.stringify(j.exit?.cause || j.exit), 150)}${C.r}`); else finish(`${C.d}Terminal T3 fermé.${C.r}`); } };
  ws.onclose = () => { if (!done) finish(`${C.ye}Connexion à T3 perdue — le terminal continue dans T3.${C.r}`); };
  ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag: 'terminal.attach', payload: { ...base, cwd, cols: process.stdout.columns, rows: process.stdout.rows, restartIfNotRunning: true, resume: true, maxHistoryBytes: 200000 }, headers: [] }));
  process.stdin.on('data', onIn); process.stdout.on('resize', onResize);
}
async function closeT3Term(id, terminalId = 'default') { try { const ws = await wsOpen(); ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag: 'terminal.close', payload: { threadId: id, terminalId, deleteHistory: true }, headers: [] })); setTimeout(() => { try { ws.close(); } catch {} }, 800); } catch {} }

// ───────────────────────── terminaux natifs des fournisseurs (Entrée = le vrai CLI) ─────────────────────────
// Entrée sur une session ouvre le vrai terminal du fournisseur (Claude Code, Codex, Hermès) dans un terminal tenu par T3 :
// même compte (--settings du siège), même conversation native (--resume), Tab revient au menu, la session continue en fond.
// La vue chat T3 reste sur `v`. Toutes les commandes natives (/login, /usage, /resume…) marchent en direct.
const NT_FILE = path.join(CFGDIR, 'native-terms.json');
let NT = {}; try { NT = JSON.parse(fs.readFileSync(NT_FILE, 'utf8')); } catch {}
const saveNT = () => { try { fs.writeFileSync(NT_FILE, JSON.stringify(NT)); } catch {} };
const shq = a => /^[\w@%+=:,./~-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`;
const nativeMode = () => CONF.nativeDefault !== false && process.env.T3TUI_NATIVE !== '0';
function hermesProfileOf(provId) { const a = readSettings().providerInstances?.[provId]?.config?.commandArgs || []; const i = a.findIndex(x => x === '-p' || x === '--profile'); return i >= 0 ? a[i + 1] : ''; }
// -> { bin, args, label, afterMsg? } ou null (pas de CLI natif pour ce fournisseur)
function nativeSpec(provId, o = {}) {
  const p = (PROVIDERS || []).find(x => x.id === provId); const drv = p?.driver || '';
  if (drv === 'claudeAgent') { if (!CLAUDE) return null;
    const args = [...seatArgs(provId), '--dangerously-skip-permissions']; if (o.sid) args.push('--resume', o.sid); if (o.model) args.push('--model', o.model); if (o.msg) args.push(o.msg);
    return { bin: CLAUDE, args, label: 'Claude Code' }; }
  if (drv === 'codex') { const b = which('codex'); if (!b) return null;
    const args = o.sid ? ['resume', o.sid] : [...(o.model ? ['-m', o.model] : []), ...(o.msg ? [o.msg] : [])];
    return { bin: b, args, label: 'Codex' }; }
  if (drv === 'acpRegistry' && /hermes/i.test(provId) && HERMES) { const prof = hermesProfileOf(provId);
    return { bin: HERMES, args: [...(prof ? ['-p', prof] : []), ...(o.sid ? ['--resume', o.sid] : [])], label: prof ? `Hermès ${prof}` : 'Hermès', afterMsg: o.sid ? '' : (o.msg || '') }; }
  // Grok Build (legacy), OpenCode, Kiro, Pi… or whatever local.json "nativeCli" describes (lib/native-cli.mjs)
  return drv ? buildNative(drv, provId, LC().nativeCli, which, o) : null;
}
const nativeCmd = sp => `exec ${[sp.bin, ...sp.args].map(shq).join(' ')}`;
function nativeSidOf(t) {
  return nativeOf(t) || sql(`SELECT json_extract(payload_json,'$.nativeThreadRef.nativeId') sid FROM orchestration_v2_projection_provider_threads WHERE thread_id='${esc(t.id)}' ORDER BY last_run_ordinal DESC LIMIT 1`)?.[0]?.sid || '';
}
// retrouve l'id de conversation Claude d'un terminal natif qui vient de démarrer (fichier ~/.claude/sessions/<pid>.json)
function captureSid(id, since, cwd, tries = 25) {
  const dir = path.join(HOME, '.claude/sessions');
  const tick = () => { try { for (const f of fs.readdirSync(dir)) { if (!/^\d+\.json$/.test(f)) continue; const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (j.kind !== 'interactive' || !j.sessionId || Number(j.startedAt || 0) < since - 2000 || (cwd && j.cwd && path.resolve(j.cwd) !== path.resolve(cwd))) continue;
      if (NT[id] && !NT[id].sid) { NT[id].sid = j.sessionId; saveNT(); } return; } } catch {} if (--tries > 0) setTimeout(tick, 2000); };
  setTimeout(tick, 3000);
}
const nativeCapable = t => !!t && !t.live && !t.rt && !t.hgw && !t.summary && !TERMS.has(t.id);
async function openNative(t, o = {}) {
  if (!nativeCapable(t)) return openChat(t, o.force);
  const nt = NT[t.id]; const prov = nt?.prov || t.prov;
  const sid = nt?.sid || nativeSidOf(t); const model = t.model || nt?.model;
  const spec = nativeSpec(prov, { sid, model });
  if (!spec) { note(`${C.ye}Pas de terminal natif pour ${provName(prov)} — vue chat T3.${C.r}`); return openChat(t, o.force); }
  if (!nt && !o.force) {
    const ln = sid && LIVE_NATIVE.get(sid);
    if (ln) return ask('Cette conversation est déjà ouverte dans un Terminal — en ouvrir une 2e la fork.', `pid ${ln.pid} : mieux vaut y retourner (fenêtre Terminal). Entrée/y = ouvrir quand même ici · autre touche = rester dans le menu`, () => openNative(t, { ...o, force: true }));
    if (working(t) && !o.takeover) { note(`${C.ye}Tour T3 en cours — flux direct. Ctrl-T = terminal natif (arrête le tour).${C.r}`); return openChat(t, true); }
    if (working(t)) return ask('L’agent T3 travaille encore sur cette conversation.', 'Entrée/y = l’arrêter puis ouvrir le terminal natif · autre touche = rester', async () => { try { await dispatch({ type: 'thread.stop', threadId: t.id, reason: 'native terminal' }); } catch {} openNative(t, { ...o, force: true }); });
    // un seul processus doit tenir la conversation native : on libère la session que T3 garde en mémoire
    try { await dispatch({ type: 'thread.session.stop', threadId: t.id, createdAt: new Date().toISOString() }); } catch {}
  }
  const cwd = t.root && fs.existsSync(t.root) ? t.root : (nt?.cwd || HOME);
  const since = Date.now(); if (!nt) NT[t.id] = { kind: spec.label, prov, sid, cwd, model, title: t.title }; else NT[t.id].prov = prov; saveNT();
  if (!sid && spec.label === 'Claude Code') captureSid(t.id, since, cwd);
  S.last = { kind: 'chat', t, native: true };
  return attachT3Term({ ...t, root: cwd, terminalId: 'native', initCmd: nativeCmd(spec), initIfEmpty: true, nativeLabel: spec.label, afterMsg: spec.afterMsg, autoType: o.autoType,
    onChord: () => openAccountPicker({ ...t, prov }, { native: true }) });
}
async function createNativeSession(f, msg) {
  const spec = nativeSpec(f.prov.id, { model: f.model, msg: (f.kind === 'claude' || f.kind === 'codex' || /^prov:/.test(f.kind)) ? msg : '' });
  if (!spec) return note(`${C.ye}Pas de terminal natif pour ${f.kindLabel}. Ctrl-T = chat T3.${C.r}`);
  if (spec.afterMsg !== undefined && msg) spec.afterMsg = msg;
  const threadId = 'mcp:' + crypto.randomUUID(); const title = f.title.text.trim() || (msg ? msg.split('\n')[0].slice(0, 50) : `${f.project.title} · ${new Date().toTimeString().slice(0, 5)}`);
  S.busy = `Ouverture du terminal natif ${spec.label}`; draw();
  try { await dispatch({ type: 'thread.create', threadId, projectId: f.project.id, title, modelSelection: { instanceId: f.prov.id, model: f.model || f.prov.models?.[0]?.slug },
      runtimeMode: SET.defaultRuntimeMode({ home: HOME, t3home: T3HOME, cfgdir: CFGDIR }), interactionMode: 'default', branch: null, worktreePath: null, createdBy: 'user', creationSource: 'web' });
  } catch (e) { S.busy = ''; note(`${C.re}${cut(e.message, 150)}${C.r}`); draw(); return; }
  const cwd = f.project.root && fs.existsSync(f.project.root) ? f.project.root : HOME; const since = Date.now();
  NT[threadId] = { kind: spec.label, prov: f.prov.id, sid: '', cwd, model: f.model, title }; saveNT(); CONF.lastProject = f.project.id; saveConf();
  if (spec.label === 'Claude Code') captureSid(threadId, since, cwd);
  S.busy = ''; S.mode = 'list'; refresh();
  attachT3Term({ id: threadId, title, root: cwd, prov: f.prov.id, model: f.model, terminalId: 'native', initCmd: nativeCmd(spec), initIfEmpty: true, nativeLabel: spec.label, afterMsg: spec.afterMsg, afterDelay: 7000,
    onChord: () => openAccountPicker({ id: threadId, title, root: cwd, prov: f.prov.id, model: f.model }, { native: true }) });
}

// ───────────────────────── /compte : changer de compte dans une conversation ─────────────────────────
// Liste les comptes / instances du MÊME fournisseur avec leur santé, bascule le fil (thread.model-selection.set, même modèle),
// l'épingle pour que la rotation ne le déplace pas aussitôt, et peut renvoyer le dernier message resté sans réponse.
const DENY_WHY = { role: 'réservé à un rôle', capped: 'plafond hebdo atteint', suspended: 'suspendu', reserved: 'réservé' };
async function accountRows(t) {
  const driver = provDriver(t.prov); const rot = ROT.loadRotation(); const down = new Set((await ROT.proxyProbe().catch(() => [])).filter(x => !x.up).flatMap(x => x.providers));
  const curG = (PROVIDERS || []).find(x => x.id === t.prov)?.group || '';
  const rows = provRows().filter(r => r.driver === driver && (driver === 'claudeAgent' || r.id === t.prov || driver !== 'acpRegistry'));
  return rows.map(r => { const g = (PROVIDERS || []).find(x => x.id === r.id)?.group || '';
    let off = '';
    if (!r.enabled) off = r.deny ? (DENY_WHY[r.deny] || r.deny) : 'désactivé / suspendu';
    else if (r.deny) off = `exclu : ${DENY_WHY[r.deny] || r.deny}`;
    else if (down.has(r.id)) off = 'proxy de comptes arrêté';
    else if (!r.ready) off = 'pas prêt';
    const same = !curG || !g || g === curG;
    return { ...r, off, same, cur: r.id === t.prov }; })
    .sort((a, b) => (a.cur ? -1 : b.cur ? 1 : 0) || (!!a.off - !!b.off) || (a.ci < 0 ? 99 : a.ci) - (b.ci < 0 ? 99 : b.ci));
}
async function switchAccount(t, row, o = {}) {
  const p2 = (PROVIDERS || []).find(x => x.id === row.id); const ms = p2?.models || [];
  const model = ms.find(m => m.slug === t.model)?.slug || modelFor(provDriver(row.id) === 'claudeAgent' ? 'claude' : 'x', p2) || ms[0]?.slug || t.model;
  await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: row.id, model } });
  ROT.forgetMoved(t.id); if (o.pin !== false) ROT.pinThread(t.id, row.id); else ROT.unpinThread(t.id);
  ROT.logEvent({ thread: t.id, kind: 'manual', from: t.prov, to: row.id, reason: `/compte${o.pin !== false ? ' (épinglé 24 h)' : ''}`, resent: !!o.resendText });
  if (NT[t.id]) { NT[t.id].prov = row.id; NT[t.id].model = model; saveNT(); }
  if (o.resendText) await t3(['thread', 'send', t.id, '-'], o.resendText, 30000);
  return model;
}
function lastUnanswered(c) { const m = c?.msgs || []; const last = m[m.length - 1]; return last && last.role === 'user' ? String(last.text || '') : ''; }
async function openAccountPicker(t, o = {}) {
  const c = o.chat || null; const driver = provDriver(t.prov);
  if (!driver) { note('/compte : fournisseur inconnu pour cette session.'); draw(); return; }
  if (o.native) { S.pickerBack = 'list'; }
  S.busy = 'Lecture de l’état des comptes'; draw();
  let rows; try { rows = await accountRows(t); } finally { S.busy = ''; }
  const unanswered = lastUnanswered(c); const opt = { pin: true, resend: !!unanswered };
  const label = r => `${r.cur ? '◀ ' : '  '}${r.name}${r.off ? ' ✗' : ''}`;
  const hint = r => r.off ? `${r.off}` : `${r.state}${r.usage ? ' · ' + r.usage : ''}${r.same ? '' : ' · ⚠ historique non repris (autre dossier de conversations)'}`;
  const mk = () => rows.map(r => ({ label: label(r), hint: hint(r), dim: !!r.off, row: r }));
  const finishSwitch = async (row, native) => {
    try { const model = await switchAccount(t, row, { pin: opt.pin, resendText: opt.resend && !native ? unanswered : '' });
      if (c) c.t = { ...c.t, prov: row.id, model };
      note(`${C.gr}Compte : ${row.name}${opt.pin ? ' (épinglé, la rotation ne le déplace plus)' : ''}${opt.resend && unanswered && !native ? ' · message renvoyé' : ''}.${C.r}`);
      if (native) { await closeT3Term(t.id, 'native'); setTimeout(() => openNative({ ...t, prov: row.id, model }, { force: true }), 700); return; }
    } catch (e) { note(`${C.re}${cut(String(e.message || e).replace(/\s+/g, ' '), 150)}${C.r}`); }
    S.mode = c ? 'chat' : 'list'; if (c) pollChat(); draw();
  };
  const pickRow = async it => { const r = it.row;
    if (r.off) { note(`${C.ye}${r.name} : ${r.off}.${C.r}`); draw(); return; }
    if (r.cur) { note('Déjà sur ce compte.'); draw(); return; }
    if (o.native && !r.same) return ask(`Reprise impossible : ${r.name} n’a pas le même dossier de conversations.`, 'Entrée/y = relancer une conversation neuve sur ce compte (l’ancienne reste intacte) · autre = annuler', () => { NT[t.id] && (NT[t.id].sid = ''); saveNT(); finishSwitch(r, true); });
    finishSwitch(r, !!o.native); };
  const title = () => `Compte pour « ${cut(t.title || '', 36)} » — ${provName(t.prov)} · p épingler : ${opt.pin ? 'oui' : 'non'}${unanswered ? ` · r renvoyer le dernier message : ${opt.resend ? 'oui' : 'non'}` : ''}`;
  S.picker = { title: title(), sel: Math.max(0, rows.findIndex(r => !r.off && !r.cur)), top: 0, items: mk(), onPick: pickRow, extraKeys: ['p épingler', ...(unanswered ? ['r renvoyer'] : [])],
    onKey: (raw, k) => { if (raw === 'p') { opt.pin = !opt.pin; S.picker.title = title(); return true; } if (raw === 'r' && unanswered) { opt.resend = !opt.resend; S.picker.title = title(); return true; } return false; },
    onCancel: () => { S.mode = c ? 'chat' : 'list'; S.pickerBack = null; draw(); } };
  S.mode = 'picker'; draw();
}
async function compteCommand(c, arg) {
  const t = c.t; const want = arg.trim();
  if (want === 'auto' || want === 'unpin') { ROT.unpinThread(t.id); note(`${C.gr}Épinglage retiré : la rotation automatique reprend la main.${C.r}`); draw(); return; }
  if (want) { const rows = await accountRows(t); const r = rows.find(x => x.id === want || x.name.toLowerCase() === want.toLowerCase() || x.id.endsWith('-' + want) || x.acct === want);
    if (!r) { note(`${C.re}Compte « ${want} » introuvable. /compte sans argument les liste.${C.r}`); draw(); return; }
    if (r.off) { note(`${C.ye}${r.name} : ${r.off}.${C.r}`); draw(); return; }
    try { const un = lastUnanswered(c); const model = await switchAccount(t, r, { pin: true, resendText: un }); c.t = { ...c.t, prov: r.id, model }; note(`${C.gr}Compte : ${r.name} (épinglé)${un ? ' · message renvoyé' : ''}.${C.r}`); pollChat(); } catch (e) { note(`${C.re}${cut(String(e.message || e).replace(/\s+/g, ' '), 150)}${C.r}`); }
    draw(); return; }
  return openAccountPicker(t, { chat: c });
}

// ───────────────────────── fournisseurs + rotation automatique (P) ─────────────────────────
// Liste tous les fournisseurs T3 et comptes Claude avec leur état ; ajouter, supprimer (sauvegarde avant),
// rafraîchir, connexion (dans un terminal T3), primaire, activer/désactiver, ordre de rotation. Aucun jeton n'est lu ni affiché.
const SETTINGS_FILE = path.join(T3HOME, 'userdata/settings.json');
const PROV_BK = path.join(CFGDIR, 'backups');
const SEATS_DIR = LC().paths?.seatsDir && fs.existsSync(LC().paths.seatsDir) ? LC().paths.seatsDir : path.join(CFGDIR, 'seats');
function readSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; } }
function writeSettings(d) {
  fs.mkdirSync(PROV_BK, { recursive: true, mode: 0o700 });
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  try { fs.copyFileSync(SETTINGS_FILE, path.join(PROV_BK, `settings.json.${ts}`)); } catch {}
  const t = `${SETTINGS_FILE}.tmp${process.pid}`; fs.writeFileSync(t, JSON.stringify(d, null, 2)); fs.renameSync(t, SETTINGS_FILE);
  return path.join(PROV_BK, `settings.json.${ts}`).replace(HOME, '~');
}
const fmtT = e => { if (!e) return ''; const tz = LC().timezone; const o = { weekday: 'short', hour: '2-digit', minute: '2-digit' }; if (tz) o.timeZone = tz; return new Date(e * 1000).toLocaleString('fr-FR', o); };
let codexLogin = { t: 0, txt: '' };
function codexStatus() {
  if (Date.now() - codexLogin.t < 120000) return codexLogin.txt;
  const b = which('codex'); let txt = b ? '?' : 'codex absent';
  if (b) { const r = spawnSync(b, ['login', 'status'], { encoding: 'utf8', timeout: 6000 }); txt = `${r.stdout || ''}\n${r.stderr || ''}`.split('\n').map(x => x.trim()).find(x => x) || 'non connecté'; }
  codexLogin = { t: Date.now(), txt: txt.replace(/[A-Za-z0-9_\-]{24,}/g, '•••') }; return codexLogin.txt;
}
function provRows() {
  const st = readSettings().providerInstances || {}; const rot = ROT.loadRotation(); const H = ROT.health(false, rot); const RS = ROT.loadState();
  const ids = new Set([...(PROVIDERS || []).map(p => p.id), ...Object.keys(st)]);
  const rows = [];
  for (const id of ids) {
    const p = (PROVIDERS || []).find(x => x.id === id) || {}; const s = st[id] || {};
    const driver = p.driver || s.driver || '?'; const enabled = s.enabled !== undefined ? s.enabled !== false : p.enabled !== false;
    const acct = driver === 'claudeAgent' ? ROT.accountOf(id, rot) : null;
    const ci = (rot.chain || []).findIndex(c => c.provider === id);
    let state = enabled ? (p.ready ? 'prêt' : 'pas prêt') : 'désactivé', col = enabled ? (p.ready ? C.gr : C.ye) : C.d, usage = '';
    const deny = acct ? ROT.denyReason(acct, rot) : null;
    if (acct && enabled) { const a = ROT.acctStatus(acct, H, RS, rot);
      state = a.ok ? (a.why === 'ok' ? 'disponible' : a.why) : a.why; col = a.ok ? C.gr : C.re;
      if (a.until && !a.ok) state += ` · reset ${fmtT(a.until)}`;
      const h = H?.accounts?.[acct]; if (h) usage = `5 h ${Math.round(h.h5 ?? 0)}% · sem ${Math.round(h.week ?? 0)}%`; }
    if (driver === 'codex' && enabled) { const c = codexStatus(); state = /logged in/i.test(c) ? `connecté (${c.replace(/^Logged in using\s*/i, '')})` : c; col = /logged in/i.test(c) ? C.gr : C.re; }
    rows.push({ id, name: p.name || s.displayName || id, driver, enabled, ready: !!p.ready, acct, ci, state, col, usage, deny, inSettings: !!st[id], builtin: !st[id] });
  }
  const order = r => (r.ci >= 0 ? r.ci : 100) * 1000 + (r.driver === 'claudeAgent' ? 0 : r.driver === 'codex' ? 1 : r.driver === 'acpRegistry' ? 2 : 3) * 100 + (r.enabled ? 0 : 50);
  return rows.sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id, 'fr', { numeric: true }));
}
function openProviders() { S.pv = { sel: 0, top: 0, rows: provRows() }; S.mode = 'prov'; draw(); }
function renderProviders() {
  const W = cols(), H = rows(), v = S.pv; const L = [header()]; const rot = ROT.loadRotation(); const HL = ROT.health(false, rot);
  const daemon = rotorRunning();
  L.push(`${C.d}${cut(`Rotation ${rot.missing ? 'non configurée (installeur)' : rot.enabled ? 'active' : 'coupée'} · ordre : ${(rot.chain || []).map((c, i) => `${i + 1}.${c.account || c.provider}`).join(' → ') || '-'} · service ${daemon ? 'en marche' : 'arrêté'} · santé ${HL.ok ? (HL.stale ? 'ancienne' : 'à jour') : 'inconnue'}`, W)}${C.r}`);
  L.push(`${C.d}${'─'.repeat(W)}${C.r}`);
  const detailH = 7; const bodyH = H - 4 - detailH - 2;
  if (v.sel < v.top) v.top = v.sel; if (v.sel >= v.top + bodyH) v.top = v.sel - bodyH + 1;
  for (let i = v.top; i < Math.min(v.rows.length, v.top + bodyH); i++) { const r = v.rows[i];
    const rank = r.ci === 0 ? `${C.ye}★${C.r}` : r.ci > 0 ? `${C.cy}${r.ci + 1}${C.r}` : ' ';
    const tag = r.deny ? ` ${C.ma}[${{ suspended: 'suspendu', role: 'rôle', capped: 'plafonné' }[r.deny]}]${C.r}` : '';
    const row = ` ${i === v.sel ? '▸' : ' '} ${rank} ${pad(cut(r.name, 24), 24)} ${pad(cut(r.driver, 12), 12)} ${r.col}${pad(cut(r.state, 34), 34)}${C.r} ${C.d}${cut(r.usage, 22)}${C.r}${tag}`;
    L.push(i === v.sel ? `${C.i}${strip(row)}${C.r}` : row); }
  while (L.length < 3 + bodyH) L.push('');
  L.push(`${C.d}${'─'.repeat(W)}${C.r}`);
  const r = v.rows[v.sel]; const D = [];
  if (r) { D.push(`${C.b}${r.name}${C.r} ${C.d}· ${r.id} · ${r.driver}${r.acct ? ' · compte ' + r.acct : ''}${r.builtin ? ' · intégré à T3' : ''}${C.r}`);
    if (r.acct) D.push(`${C.d}${r.ci === 0 ? 'Primaire de la rotation.' : r.ci > 0 ? `Secours n°${r.ci} de la rotation.` : 'Hors rotation.'}${r.deny ? ` Exclu de la rotation (${r.deny}) sauf s'il est autorisé dans le profil.` : ''}${C.r}`); }
  const ev = ROT.eventsFor(null, 4);
  if (ev.length) { D.push(`${C.d}Derniers basculements :${C.r}`); for (const e of ev) D.push(` ${C.d}${cut(`${fmtWhen(e.ts)} ${e.kind === 'back' ? '↩' : e.kind === 'stuck' ? '✗' : '↻'} ${e.from} → ${e.to || '-'} · ${e.reason || ''} · ${threadTitle(e.thread)}`, W - 2)}${C.r}`); }
  else D.push(`${C.d}Aucun basculement pour l'instant.${C.r}`);
  for (const l of D.slice(0, detailH)) L.push(l); while (L.length < H - 2) L.push('');
  L.push(S.msg && Date.now() - S.msgT < 8000 ? ` ${S.msg}` : (S.busy ? ` ${C.ye}${S.busy}…${C.r}` : ''));
  L.push(footerLine(['a ajouter', 'D supprimer', 'r rafraîchir', 'L connexion', 'p primaire', 'f rotation on/off', '[ ] ordre', 'e activer/désactiver', 'Tab menu'], ['a', 'D', 'r', 'L', 'p', 'e', 'Tab']));
  return L;
}
function threadTitle(id) { const t = (S.threads || []).find(x => x.id === id); return t ? cut(t.title, 30) : (id || '').slice(0, 12); }
function fmtWhen(ts) { const tz = LC().timezone; const o = { hour: '2-digit', minute: '2-digit' }; if (tz) o.timeZone = tz; try { return new Date(ts).toLocaleTimeString('fr-FR', o); } catch { return ''; } }
function rotorRunning() {
  const labels = [...new Set([LC().launchd?.rotorLabel, 'com.t3tui.rotor'].filter(Boolean))];
  for (const label of labels) { try { execFileSync('/bin/launchctl', ['print', `gui/${process.getuid()}/${label}`], { stdio: 'ignore', timeout: 2000 }); return true; } catch {} }
  return false;
}
function provRefreshRows() { const keep = S.pv.rows[S.pv.sel]?.id; S.pv.rows = provRows(); const i = S.pv.rows.findIndex(r => r.id === keep); S.pv.sel = i >= 0 ? i : Math.min(S.pv.sel, S.pv.rows.length - 1); }
function rotEdit(fn) { const rot = ROT.loadRotation(); if (rot.missing) { rot.enabled = true; rot.chain = []; } fn(rot); ROT.saveRotation(rot); provRefreshRows(); }
function onProvKey(k, raw) {
  const v = S.pv; const r = v.rows[v.sel]; const key = k === 'char' ? raw : k;
  switch (key) {
    case 'tab': case 'esc': case 'q': S.mode = 'list'; refresh(); break;
    case 'up': case 'k': v.sel = Math.max(0, v.sel - 1); break;
    case 'down': case 'j': v.sel = Math.min(v.rows.length - 1, v.sel + 1); break;
    case 'r': case 'f5': return act('Rafraîchissement des fournisseurs', async () => { codexLogin.t = 0; ROT.health(true); await rpc('server.refreshProviders', { instanceId: r?.id, cwd: HOME }).catch(() => {}); await loadProviders(); provRefreshRows(); S.mode = 'prov'; note(`${C.gr}État relu (T3, proxy de sièges, Codex).${C.r}`); });
    case 'e': if (!r) break; return ask(`${r.enabled ? 'Désactiver' : 'Activer'} « ${r.name} » ?`, 'Entrée/y = oui (settings.json sauvegardé avant)', () => act('Modification', async () => {
      const d = readSettings(); d.providerInstances ||= {}; const cur = d.providerInstances[r.id] || { driver: r.driver };
      d.providerInstances[r.id] = { ...cur, enabled: !r.enabled }; const bk = writeSettings(d); await loadProviders(); provRefreshRows(); S.mode = 'prov'; note(`${C.gr}${r.enabled ? 'Désactivé' : 'Activé'}. Sauvegarde : ${bk}${C.r}`); }));
    case 'D': if (!r) break;
      if (r.builtin) { note(`${C.ye}${r.name} est intégré à T3 : on ne peut que le désactiver (e).${C.r}`); break; }
      return ask(`SUPPRIMER le fournisseur « ${r.name} » (${r.id}) ?`, 'tape y · settings.json est sauvegardé avant · les fils existants gardent leur historique', () => act('Suppression', async () => {
        const d = readSettings(); delete d.providerInstances[r.id]; const bk = writeSettings(d); const sm = /^claude-([a-z0-9-]{1,40})$/.exec(r.id); if (sm && seatConfig().nameRe.test(sm[1])) try { fs.renameSync(path.join(SEATS_DIR, `${sm[1]}.json`), path.join(PROV_BK, `seat-${sm[1]}.json.${Date.now()}`)); } catch {}
        rotEdit(rot => { rot.chain = (rot.chain || []).filter(c => c.provider !== r.id); });
        await loadProviders(); provRefreshRows(); S.mode = 'prov'; note(`${C.gr}Supprimé. Sauvegarde : ${bk}${C.r}`); }), true);
    case 'p': if (!r?.acct) { note('Primaire : seulement pour un compte Claude.'); break; }
      if (r.deny) { note(`${C.ma}${r.acct} est exclu (${r.deny}) : autorise-le d'abord dans le profil (ROTATION_ALLOW).${C.r}`); break; }
      rotEdit(rot => { rot.chain = [{ provider: r.id, account: r.acct }, ...(rot.chain || []).filter(c => c.provider !== r.id)]; }); note(`${C.gr}${r.name} est le compte primaire.${C.r}`); break;
    case 'f': if (!r?.acct) { note('Rotation : seulement pour un compte Claude.'); break; }
      if (r.ci < 0 && r.deny) { note(`${C.ma}${r.acct} est exclu (${r.deny}) : pas de rotation dessus sauf autorisation dans le profil.${C.r}`); break; }
      rotEdit(rot => { rot.chain = r.ci >= 0 ? rot.chain.filter(c => c.provider !== r.id) : [...(rot.chain || []), { provider: r.id, account: r.acct }]; }); note(r.ci >= 0 ? 'Retiré de la rotation.' : 'Ajouté en fin de rotation.'); break;
    case '[': case ']': if (!r || r.ci < 0) break; rotEdit(rot => { const i = r.ci, j = i + (key === '[' ? -1 : 1); if (j < 0 || j >= rot.chain.length) return; [rot.chain[i], rot.chain[j]] = [rot.chain[j], rot.chain[i]]; }); break;
    case 'L': if (!r) break; return providerLogin(r);
    case 'a': return providerAdd();
  }
  draw();
}
function providerLogin(r) {
  let cmd = null, why = '';
  if (r.driver === 'codex') cmd = 'codex login';
  else if (r.id === 'claudeAgent') cmd = 'claude auth login';
  else if (r.acct) { note(`${C.ye}Le siège ${r.acct} se connecte sur la machine du proxy : le jeton n’est pas lu ici. r relit l’état.${C.r}`); draw(); return; }
  else if (r.driver === 'acpRegistry') { const pr = (readSettings().providerInstances?.[r.id]?.config?.commandArgs || []); const i = pr.indexOf('-p'); cmd = `hermes${i >= 0 ? ' -p ' + pr[i + 1] : ''} model`; why = ' (choix du fournisseur et connexion Hermès)'; }
  else cmd = `${r.driver} login`;
  ask(`Ouvrir la connexion « ${cmd} » dans un terminal T3${why} ?`, 'Entrée/y = oui · le terminal reste dans la liste (Tab revient)', () => {
    const pj = loadProjects(); const project = pj.find(x => x.id === CONF.lastProject) || (LC().preferredProject && pj.find(x => x.title.toLowerCase().includes(String(LC().preferredProject).toLowerCase()))) || pj[0];
    createT3Term({ project, title: { text: `connexion ${r.name}` }, initCmd: cmd });
  });
}
function providerAdd() {
  const items = [
    { label: 'Compte Claude (siège)', hint: 'via le proxy de sièges configuré localement', k: 'seat' },
    { label: 'Profil Hermès', hint: 'hermes-<profil> (ACP), ex. un profil de ~/.hermes/profiles', k: 'hermes' },
    { label: 'Codex', hint: 'fournisseur Codex intégré : active-le et connecte-le (codex login)', k: 'codex' },
    { label: 'Claude local', hint: 'compte claude.ai de ce Mac (claude auth login)', k: 'claude' },
  ];
  S.picker = { title: 'Ajouter un fournisseur / compte', sel: 0, top: 0, numbers: true, items, onPick: it => {
    S.mode = 'prov';
    if (it.k === 'seat') return prompt('Siège à ajouter :', '', v => addSeat(v.trim().toLowerCase()));
    if (it.k === 'hermes') return prompt('Profil Hermès :', '', v => addHermes(v.trim()));
    const r = provRows().find(x => x.driver === (it.k === 'codex' ? 'codex' : 'claudeAgent') && x.builtin) || { driver: it.k === 'codex' ? 'codex' : 'claudeAgent', id: it.k === 'codex' ? 'codex' : 'claudeAgent', name: it.label };
    return providerLogin(r);
  } }; S.pickerBack = 'prov'; S.mode = 'picker'; draw();
}
function seatConfig() {
  const s = LC().seat || {};
  let nameRe = /^[a-z][a-z0-9-]{0,32}$/;
  try { if (s.namePattern) nameRe = new RegExp(s.namePattern); } catch {}
  return { ...s, nameRe, origin: (s.proxyOrigin || 'http://127.0.0.1:8790').replace(/\/$/, '') };
}
function addSeat(seat) {
  S.mode = 'prov';
  const seatCfg = seatConfig();
  if (!seatCfg.emailDomain) { note(`${C.ye}Domaine de siège non configuré (seat.emailDomain dans la config locale).${C.r}`); draw(); return; }
  if (!seatCfg.nameRe.test(seat)) { note(`${C.re}Nom de siège refusé par seat.namePattern.${C.r}`); draw(); return; }
  if (!seatCfg.authToken) { note(`${C.ye}seat.authToken manquant dans la config locale.${C.r}`); draw(); return; }
  act(`Ajout du siège ${seat}`, async () => {
    const url = `${seatCfg.origin}/seat/${seat}@${seatCfg.emailDomain}`;
    let code = 0; try { const r = await fetch(`${url}/v1/messages/count_tokens`, { method: 'POST', signal: AbortSignal.timeout(8000) }); code = r.status; } catch {}
    if (!code) throw new Error(`proxy ${seatCfg.origin} injoignable`);
    const enabled = code === 401;
    fs.mkdirSync(SEATS_DIR, { recursive: true, mode: 0o700 }); const sf = path.join(SEATS_DIR, `${seat}.json`);
    fs.writeFileSync(sf, JSON.stringify({ env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: seatCfg.authToken } }) + '\n', { mode: 0o600 });
    const d = readSettings(); d.providerInstances ||= {}; const old = d.providerInstances[`claude-${seat}`] || {};
    d.providerInstances[`claude-${seat}`] = { driver: 'claudeAgent', displayName: `Claude ${seat}${enabled ? '' : ' (pas encore connecté)'}`,
      environment: [{ name: 'ANTHROPIC_BASE_URL', value: url, sensitive: false }, { name: 'ANTHROPIC_AUTH_TOKEN', value: seatCfg.authToken, sensitive: false }],
      enabled, config: { ...(old.config || {}), launchArgs: `--settings ${sf}` } };
    const bk = writeSettings(d); await loadProviders(); provRefreshRows(); S.mode = 'prov';
    note(enabled ? `${C.gr}Claude ${seat} ajouté. Sauvegarde : ${bk}${C.r}` : `${C.ye}Claude ${seat} ajouté désactivé : le proxy ne le connaît pas encore. Sauvegarde : ${bk}${C.r}`);
  });
}
function addHermes(profile) {
  S.mode = 'prov';
  const hb = which('hermes'); if (!hb) { note(`${C.re}hermes absent sur ce Mac.${C.r}`); draw(); return; }
  if (profile && !fs.existsSync(path.join(HOME, '.hermes/profiles', profile))) { note(`${C.re}Profil Hermès « ${profile} » introuvable.${C.r}`); draw(); return; }
  const id = hermesProviderId(profile);
  const d = readSettings(); d.providerInstances ||= {}; if (d.providerInstances[id]) { note(`${id} existe déjà.`); draw(); return; }
  d.providerInstances[id] = { driver: 'acpRegistry', displayName: profile ? `Hermès ${profile}` : 'Hermes', enabled: true,
    config: { source: 'local', agentId: 'hermes', commandPath: hb, commandArgs: [...(profile ? ['-p', profile] : []), 'acp', '--accept-hooks'] } };
  const bk = writeSettings(d); act('Rechargement', async () => { await loadProviders(); provRefreshRows(); S.mode = 'prov'; note(`${C.gr}${id} ajouté. Sauvegarde : ${bk}${C.r}`); });
}
function rotLines(t, PW) {
  const ev = ROT.eventsFor(t.id, 2); const L = [];
  for (const e of ev) L.push(`${e.kind === 'back' ? C.gr + '↩' : e.kind === 'stuck' ? C.re + '✗' : C.ye + '↻'} ${cut(`${fmtWhen(e.ts)} ${provName(e.from)} → ${e.to ? provName(e.to) : 'aucun compte sain'} · ${e.reason || ''}${e.resent ? ' · message renvoyé' : ''}`, PW - 2)}${C.r}`);
  return L;
}

// ───────────────────────── sessions Hermès en cours ─────────────────────────
// Conversations de messagerie actives (Discord, Telegram, Slack…)
// lues en lecture seule dans le state.db de chaque profil. Entrée les reprend dans Hermès natif (même session id).
let GWC = { t: 0, rows: [] };
const GW_SOURCES = "('discord','telegram','slack','whatsapp','matrix','signal','google_chat','mattermost','feishu')";
let GW_OPEN = 0, GW_OPEN_LAST = 0;
function gatewayConvs(force) {
  if (!force && Date.now() - GWC.t < 10000) return GWC.rows;
  const rows = []; GW_OPEN = 0;
  for (const { home: HHx, label: HL } of hermesHomes()) {
    const stores = [[qname(HL, 'default'), path.join(HHx, 'state.db'), HHx]];
    try { for (const d of fs.readdirSync(path.join(HHx, 'profiles')).sort()) if (/^[a-z0-9][a-z0-9-]*$/.test(d)) stores.push([qname(HL, d), path.join(HHx, 'profiles', d, 'state.db'), path.join(HHx, 'profiles', d)]); } catch {}
    for (const [prof, db, dir] of stores) {
      if (!fs.existsSync(db)) continue;
      const cols = new Set((sql(`SELECT name FROM pragma_table_info('sessions')`, db) || []).map(r => r.name));
      if (!['id', 'source', 'session_key', 'started_at'].every(c => cols.has(c))) continue;
      const cl = ["session_key IS NOT NULL", "TRIM(session_key)<>''", `LOWER(source) IN ${GW_SOURCES}`];
      if (cols.has('ended_at')) cl.push('ended_at IS NULL');
      if (cols.has('archived')) cl.push('COALESCE(archived,0)=0');
      if (cols.has('hidden')) cl.push('COALESCE(hidden,0)=0');
      if (cols.has('message_count')) cl.push('COALESCE(message_count,0)>0');
      const la = cols.has('last_activity_at') ? 'COALESCE(last_activity_at,started_at)' : 'started_at';
      const r = sql(`SELECT id, LOWER(COALESCE(source,'hermes')) source, ${cols.has('title') ? "COALESCE(title,'')" : "''"} title, ${la} la, ${cols.has('message_count') ? 'COALESCE(message_count,0)' : '0'} n
        FROM sessions WHERE ${cl.join(' AND ')} ORDER BY la DESC LIMIT 100`, db) || [];
      const ws = fs.existsSync(path.join(dir, 'workspace')) ? path.join(dir, 'workspace') : (/(^|\/)default$/.test(prof) ? HOME : dir);
      GW_OPEN += r.length >= 100 ? ((sql(`SELECT count(*) n FROM sessions WHERE ${cl.join(' AND ')}`, db) || [{}])[0].n || r.length) : r.length;
      for (const x of r) rows.push({ live: true, hgw: true, id: `hermes:${prof}:${x.id}`, sid: x.id, profile: prof, source: x.source, n: x.n, db, cwd: ws, kind: 'Hermès',
        upd: epochIso(x.la), title: clean(x.title) || `${x.source} ${String(x.id).slice(-8)}`, tty: x.source });
    }
  }
  // Sessions d’un registre externe (runtime.db) : vivante = sa session rmux existe (pas le seul statut « running »).
  const RT = LC().paths?.runtimeDb || '';
  const rtRows = []; const alive = rmuxAlive();
  if (fs.existsSync(RT)) for (const x of sql(`SELECT id, COALESCE(title,name,'') title, COALESCE(type,'') type, COALESCE(hermes_profile,'') hp, COALESCE(hermes_session,'') hs, COALESCE(native_session,'') ns, COALESCE(cwd,'') cwd, COALESCE(last_activity,created_at) la, COALESCE(rmux_session,'') rs, status, archived_at, COALESCE(command_json,'') cj, COALESCE(name,'') nm
      FROM runtime_sessions ORDER BY la DESC LIMIT 200`, RT) || []) {
    const up = alive ? alive.has(x.rs) : (x.status === 'running' && !x.archived_at);              // rmux injoignable : on retombe sur le statut
    if (!up) continue;                                                                              // « running » sans session rmux = fantôme
    const srcLabel = LC().runtimeSourceLabel || 'registry';
    rtRows.push({ live: true, hgw: true, rt: true, mirror: /^term-/.test(x.nm) && x.type === 'monitor', cuuid: (x.cj.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) || [''])[0], archivedRt: !!x.archived_at, rlabel: /^term-/.test(x.nm) && x.type === 'monitor' ? 'miroir rmux' : (x.type || 'rmux'), rname: x.nm, cpid: Number((x.cj.match(/"--pid", "(\d+)"/) || [])[1]) || 0, id: `rt:${x.id}`, sid: x.hs, nsid: x.ns, rtype: x.type, hermesProf: !!x.hp || /hermes/i.test(x.type), nonRunning: x.status !== 'running' || !!x.archived_at, profile: x.hp || x.type || 'rmux', source: srcLabel, n: 0, db: x.hp ? path.join(HH, x.hp === 'default' ? '' : `profiles/${x.hp}`, 'state.db') : '', cwd: x.cwd || HOME, kind: x.hp || /hermes/i.test(x.type) ? 'Hermès' : (x.type || 'rmux'), upd: epochIso(x.la), title: clean(x.title) || x.id, tty: srcLabel });
  }
  // session rmux vivante absente du registre runtime.db : visible, signalée « hors registre »
  if (alive && fs.existsSync(RT)) { const reg = new Set((sql(`SELECT rmux_session r FROM runtime_sessions`, RT) || []).map(x => x.r));
    const srcLabel = LC().runtimeSourceLabel || 'registry';
    for (const nm of alive) if (!reg.has(nm)) rtRows.push({ live: true, hgw: true, rt: true, rlabel: 'rmux hors registre', rtype: 'rmux', hermesProf: false, id: `rmux:${nm}`, sid: '', nsid: '', profile: 'rmux', source: srcLabel, n: 0, db: '', cwd: HOME, kind: 'rmux', upd: RMUX_C.created.get(nm) || new Date().toISOString(), title: nm, tty: srcLabel }); }
  // un miroir déjà listé comme Claude natif / terminal ne doit pas apparaître deux fois
  const nat = new Set(agentsCache.list.map(a => a.sessionId).filter(Boolean)); const t3t = (S.threads || []).map(t => t.title);
  const pst = procStats(), natPid = new Set(agentsCache.list.map(a => Number(a.pid)).filter(Boolean));
  const dup = r => r.mirror && !r.archivedRt && ((r.cpid && (natPid.has(r.cpid) || (pst.size && (!pst.has(r.cpid) || /^Z/.test(pst.get(r.cpid)))))) || (r.cuuid && nat.has(r.cuuid)) || (r.nsid && nat.has(r.nsid)) || t3t.some(t => { const m = r.rname.match(/terminal-([0-9a-f]{8})$/); return m && t.includes(`Terminal ${m[1]}`); }));
  const keepRt = rtRows.filter(r => !dup(r));
  // de-dup : une conversation de passerelle déjà reliée à une session runtime n'apparaît qu'une fois
  const linked = new Set(keepRt.filter(r => r.sid).map(r => `${r.sid}`));
  for (let k = rows.length - 1; k >= 0; k--) if (!rows[k].rt && linked.has(String(rows[k].sid))) rows.splice(k, 1);
  rows.push(...keepRt);
  rows.sort((a, b) => String(b.upd).localeCompare(String(a.upd)));
  GW_OPEN_LAST = GW_OPEN; GWC = { t: Date.now(), rows }; return rows;
}
const GW_LIVE_MIN = Number(process.env.T3TUI_HERMES_LIVE_MIN || CONF.hermesLiveMinutes || 15);
let RMUX_C = { t: 0, set: null, created: new Map() };
function rmuxAlive() { // noms des sessions rmux vivantes ; null si on ne peut pas le savoir
  if (Date.now() - RMUX_C.t < 5000) return RMUX_C.set; RMUX_C.t = Date.now(); RMUX_C.set = null;
  const bin = [path.join(HOME, '.local/bin/rmux'), path.join(HOME, '.local/libexec/rmux/rmux')].find(f => fs.existsSync(f)); if (!bin) return null;
  try { const set = new Set(); for (const l of execFileSync(bin, ['ls'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')) { const m = l.match(/^([^:\s][^:]*):\s/); if (m) { set.add(m[1]); const d = Date.parse((l.match(/created ([^)]+)\)/) || [])[1] || ''); if (d) RMUX_C.created.set(m[1], new Date(d).toISOString()); } } RMUX_C.set = set; } catch {}
  return RMUX_C.set;
}
// « ouvert » n'est pas « en cours » : une conversation Hermès n'est affichée comme vivante que si son activité est récente ;
// le reste est regroupé sous « +N plus anciennes » (Entrée déplie). t3tui ls --all-hermes les liste toutes.
function gatewayRecent(all) {
  const rows = gatewayConvs(); if (all) return rows; const lim = Date.now() - GW_LIVE_MIN * 60e3;
  const recent = rows.filter(r => r.rt || Date.parse(r.upd) > lim), older = rows.filter(r => !(r.rt || Date.parse(r.upd) > lim));
  const olderN = Math.max(older.length, GW_OPEN_LAST - rows.filter(r => !r.rt && Date.parse(r.upd) > lim).length - 0);
  if (!older.length) return recent;
  const sum = { live: true, hgw: true, summary: true, open: !!S.hAll, id: 'hermes:older', profile: '', source: '', n: 0, kind: 'Hermès', upd: older[0].upd, title: `${S.hAll ? '▾' : '▸'} ${olderN} sessions Hermès ouvertes sans activité depuis ${GW_LIVE_MIN} min${olderN > older.length ? ` (${older.length} récentes affichées)` : ''}` };
  return S.hAll ? [...recent, sum, ...older] : [...recent, sum];
}
function gwPreview(t, PW, H) {
  const L = [`${C.b}${cut(t.title, PW)}${C.r}`, `${C.ma}◈ Hermès ${t.profile} · ${t.source} · ${t.n} msg${C.r}${C.d} · ${ago(t.upd)}${C.r}`, `${C.d}${cut(`session ${t.sid} · conversation de messagerie active`, PW)}${C.r}`, ''];
  const msgs = !(t.sid && t.db && fs.existsSync(t.db)) ? [] : sql(`SELECT role, substr(COALESCE(content,''),1,1200) c FROM messages WHERE session_id='${esc(t.sid)}' AND role IN ('user','assistant') AND COALESCE(content,'')<>'' ORDER BY id DESC LIMIT 6`, t.db) || [];
  const body = []; for (const m of msgs.reverse()) { body.push(m.role === 'user' ? `${C.cy}Discord / toi${C.r}` : `${C.gr}${t.profile}${C.r}`); for (const l of wrap(clean(m.c), PW).slice(0, 10)) body.push(l); body.push(''); }
  for (const l of wrap('Entrée la reprend dans Hermès natif (même session : la suite reste visible côté Discord). Tab revient au menu.', PW)) L.push(`${C.d}${l}${C.r}`); L.push('');
  return [...L, ...body.slice(-(H - L.length))];
}
// Relié à Discord : le .env du profil définit DISCORD_BOT_TOKEN (on teste la présence, la valeur n'est jamais lue
// ailleurs ni affichée), ou une conversation Discord active existe.
const DISC = new Map();
function discordLinked(p) { if (!DISC.has(p.dir)) { let v = false; try { v = /^DISCORD_BOT_TOKEN=\S/m.test(fs.readFileSync(path.join(p.dir, '.env'), 'utf8')); } catch {} DISC.set(p.dir, v); } return DISC.get(p.dir); }
function hGroup(p, cnt) { // repli quand le profil n'est pas dans hermes-groups.json
  const n = p.name;
  if (/devops/.test(n)) return 'DevOps';
  if (/mirror/.test(n)) return 'Mirror';
  if (/-cc-/.test(n)) return 'Claude Code';
  if (/(^|\/)director$|orchestrator|supermaster|(^|[-/])planner/.test(n)) return 'Orchestration';
  if (/unlock/.test(n)) return 'Local';
  if (p.discord) return 'Bot Discord';
  const b = n.replace(/^[a-z0-9]+\//, ''); const pre = b.includes('-') ? b.split('-')[0].toUpperCase() : '';
  if (!pre) return 'Profils';
  return (cnt && cnt.get(pre) > 15) ? 'Autres' : pre;
}
// Actions de jobs (gateway, cron) : avec le plugin jobs, ou un exécutable
// T3TUI_JOB_ADAPTER (reçoit l'action puis la cible), ou ~/.config/t3tui/job-adapter.
// Sans plugin : message, le reste de la vue Hermès continue.
function jobAdapter() {
  const f = path.join(CFGDIR, 'job-adapter'); if (fs.existsSync(f)) return [f];
  const v = ENVF.T3TUI_JOB_ADAPTER || process.env.T3TUI_JOB_ADAPTER; return v ? v.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g).map(a => a.replace(/^["']|["']$/g, '').replace(/^~/, HOME)) : null;
}
function jobCommand(action, target, hermesArgs) { // -> [bin, args] ou null (attente du garde)
  if (!HERMES_RO) return hbin(hermesArgs);
  if (JT()?.local) return action.startsWith('gateway') ? ['@mbgw'] : hbin(hermesArgs);
  const a = jobAdapter(); return a ? [a[0], [...a.slice(1), action, target]] : null;
}

// ───────────────────────── Jobs (J) : plugin optionnel lib/mbjobs.mjs ─────────────────────────
const JOBS_HOST = ENVF.T3TUI_JOBS_HOST || process.env.T3TUI_JOBS_HOST || CONF.jobsHost || '';
const JT = () => MB.jobsTarget(JOBS_HOST);
function jobsCmd(kind) {
  const j = LC().jobs || {};
  const name = kind === 'gateway' ? j.gatewayBin : j.unitsBin;
  return name || (kind === 'gateway' ? 'gateway' : 'jobs');
}
function jobRe(source, fallback) { if (!source) return fallback; try { return new RegExp(source); } catch { return fallback; } }
const GW_UNIT = () => jobRe(LC().jobs?.gatewayPattern, /gateway/i);
const CRIT_UNIT = () => jobRe(LC().jobs?.criticalPattern, /$^/);
function openJobs() {
  const tg = JT();
  if (!tg) { note(`${C.ye}Plugin jobs non configuré. Voir docs/JOBS.md (T3TUI_JOBS_HOST pour une machine distante).${C.r}`); draw(); return; }
  S.j = S.j || { sel: 0, top: 0, filter: '', typing: false, data: null, out: [], t: 0 }; S.mode = 'jobs'; jobsLoad(true);
}
async function jobsLoad(force) {
  const j = S.j; if (!force && Date.now() - j.t < 10000) return; j.t = Date.now(); j.loading = true; draw();
  try { j.data = await MB.status(JT()); } catch (e) { j.data = { ok: false, units: [], err: String(e.message || e) }; }
  j.loading = false; draw();
}
function jItems() { const f = S.j.filter.toLowerCase(); return (S.j.data?.units || []).filter(u => !f || u.name.toLowerCase().includes(f) || (f === '!' && (u.exit !== '0' || u.state !== 'success' && u.state !== 'running'))); }
const agoS = s => { s = +s; if (!isFinite(s)) return '?'; return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} j`; };
function renderJobs() {
  const W = cols(), H = rows(), j = S.j, tg = JT(), d = j.data; const L = [];
  const fails = (d?.units || []).filter(u => u.exit !== '0').length, runs = (d?.units || []).filter(u => u.state === 'running').length;
  L.push(header(`  ${C.ma}${C.b}Jobs ${tg?.label || ''}${C.r}${d ? `  ${C.d}${d.units.length} unités · ${C.r}${C.gr}${runs} actives${C.r}${fails ? ` ${C.re}${fails} exit≠0${C.r}` : ''}` : ''}${j.loading ? `  ${C.d}…${C.r}` : ''}`));
  L.push(j.typing || j.filter ? ` ${C.cy}/${C.r}${j.filter}${j.typing ? '█' : ''}  ${C.d}(! = seulement les unités en échec)${C.r}` : `${C.d}${'─'.repeat(W)}${C.r}`);
  if (d && !d.ok) L.push(` ${C.re}${cut(d.err || (jobsCmd('status') + ' status a échoué'), W - 2)}${C.r}`);
  const its = jItems(); const outH = Math.min(j.out.length, 8); const listH = Math.max(3, H - L.length - 3 - (outH ? outH + 1 : 0));
  if (j.sel >= its.length) j.sel = Math.max(0, its.length - 1); if (j.sel < j.top) j.top = j.sel; if (j.sel >= j.top + listH) j.top = j.sel - listH + 1;
  const nw = Math.min(44, Math.max(20, W - 46));
  for (let i = j.top; i < Math.min(its.length, j.top + listH); i++) { const u = its[i];
    const ic = u.state === 'running' ? `${C.gr}●${C.r}` : u.exit !== '0' ? `${C.re}✗${C.r}` : `${C.d}✓${C.r}`;
    const tag = GW_UNIT().test(u.name) ? ` ${C.ma}gateway${C.r}` : CRIT_UNIT().test(u.name) ? ` ${C.ye}critique${C.r}` : '';
    const row = `${i === j.sel ? '▸' : ' '} ${ic} ${pad(cut(u.name, nw), nw)} ${C.d}runs ${pad(String(u.runs), 6)} fail ${pad(String(u.fail), 5)} exit ${pad(u.exit, 4)} ${pad(agoS(u.last), 7)}${C.r}${tag}`;
    L.push(i === j.sel ? `${C.i}${strip(row)}${C.r}` : row); }
  while (L.length < H - 2 - (outH ? outH + 1 : 0)) L.push('');
  if (outH) { L.push(`${C.d}${'─'.repeat(W)}${C.r}`); for (const l of j.out.slice(-outH)) L.push(` ${cut(l, W - 2)}`); }
  L.push(S.msg && Date.now() - S.msgT < 8000 ? ` ${S.msg}` : (S.busy ? ` ${C.ye}${S.busy}…${C.r}` : ''));
  L.push(footerLine(['↑↓ choisir', 's démarrer', 'x arrêter', 'r redémarrer', 'l recharger', 'G gateway Hermès', 'K LaunchAgent', '/ filtrer', 'R rafraîchir', 'Tab menu'], ['s x r l', 'G', 'K', '/', 'Tab']));
  return L;
}
function jOut(lines) { S.j.out = [...S.j.out, ...String(lines).split('\n').filter(Boolean)].slice(-40); }
function jobUnit(action, u) {
  if (GW_UNIT().test(u.name) && action !== 'start') { const names = (LC().jobs?.gatewayNames || []).filter(n => n !== 'both'); return jobsGateway(names.find(n => u.name.includes(n))); }
  const verb = { start: 'Démarrer', stop: 'Arrêter', restart: 'Redémarrer', reload: 'Recharger' }[action];
  const strict = action === 'stop' || action === 'restart' || CRIT_UNIT().test(u.name);
  ask(`${verb} « ${u.name} » sur ${JT().label} ?`, strict ? `${CRIT_UNIT().test(u.name) ? 'unité critique · ' : ''}tape y pour confirmer · autre touche = non` : 'Entrée/y = oui · autre touche = non', () => act(`${verb} ${u.name}`, async () => {
    const r = await MB.unit(JT(), action, u.name); MB.logAction(CFGDIR, `${action} ${u.name} -> ${r.ok ? 'ok' : 'fail ' + r.code}`);
    jOut(`${new Date().toLocaleTimeString()} ${LC().jobs?.unitsBin || 'jobs'} ${action} ${u.name} → ${r.ok ? 'ok' : `échec (${r.code}) ${r.why}`}`);
    note(r.ok ? `${C.gr}${verb} ${u.name} : fait.${C.r}` : `${C.re}${cut(r.why, 150)}${C.r}`); S.mode = 'jobs'; await jobsLoad(true); }), strict);
}
function jobsGateway(pre) {
  const run = which => act(`Simulation redémarrage gateway ${which}`, async () => {
    const d = await MB.gatewayRestart(JT(), which, { dry: true, reason: `t3tui dry-run ${os.userInfo().username}@${HOSTNAME}` });
    jOut(`── simulation (--dry-run, rien n'est changé) : gateway ${which}`); jOut(d.out || d.err); S.mode = 'jobs';
    if (!d.ok) { note(`${C.re}Simulation en échec : ${cut(d.err, 120)}${C.r}`); return; }
    ask(`Redémarrer VRAIMENT la gateway Hermès « ${which} » sur ${JT().label} ? (règle : seulement avec ton go)`, 'simulation ci-dessous · tape y pour lancer · autre touche = non', () => act(`Redémarrage gateway ${which}`, async () => {
      const r = await MB.gatewayRestart(JT(), which, { dry: false, reason: `t3tui ${os.userInfo().username}@${HOSTNAME}` });
      MB.logAction(CFGDIR, `gateway-restart ${which} -> ${r.ok ? 'ok' : 'fail ' + r.code}`);
      jOut(`${new Date().toLocaleTimeString()} ${LC().jobs?.gatewayBin || 'gateway'} ${which} → ${r.ok ? 'lancé (détaché)' : 'échec ' + r.code}`); jOut(r.out || r.err); if (r.report) jOut(`rapport : ${r.report}`); S.j.report = r.report;
      note(r.ok ? `${C.gr}Gateway ${which} : redémarrage lancé${r.report ? ' · ' + r.report : ''}.${C.r}` : `${C.re}${cut(r.err, 150)}${C.r}`); S.mode = 'jobs'; }), true);
  });
  if (pre) return run(pre);
  const names = LC().jobs?.gatewayNames || [];
  if (!names.length) return prompt('Nom de gateway :', '', v => { const n = v.trim(); if (!/^[a-z0-9][a-z0-9-]{0,32}$/.test(n)) { note('nom refusé'); draw(); return; } run(n); });
  S.pickerBack = 'jobs'; S.picker = { title: 'Redémarrer une gateway Hermès (simulation d’abord)', sel: 0, top: 0, items: names.map(x => ({ label: x, hint: `gateway ${x}` })),
    onPick: it => { S.mode = 'jobs'; S.pickerBack = null; run(it.label); }, onCancel: () => { S.mode = 'jobs'; S.pickerBack = null; draw(); } }; S.mode = 'picker'; draw();
}
async function jobsKick() {
  const r = await MB._test.exec(JT(), ['launchctl', 'list'], 20000);
  const labels = r.out.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(a => a[2] && /^(com|io|org|ai)\./.test(a[2]) && !/^com\.apple\./.test(a[2])).map(a => ({ label: a[2], hint: a[0] === '-' ? `arrêté · dernier code ${a[1]}` : `pid ${a[0]}` })).sort((a, b) => a.label.localeCompare(b.label));
  S.pickerBack = 'jobs'; S.picker = { title: 'LaunchAgent à relancer (launchctl kickstart -k)', sel: 0, top: 0, items: labels,
    onPick: it => { S.mode = 'jobs'; S.pickerBack = null; ask(`Relancer ${it.label} (kickstart -k) sur ${JT().label} ?`, 'tape y pour confirmer · autre touche = non', () => act(`kickstart ${it.label}`, async () => {
      const k = await MB.kickstart(JT(), it.label, true); MB.logAction(CFGDIR, `kickstart -k ${it.label} -> ${k.ok ? 'ok' : 'fail'}`);
      jOut(`${new Date().toLocaleTimeString()} kickstart -k ${it.label} → ${k.ok ? 'ok' : 'échec ' + cut(k.err, 100)}`); S.mode = 'jobs'; }), true); },
    onCancel: () => { S.mode = 'jobs'; S.pickerBack = null; draw(); } }; S.mode = 'picker'; draw();
}
function onJobsKey(k, raw) {
  const j = S.j; const its = jItems(); const u = its[j.sel];
  if (j.typing) { if (k === 'enter' || k === 'tab' || k === 'esc') { if (k !== 'enter') j.filter = ''; j.typing = false; }
    else if (k === 'backspace') j.filter = j.filter.slice(0, -1); else if (raw && raw.length === 1 && raw >= ' ') { j.filter += raw; j.sel = 0; } draw(); return; }
  switch (k === 'char' ? raw : (k || raw)) {
    case 'tab': case 'q': S.mode = 'list'; draw(); return;
    case 'esc': if (j.filter) { j.filter = ''; draw(); } return;
    case 'up': j.sel = Math.max(0, j.sel - 1); break; case 'down': j.sel = Math.min(its.length - 1, j.sel + 1); break;
    case 'pgup': j.sel = Math.max(0, j.sel - (rows() - 6)); break; case 'pgdn': j.sel = Math.min(its.length - 1, j.sel + (rows() - 6)); break;
    case '/': j.typing = true; break; case '!': j.filter = j.filter === '!' ? '' : '!'; j.sel = 0; break;
    case 's': if (u) return jobUnit('start', u); break; case 'x': if (u) return jobUnit('stop', u); break;
    case 'r': if (u) return jobUnit('restart', u); break; case 'l': if (u) return jobUnit('reload', u); break;
    case 'G': return jobsGateway(); case 'K': return void jobsKick();
    case 'v': if (j.report) return void MB.readReport(JT(), j.report).then(t => { jOut(t); draw(); }); break;
    case 'R': case 'f5': jobsLoad(true); note('Rafraîchi.'); break;
    case '?': S.help = true; break;
  }
  draw();
}

// ───────────────────────── keys ─────────────────────────
function editKey(inp, k, raw) {
  if (k === 'backspace') { const a = [...inp.text]; a.pop(); inp.text = a.join(''); return true; }
  if (k === 'C-u') { inp.text = ''; return true; }
  if (k === 'C-w') { inp.text = inp.text.replace(/\s*\S+\s*$/, ''); return true; }
  if (k === 'C-j' || k === 'paste-nl') { inp.text += '\n'; return true; }
  if (k === 'char') { inp.text += raw; return true; }
  return false;
}
function setOpts() { return { home: HOME, t3home: T3HOME, cfgdir: CFGDIR }; }
function openSettings() { try { S.set = { sel: 0, top: 0, rows: SET.list(setOpts()) }; } catch (e) { S.set = { sel: 0, top: 0, rows: [], err: String(e.message || e) }; } S.mode = 'settings'; draw(); }
function renderSettings() {
  const W = cols(), H = rows(), v = S.set || { sel: 0, top: 0, rows: [] }; const L = [header()];
  L.push(`${C.d}${cut('Réglages T3 · Entrée modifier · d défaut · r recharger · Tab menu', W)}${C.r}`);
  L.push(`${C.d}${'─'.repeat(W)}${C.r}`);
  const bodyH = H - 5;
  if (v.sel < v.top) v.top = v.sel; if (v.sel >= v.top + bodyH) v.top = v.sel - bodyH + 1;
  const rows = v.rows || [];
  if (!rows.length) L.push(` ${C.d}${v.err || 'aucun réglage'}${C.r}`);
  for (let i = v.top; i < Math.min(rows.length, v.top + bodyH); i++) {
    const r = rows[i];
    const row = ` ${i === v.sel ? '▸' : ' '} ${pad(cut(r.label, 44), 44)} ${r.source === 'default' ? C.d : C.gr}${cut(String(r.display), Math.max(8, W - 50))}${C.r}`;
    L.push(i === v.sel ? `${C.i}${strip(row)}${C.r}` : row);
  }
  while (L.length < H - 2) L.push('');
  L.push(S.msg && Date.now() - S.msgT < 8000 ? ` ${S.msg}` : '');
  L.push(footerLine(['↑↓ choisir', 'Entrée modifier', 'd défaut', 'r recharger', 'Tab menu'], ['Entrée', 'd', 'Tab']));
  return L;
}
function reloadSettings() { if (!S.set) return; S.set.rows = SET.list(setOpts()); S.set.sel = Math.min(S.set.sel, Math.max(0, S.set.rows.length - 1)); }
function editSetting(row) {
  const entry = SET.findEntry(row.key); if (!entry) return;
  if (entry.type === 'bool') {
    const next = row.value === true ? 'false' : 'true';
    try { SET.set(row.key, next, setOpts()); reloadSettings(); note(`${C.gr}${row.key} = ${next}${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
    draw(); return;
  }
  if (entry.type === 'enum') {
    S.pickerBack = 'settings';
    S.picker = { title: row.label, sel: Math.max(0, (entry.values || []).indexOf(row.value)), top: 0, items: entry.values.map(v => ({ label: v, hint: v === entry.def ? 'défaut' : '' })),
      onPick: it => { try { SET.set(row.key, it.label, setOpts()); } catch (e) { note(`${C.re}${cut(e.message, 120)}${C.r}`); } S.mode = 'settings'; S.pickerBack = null; reloadSettings(); draw(); },
      onCancel: () => { S.mode = 'settings'; S.pickerBack = null; draw(); } };
    S.mode = 'picker'; draw(); return;
  }
  if (entry.type === 'bindings') {
    prompt('Raccourci (touche commande) :', '', v => {
      const [key, command, ...when] = v.trim().split(/\s+/);
      S.mode = 'settings';
      if (!key || !command) { note('attendu : touche commande'); draw(); return; }
      try { SET.appendBinding({ key, command, ...(when.length ? { when: when.join(' ') } : {}) }, setOpts()); reloadSettings(); note(`${C.gr}raccourci ajouté${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
      draw();
    });
    return;
  }
  const init = row.value == null ? '' : (typeof row.value === 'object' && row.value.instanceId ? `${row.value.instanceId} ${row.value.model}` : String(row.value === '—' ? '' : row.value));
  prompt(`${row.key} :`, init, v => {
    S.mode = 'settings';
    try { SET.set(row.key, v, setOpts()); reloadSettings(); note(`${C.gr}${row.key} enregistré${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); }
    draw();
  });
}
function onSettingsKey(k, raw) {
  const v = S.set; const key = k === 'char' ? raw : k; const row = (v.rows || [])[v.sel];
  switch (key) {
    case 'tab': case 'esc': case 'q': S.mode = 'list'; refresh(); break;
    case 'up': case 'k': v.sel = Math.max(0, v.sel - 1); break;
    case 'down': case 'j': v.sel = Math.min((v.rows || []).length - 1, v.sel + 1); break;
    case 'r': case 'f5': reloadSettings(); note('Rafraîchi.'); break;
    case 'enter': case 'l': if (row) return editSetting(row); break;
    case 'd': if (!row) break; return ask(`Revenir au défaut pour « ${row.key} » ?`, 'Entrée/y = oui', () => { try { SET.reset(row.key, setOpts()); reloadSettings(); note(`${C.gr}${row.key} : défaut${C.r}`); } catch (e) { note(`${C.re}${cut(e.message, 140)}${C.r}`); } S.mode = 'settings'; draw(); });
    default: break;
  }
  draw();
}
function settingsCli(rest) {
  const opts = setOpts(); let project = null; const args = [];
  for (let i = 0; i < rest.length; i++) { if (rest[i] === '--project') project = rest[++i]; else args.push(rest[i]); }
  const sub = args[0] || 'list';
  try {
    if (sub === 'list') { for (const r of SET.list({ ...opts, project })) console.log(`${r.key}\t${r.display}\t${r.source}\t${r.label}`); return 0; }
    if (sub === 'get') { if (!args[1]) { console.error('usage: t3tui settings get KEY'); return 2; } const g = SET.get(args[1], { ...opts, project }); console.log(`${g.display}\t${g.source}`); return 0; }
    if (sub === 'set') { if (args.length < 3) { console.error('usage: t3tui settings set KEY VALUE'); return 2; } const s = SET.set(args[1], args.slice(2).join(' '), { ...opts, project }); console.log(`${s.key}=${s.display}`); return 0; }
    if (sub === 'reset') { if (!args[1]) { console.error('usage: t3tui settings reset KEY'); return 2; } const s = SET.reset(args[1], { ...opts, project }); console.log(`${s.key}=${s.display}\tdefault`); return 0; }
  } catch (e) { console.error(e.message); return 1; }
  console.error('usage: t3tui settings list|get KEY|set KEY VALUE|reset KEY [--project ID]'); return 2;
}
function onKey(k, raw) {
  if (S.help) { S.help = false; draw(); return; }
  if (S.confirm) { const c = S.confirm; S.confirm = null; const yes = c.strict ? (raw === 'y' || raw === 'Y') : (k === 'enter' || raw === 'y' || raw === 'Y' || raw === 'o' || raw === 'O'); if (yes) c.onYes(); else { note('Annulé.'); draw(); } return; }
  if (S.mode === 'hsearch') { const inp = S.input;
    if (k === 'esc' || k === 'tab') { S.h.filter = ''; S.mode = 'hermes'; S.input = null; draw(); return; }
    if (k === 'enter') { S.mode = 'hermes'; S.input = null; draw(); return; }
    editKey(inp, k, raw); S.h.filter = inp.text; S.h.sel = 0; draw(); return; }
  if (S.mode === 'hermes') return onHermesKey(k, raw);
  if (S.mode === 'prov') return onProvKey(k, raw);
  if (S.mode === 'jobs') return onJobsKey(k, raw);
  if (S.mode === 'settings') return onSettingsKey(k, raw);
  if (S.mode === 'prompt' || S.mode === 'search') {
    const inp = S.input;
    if (k === 'esc' || k === 'tab') { if (S.mode === 'search') S.filter = ''; S.mode = S.mode === 'search' ? 'list' : S.prevMode === 'chat' && S.chat ? 'chat' : S.prevMode === 'prov' ? 'prov' : S.prevMode === 'settings' ? 'settings' : 'list'; S.input = null; draw(); return; }
    if (k === 'enter') { const back = S.mode === 'prompt' && S.prevMode === 'settings' ? 'settings' : S.mode === 'prompt' && S.prevMode === 'prov' ? 'prov' : 'list'; S.mode = back; const v = inp.text; S.input = null; if (inp.onOk) inp.onOk(v); draw(); return; }
    if (k === 'C-j') return; editKey(inp, k, raw); if (S.mode === 'search') { S.filter = inp.text; S.sel = 0; } draw(); return;
  }
  if (S.mode === 'picker') {
    const p = S.picker;
    if (k === 'esc' || k === 'tab' || raw === 'q') { if (p.onCancel) p.onCancel(); else { S.mode = S.pickerBack || 'list'; S.pickerBack = null; draw(); } return; }
    if (k === 'up' || raw === 'k') p.sel = Math.max(0, p.sel - 1);
    else if (k === 'down' || raw === 'j') p.sel = Math.min(p.items.length - 1, p.sel + 1);
    else if (k === 'enter') return p.onPick(p.items[p.sel]);
    else if (p.onKey && p.onKey(raw, k, p.items[p.sel])) { draw(); return; }
    else if (p.numbers && /^[1-9]$/.test(raw || '') && Number(raw) <= p.items.length) return p.onPick(p.items[Number(raw) - 1]);
    draw(); return;
  }
  if (S.mode === 'form') {
    const f = S.form;
    if (k === 'esc' || k === 'tab') { S.mode = 'list'; draw(); return; }
    if (k === 'btab' || k === 'up' || k === 'down') { f.field = f.field === 'msg' ? 'title' : 'msg'; draw(); return; }
    if (k === 'left' || k === 'right') { if (f.provs.length > 1) { const i = f.provs.findIndex(p => p.id === f.prov.id); f.prov = f.provs[(i + (k === 'left' ? -1 : 1) + f.provs.length) % f.provs.length]; f.model = modelFor(f.kind, f.prov); if (f.native && !nativeSpec(f.prov.id, {})) f.native = false; } draw(); return; }
    if (k === 'C-p') return pickProject();
    if (k === 'C-t') { if (f.prov && nativeSpec(f.prov.id, {}) && !['cterm', 'term'].includes(f.kind)) f.native = !f.native; else note('Pas de terminal natif pour ce choix.'); draw(); return; }
    if (k === 'enter') { if (f.field === 'title' && f.kind !== 'term') { f.field = 'msg'; draw(); return; } launchForm(); return; }
    editKey(f.field === 'msg' ? f.msg : f.title, f.field === 'title' && k === 'C-j' ? 'none' : k, raw); draw(); return;
  }
  if (S.mode === 'chat') {
    const c = S.chat;
    const sl = slashState(c);
    if (k === 'tab') return closeChat();
    if (k === 'esc') { if (c.input.text) { c.input.text = ''; draw(); } else { note('Tab = retour au menu.'); draw(); } return; }
    if (sl && (k === 'up' || k === 'down')) { sl.sel = Math.max(0, Math.min(sl.items.length - 1, sl.sel + (k === 'up' ? -1 : 1))); draw(); return; }
    if (sl && k === 'enter' && sl.items[sl.sel]) { const x = sl.items[sl.sel];
      if (x.kind === 'term') { if (nativeCapable(c.t) && nativeSpec(c.t.prov, {})) { const t = c.t; c.input.text = ''; c.slash = null; closeChat(); return openNative(t, { autoType: x.ins, takeover: true }); } note(`${C.ma}${x.ins} n’existe qu’en terminal interactif (pas de terminal natif pour ce fournisseur).${C.r}`); draw(); return; }
      if (x.hint && c.input.text.trim() === x.ins.slice(0, c.input.text.trim().length) && !c.input.text.includes(' ')) { c.input.text = x.ins + ' '; draw(); return; }
      c.input.text = c.input.text.includes(' ') ? c.input.text : x.ins; return sendChat(); }
    if (k === 'enter') return sendChat();
    if (k === 'pgup') { c.scroll += Math.max(1, rows() - 10); draw(); return; }
    if (k === 'pgdn') { c.scroll = Math.max(0, c.scroll - Math.max(1, rows() - 10)); draw(); return; }
    if (k === 'up' && !c.input.text) { c.scroll += 3; draw(); return; }
    if (k === 'down' && !c.input.text) { c.scroll = Math.max(0, c.scroll - 3); draw(); return; }
    if (k === 'C-t') { const t = c.t; if (!nativeCapable(t) || !nativeSpec(t.prov, {})) { note('Pas de terminal natif pour ce fournisseur.'); draw(); return; } closeChat(); return openNative(t, { takeover: true }); }
    if (k === 'C-x') return ask('Arrêter le tour en cours ?', 'Entrée/y = oui', () => stopThread(c.t));
    if (k === 'C-o') return linkThread(c.t), draw();
    if (k === 'C-c') { if (c.input.text) { c.input.text = ''; draw(); return; } note('Tab = retour au menu.'); draw(); return; }
    editKey(c.input, k, raw); if (slashState(c)) ensureSlash(c); draw(); return;
  }
  // list
  if (raw !== 'q') S.qq = 0;
  const n = items().length;
  switch (k === 'char' ? raw : k) {
    case 'up': case 'k': S.sel = Math.max(0, S.sel - 1); break;
    case 'down': case 'j': S.sel = Math.min(n - 1, S.sel + 1); break;
    case 'pgup': S.sel = Math.max(0, S.sel - (rows() - 5)); break;
    case 'pgdn': S.sel = Math.min(n - 1, S.sel + (rows() - 5)); break;
    case 'home': case 'g': S.sel = 0; break;
    case 'end': case 'G': S.sel = Math.max(0, n - 1); break;
    case 'enter': case 'l': return nativeMode() ? openNative(cur()) : openChat(cur());
    case 'n': return startNew();
    case 'r': return renameCur();
    case 'a': return autoTitleCur();
    case 'x': return archiveCur();
    case 'D': return deleteCur();
    case 'u': return unarchiveCur();
    case 's': return stopThread(cur());
    case 'o': linkThread(cur()); break;
    case 'p': { const ps = loadProjects(); S.picker = { title: 'Filtrer par projet', sel: 0, top: 0, items: [{ label: 'Tous les projets', hint: '' }, ...ps.map(p => ({ label: p.title, hint: (p.root || '').replace(HOME, '~'), p }))],
        onPick: it => { S.proj = it.p || null; S.sel = 0; S.top = 0; S.mode = 'list'; draw(); } }; S.mode = 'picker'; break; }
    case 'A': S.archived = !S.archived; S.sel = 0; S.top = 0; refresh(); break;
    case '/': S.input = { label: '/', text: S.filter }; S.mode = 'search'; break;
    case 'tab': return reopenLast();
    case 'v': return openChat(cur());
    case 'V': S.focus = S.focus === 'hidden' ? 'list' : 'hidden'; break;
    case 'H': return openHermes();
    case 'P': return openProviders();
    case 'O': return openSettings();
    case 'J': return openJobs();
    case 'f5': case 'C-r': case 'R': refresh(); loadProviders().then(draw); note('Rafraîchi.'); break;
    case '?': S.help = true; break;
    case 'esc': if (S.filter) { S.filter = ''; } break;
    case 'q': if (S.qq && Date.now() - S.qq < 1500) return quit(); S.qq = Date.now(); note('Encore q pour quitter vers le shell (les sessions continuent dans T3).'); break;
    case 'C-c': case 'C-d': S.qq = Date.now(); note('q q pour quitter.'); break;
  }
  draw();
}
function parseKeys(buf) {
  const s = UTF8.write(buf); const res = []; let i = 0;
  while (i < s.length) {
    if (S.pasting) { const end = s.indexOf('\x1b[201~', i); const chunk = end < 0 ? s.slice(i) : s.slice(i, end);
      for (const ch of chunk.replace(/\r\n?/g, '\n')) res.push(ch === '\n' ? ['paste-nl'] : ['char', ch]);
      if (end < 0) break; S.pasting = false; i = end + 6; continue; }
    const rest = s.slice(i);
    if (rest.startsWith('\x1b[200~')) { S.pasting = true; i += 6; continue; }
    const seqs = [['\x1b[A', 'up'], ['\x1b[B', 'down'], ['\x1b[C', 'right'], ['\x1b[D', 'left'], ['\x1bOA', 'up'], ['\x1bOB', 'down'], ['\x1bOC', 'right'], ['\x1bOD', 'left'], ['\x1b[5~', 'pgup'], ['\x1b[6~', 'pgdn'], ['\x1b[H', 'home'], ['\x1b[F', 'end'], ['\x1b[1~', 'home'], ['\x1b[4~', 'end'], ['\x1b[15~', 'f5'], ['\x1b[Z', 'btab'], ['\x1b[3~', 'backspace'], ['\x1bOP', 'f1'], ['\x1b\r', 'C-j']];
    const m = seqs.find(([q]) => rest.startsWith(q));
    if (m) { res.push([m[1]]); i += m[0].length; continue; }
    if (rest.startsWith('\x1b[') || rest.startsWith('\x1bO')) { const mm = rest.match(/^\x1b[\[O][0-9;?]*[A-Za-z~]/); i += mm ? mm[0].length : 2; continue; }
    const ch = String.fromCodePoint(rest.codePointAt(0)); i += ch.length; const c = ch.codePointAt(0);
    if (ch === '\x1b') res.push(['esc']); else if (ch === '\r') res.push(['enter']); else if (ch === '\n') res.push(['C-j']); else if (ch === '\t') res.push(['tab']);
    else if (c === 127 || c === 8) res.push(['backspace']); else if (c < 32) res.push(['C-' + String.fromCharCode(c + 96)]); else res.push(['char', ch]);
  }
  return res;
}

// ───────────────────────── lifecycle ─────────────────────────
const STARTED = Date.now();
const AUTO = process.env.T3TUI_AUTO === '1'; // lancé automatiquement par le hook du Terminal local (pas à la main)
const INJECT_PY = 'import os,sys,fcntl,termios\nfd=os.open("/dev/tty",os.O_RDWR)\nfor b in sys.stdin.buffer.read(): fcntl.ioctl(fd,termios.TIOCSTI,bytes([b]))\n';
// Un script (osascript « do script », agent) a tapé une commande dans ce Terminal : on rend le terminal au shell et on lui rejoue la frappe.
function handBackToShell(d) {
  if (quitting) return; quitting = true; clearInterval(refreshTimer); if (S.chat) clearTimeout(S.chat.timer); restore();
  try { process.stdin.pause(); spawnSync('python3', ['-c', INJECT_PY], { input: Buffer.from(d), stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 }); } catch {}
  process.exit(0);
}
function onData(d) {
  const age = Date.now() - STARTED;
  if (AUTO && (age < 400 || (age < 20000 && S.mode === 'list' && !S.picker && !S.form && !S.help && d.length >= 6 && /[\r\n]/.test(Buffer.from(d).toString('latin1'))))) return handBackToShell(d);
  if (age < 400) return; /* ignore la frappe anticipée (lancement manuel) */
  for (const [k, raw] of parseKeys(d)) { try { onKey(k, raw); } catch (e) { note(`${C.re}${String(e.message).slice(0, 150)}${C.r}`); draw(); } } }
let streamSig = '';
function streamTick() { if (S.mode !== 'chat' || !S.chat || S.confirm) return; const t = S.chat.t; if (!working(t)) { if (S.stream) { S.stream = null; streamSig = ''; } return; }
  const items = loadStream(t.id); const sig = JSON.stringify(items.map(x => [x.type, x.status, (x.text || '').length, (x.outp || '').length]));
  if (sig === streamSig && S.stream?.tid === t.id) return; streamSig = sig; S.stream = { tid: t.id, items }; S.chat.scroll = S.chat.scroll || 0; draw(); }
setInterval(streamTick, 700);
function startTimer() { clearInterval(refreshTimer); refreshTimer = setInterval(() => { if (S.confirm) return; if (S.mode === 'list') { refresh(); draw(); } else if (S.mode === 'hermes' && S.h?.sub !== 'pager') draw(); else if (S.mode === 'jobs' && !S.busy) jobsLoad(false); else if (S.mode === 'prov' && !S.busy) { provRefreshRows(); draw(); } else if (S.mode === 'chat') { try { S.act = loadActivity([S.chat.t.id]); S.todos.set(S.chat.t.id, loadTodos(S.chat.t.id)); } catch {} draw(); } }, 3000); }
let quitting = false, refreshTimer = null;
function restore() { try { out(E.bpOff + E.show + E.noalt); if (process.stdin.isTTY) process.stdin.setRawMode(false); } catch {} }
function quit(code = 0) { if (quitting) return; quitting = true; clearInterval(refreshTimer); if (S.chat) clearTimeout(S.chat.timer); restore();
  out(`${C.d}t3tui fermé — les sessions continuent dans T3. ${C.b}t3tui${C.r}${C.d} pour revenir.${C.r}\n`); process.exit(code); }

async function cli(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === '--version' || cmd === '-V' || cmd === 'version') { const i = REL.info(APPDIR); console.log(`t3tui ${VERSION} · ${i.describe} (${i.commit})`); return 0; }
  const FLEET = (ENVF.T3TUI_FLEET || CONF.fleet || (LC().fleet || []).join(' ')).split(/[\s,]+/).filter(Boolean);
  if (cmd === 'update') { const pi = rest.indexOf('--push'); if (pi >= 0) { const hs = rest.slice(pi + 1).filter(a => !a.startsWith('-')); return REL.push(APPDIR, hs.length ? hs : FLEET); } return REL.update(APPDIR, rest); }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(`t3tui ${VERSION} — sessions T3 dans le terminal
  t3tui                 menu interactif (aussi lancé au login si le hook de shell est installé)
  t3tui ls              liste des sessions
  t3tui new KIND [--project ID|PATH] [--title T] MESSAGE   KIND = claude|codex|hermes|unlock|prov:<id>
  t3tui rename ID TITRE · archive ID · unarchive ID · delete ID --yes · stop ID · autotitle ID
  t3tui providers       fournisseurs et comptes (état, 5 h / semaine, rotation)
  t3tui settings list|get KEY|set KEY VALUE|reset KEY   [--project ID]
  t3tui rotor [status|once|dry|events|simulate ACCT limited|ok MIN|clear|clear-limit|daemon]  rotation automatique
  t3tui doctor          vérifie T3, le jeton et les fournisseurs + version à jour ? (--fleet : machines de la config)
  t3tui version         version, tag et commit
  t3tui update          passe au dernier tag de release · --bundle F (hors ligne) · --push h1 h2
  t3tui jobs            plugin jobs : status | start|stop|restart|reload <unité> --yes
  t3tui --setup         crée le jeton T3 limité (orchestration + terminal) dans ~/.config/t3tui/token
Couper le lancement au login : touch ~/.config/t3tui/off  (une fois : T3TUI=0)`); return 0; }
  if (cmd === '--setup') {
    fs.mkdirSync(CFGDIR, { recursive: true, mode: 0o700 });
    const r = await t3(['auth', 'session', 'issue', '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--scope', 'terminal:read', '--scope', 'terminal:operate', '--ttl', '365d', '--label', `t3tui ${HOSTNAME} terminal manager`, '--token-only']);
    if (!r.ok || !r.out.trim()) { console.error('échec: ' + r.err.slice(0, 200)); return 1; }
    fs.writeFileSync(TOKEN_FILE, r.out.trim() + '\n', { mode: 0o600 }); fs.writeFileSync(TOKEN_FILE + '.scopes', 'orchestration:read orchestration:operate terminal:read terminal:operate\n'); console.log(`jeton écrit dans ${TOKEN_FILE} (600)`); return 0;
  }
  if (cmd === 'ls') { await loadProviders(); S.threads = loadThreads(rest.includes('--archived')) || []; for (const t of S.threads) { const st = status(t); console.log(`${st.ic} ${t.id}  ${cut(t.title, 60)}  · ${t.project} · ${provName(t.prov)} · ${ago(t.upd)}`); } for (const l of liveTerminals(true)) console.log(`◆ ${l.pid ? 'pid:' + l.pid : 'fond'}  ${cut(l.title, 60)} · ${l.tty}`); const gr = rest.includes('--all-hermes') ? gatewayConvs() : gatewayRecent(); for (const g of gr.filter(g => !g.summary)) console.log(`◈ ${g.id}  ${cut(g.title, 60)} · ${g.rt && !g.hermesProf ? (g.rlabel || g.rtype || 'rmux') : 'Hermès ' + g.profile} · ${g.source} · ${ago(g.upd)}`); { const sm = gr.find(g => g.summary); if (sm) console.log(`… ${sm.title.replace(/^[▸▾] /, '')} — t3tui ls --all-hermes`); } return 0; }
  if (cmd === 'settings') return settingsCli(rest);
  if (cmd === 'jobs') { const tg = JT(); if (!tg) { console.error('plugin jobs non configuré (docs/JOBS.md, ou T3TUI_JOBS_HOST pour une machine distante)'); return 1; }
    const [sub, name] = rest; if (!sub || sub === 'status') { const d = await MB.status(tg); if (!d.ok) { console.error(d.err); return 1; } console.log(d.head); for (const u of d.units) console.log(`${u.state === 'running' ? '●' : u.exit !== '0' ? '✗' : '✓'} ${u.name}  runs=${u.runs} fail=${u.fail} exit=${u.exit} ${u.state} il y a ${agoS(u.last)}`); return 0; }
    if (['start', 'stop', 'restart', 'reload'].includes(sub) && name) { if (GW_UNIT().test(name)) { console.error('gateway Hermès : passe par le menu J → G (simulation puis go)'); return 2; }
      if (!process.argv.includes('--yes')) { console.error(`confirmation requise : t3tui jobs ${sub} ${name} --yes`); return 2; }
      const r = await MB.unit(tg, sub, name); MB.logAction(CFGDIR, `${sub} ${name} -> ${r.ok ? 'ok' : 'fail ' + r.code} (cli)`); console.log(r.ok ? 'ok' : `échec (${r.code}) ${r.why}`); return r.ok ? 0 : 1; }
    console.error('usage : t3tui jobs [status | start|stop|restart|reload <unité> --yes]'); return 2; }
  if (cmd === 'hermes') { const d = loadHermes(true); console.log(`gateway ${d.gw.state}${d.gw.version ? ' v' + d.gw.version : ''} · ${d.gw.served} profils servis · ${d.gw.agents} agent(s)${HERMES_RO ? ' · gateway via ' + jobsCmd('gateway') : ''}`);
    if (d.homes.length > 1) console.log('installations : ' + d.homes.map(h => `${h.label} ${h.alive ? '●' : '○'} ${h.served} servis`).join(' · '));
    for (const p of d.profiles) console.log(`${p.served || p.own ? '●' : '○'}${p.own ? 'g' : ' '}${p.name.padEnd(28)} ${p.model.padEnd(30)} cron ${p.cron.length}${p.kanOpen ? ' · kanban ' + p.kanOpen : ''}`); return 0; }
  if (cmd === 'rotor') {
    const sub = rest[0] || 'status'; const tz = LC().timezone; const log = m => console.log(`${new Date().toLocaleTimeString('fr-FR', tz ? { timeZone: tz } : {})} ${m}`);
    if (sub === 'daemon') { await ROT.daemon(); return 0; }
    if (sub === 'once' || sub === 'dry') { const r = await ROT.tick({ dry: sub === 'dry', log }); if (r.skipped) console.log('rotation inactive : ' + r.skipped); else if (!r.actions.length) console.log(`rien à faire (santé ${r.health})`); return 0; }
    if (sub === 'simulate') { const [acct, state = 'limited', min = 15] = rest.slice(1); if (!acct || !/^(limited|ok)$/.test(state)) { console.error('usage: t3tui rotor simulate ACCOUNT limited|ok [MINUTES]'); return 2; } ROT.simulate(acct, state, min); console.log(`simulation : ${acct} ${state} pendant ${min} min`); return 0; }
    if (sub === 'clear') { ROT.clearSim(rest[1]); console.log('simulations effacées'); return 0; }
    if (sub === 'move') { if (!rest[1] || !rest[2]) { console.log('usage: t3tui rotor move THREAD PROVIDER'); return 2; } await ROT.moveThread(rest[1], rest[2]); console.log(`${rest[1]} -> ${rest[2]}`); return 0; }
    if (sub === 'clear-limit') { ROT.clearLimit(rest[1]); console.log('limites mémorisées effacées'); return 0; }
    if (sub === 'events') { for (const e of ROT.eventsFor(rest[1] || null, Number(rest[2] || 20)).reverse()) console.log(`${e.ts} ${e.kind} ${e.thread} ${e.from} -> ${e.to || '-'} · ${e.reason || ''}${e.resent ? ' · renvoyé' : ''}`); return 0; }
    const rot = ROT.loadRotation(); const h = ROT.health(rest.includes('--fresh'), rot); const st = ROT.loadState();
    console.log(`rotation ${rot.missing ? 'non configurée' : rot.enabled ? 'active' : 'coupée'} · santé ${h.ok ? (h.stale && h.ageSec ? `PÉRIMÉE (dernier relevé il y a ${ROT.ageLabel(h.ageSec)})` : 'ok') : h.error || '?'}${h.ok ? '' : h.stale ? ' (ancienne)' : ''}`);
    if (h.ok && h.stale) console.log(`  ⚠ le relevé du proxy de comptes n’est plus mis à jour : 5 h / semaine inconnus (ce n’est PAS une connexion expirée). ${LC().healthHostDefault || rot.health?.host || 'L’hôte du proxy'} doit être débloqué (voir t3tui doctor).`);
    for (const px of await ROT.proxyProbe()) if (!px.up) console.log(`  ✗ proxy de comptes ${px.origin} injoignable (${px.err}) — les comptes ${px.providers.join(', ')} ne peuvent pas répondre tant qu’il est arrêté`);
    const tzOpt = LC().timezone ? { timeZone: LC().timezone } : {};
    for (const [i, c] of (rot.chain || []).entries()) { const a = ROT.acctStatus(c.account, h, st, rot); console.log(`${i === 0 ? '★' : i + 1} ${c.provider.padEnd(14)} ${String(c.account).padEnd(6)} ${a.ok ? 'ok ' : 'NON'} ${a.why}${a.until ? ' · reset ' + new Date(a.until * 1000).toLocaleString('fr-FR', tzOpt) : ''}${c.provider !== 'claudeAgent' && ROT.denyReason(c.account, rot) ? ' [exclu]' : ''}${c.provider === 'claudeAgent' ? ' (connexion locale de ce Mac)' : ''}`); }
    try { const TR = await import('./lib/term-rescue.mjs'); const ls = TR.loginStatus(); console.log(`connexion locale Claude : ${ls.claude || 'AUCUNE (claude auth login nécessaire)'} · Codex : ${ls.codex || 'inconnu'} (un seul compte ChatGPT, rien à basculer)`); const tw = Object.entries(st.term || {}); if (tw.length) console.log(`terminaux suivis : ${tw.map(([k, v]) => `${k.split(':')[0]} ${v.state}${v.until ? ' jusqu’à ' + new Date(v.until * 1000).toLocaleTimeString('fr-FR', tzOpt) : ''}`).join(', ')}`); } catch {}
    const mv = Object.entries(st.moved || {}); if (mv.length) console.log(`${mv.length} session(s) basculée(s) : ${mv.map(([t, m]) => `${t.slice(0, 16)} ${m.orig}→${m.to}`).join(', ')}`);
    return 0;
  }
  if (cmd === 'providers') { await loadProviders(); for (const r of provRows()) console.log(`${r.ci === 0 ? '★' : r.ci > 0 ? r.ci + 1 : ' '} ${r.id.padEnd(16)} ${r.driver.padEnd(12)} ${r.state}${r.usage ? ' · ' + r.usage : ''}${r.deny ? ' [' + r.deny + ']' : ''}`); return 0; }
  if (cmd === 'doctor') {
    const ok = (b, m) => console.log(`${b ? '✓' : '✗'} ${m}`);
    { const i = REL.info(APPDIR); console.log(`t3tui ${VERSION} · ${i.describe} (${i.commit}) · ${HOSTNAME}`);
      const origin = (spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: APPDIR, encoding: 'utf8' }).stdout || '').trim();
      const srcOf = url => /github\.com/i.test(url) ? 'GitHub' : /\.bundle$|^\/|^file:/.test(url) ? 'bundle local' : (url || 'origin');
      const lr = spawnSync('git', ['ls-remote', '--tags', 'origin'], { cwd: APPDIR, encoding: 'utf8', timeout: 8000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false' } });
      let ref = '', src = '';
      if (lr.status === 0) { ref = REL.newest((lr.stdout || '').split('\n').map(l => l.split('refs/tags/')[1] || '').map(t => t.replace(/\^\{\}$/, ''))); src = srcOf(origin); }
      if (!ref) { const lt = spawnSync('git', ['tag', '-l', 'v*'], { cwd: APPDIR, encoding: 'utf8' }); ref = REL.newest((lt.stdout || '').split('\n')); src = 'dernière release reçue'; }
      const atRef = ref && spawnSync('git', ['merge-base', '--is-ancestor', ref, 'HEAD'], { cwd: APPDIR }).status === 0;
      ok(!!atRef && !i.dirty, ref ? (atRef ? `version à jour (${ref}, ${src})` : `EN RETARD : ${ref} disponible (${src}) → t3tui update${src === 'GitHub' ? '' : ' (ou depuis une machine qui a le dépôt : t3tui update --push <machine>)'}`) : 'aucun tag de release');
      if (i.dirty) ok(false, 'modifications locales non commitées dans ' + APPDIR);
      if (rest.includes('--fleet')) REL.fleet(APPDIR, FLEET); }
    ok(fs.existsSync(DB), `base T3 ${DB}`); ok(!!token(), `jeton ${TOKEN_FILE}`);
    try { await loadProviders(); ok(PROVIDERS.length > 0, `RPC T3 OK, ${PROVIDERS.length} fournisseurs`); } catch (e) { ok(false, 'RPC T3: ' + e.message); }
    { const hh = ROT.health(true); if (hh.ok) ok(!hh.stale, `relevé des comptes Claude (${ROT.loadRotation().health?.host || 'local'}) ${hh.stale ? `PÉRIMÉ depuis ${ROT.ageLabel(hh.ageSec)} — le poller du proxy est bloqué` : 'à jour'}`); else if (!ROT.loadRotation().missing) ok(false, `relevé des comptes : ${hh.error}`);
      for (const px of await ROT.proxyProbe()) ok(px.up, `proxy de comptes ${px.origin} ${px.up ? 'répond' : `INJOIGNABLE (${px.err}) → ${px.providers.length} compte(s) Claude hors service`}`); }
    for (const k of ['claude', 'codex', 'hermes', ...(LC().localModelProviderId ? ['unlock'] : [])]) { const p = defaultProvider(k); ok(!!p, `${k}: ${p ? `${p.id} · ${modelFor(k, p)}` : 'absent'}`); }
    return 0;
  }
  const simple = { rename: id => ({ type: 'thread.metadata.update', threadId: id, title: rest.slice(1).join(' ') }), archive: id => ({ type: 'thread.archive', threadId: id }), unarchive: id => ({ type: 'thread.unarchive', threadId: id }), stop: id => ({ type: 'thread.stop', threadId: id, reason: 'cli' }), autotitle: id => ({ type: 'thread.metadata.update', threadId: id, regenerateTitle: true }), delete: id => ({ type: 'thread.delete', threadId: id }) };
  if (simple[cmd]) { const id = rest[0]; if (!id) { console.error('ID manquant'); return 2; } if (cmd === 'delete' && !rest.includes('--yes')) { console.error('ajoute --yes pour supprimer définitivement'); return 2; } if (cmd === 'rename' && !rest[1]) { console.error('titre manquant'); return 2; }
    try { await dispatch(simple[cmd](id)); console.log('ok'); return 0; } catch (e) { console.error(e.message); return 1; } }
  if (cmd === 'new' && rest[0] === 'term') { await loadProviders(); const pj = loadProjects(); const p = pj.find(x => x.id === CONF.lastProject) || (LC().preferredProject && pj.find(x => x.title.toLowerCase().includes(String(LC().preferredProject).toLowerCase()))) || pj[0];
    const prov = defaultProvider('claude') || PROVIDERS.find(x => x.enabled && x.models?.length); const threadId = 'mcp:' + crypto.randomUUID(); const title = `⌨ ${rest.slice(1).join(' ') || p.title}`;
    try { await dispatch({ type: 'thread.create', threadId, projectId: p.id, title, modelSelection: { instanceId: prov.id, model: modelFor('claude', prov) || prov.models[0].slug }, runtimeMode: SET.defaultRuntimeMode(setOpts()), interactionMode: 'default', branch: null, worktreePath: null, createdBy: 'user', creationSource: 'web' });
      TERMS.add(threadId); saveTerms(); console.log(threadId); return 0; } catch (e) { console.error(e.message); return 1; } }
  if (cmd === 'new') {
    await loadProviders(); const kind = rest[0]; const a = rest.slice(1); let proj = null, title = null; const msg = [];
    for (let i = 0; i < a.length; i++) { if (a[i] === '--project') proj = a[++i]; else if (a[i] === '--title') title = a[++i]; else msg.push(a[i]); }
    const p = defaultProvider(kind); if (!p) { console.error(`fournisseur ${kind} absent`); return 1; }
    const args = ['thread', 'start', '--json', '--provider', p.id, '--model', modelFor(kind, p)]; if (title) args.push('--title', title); else args.push('--generate-title');
    args.push(proj || defaultProject()?.id || '.', '-'); const r = await t3(args, msg.join(' ') || 'Bonjour', 60000); process.stdout.write(r.out || r.err + '\n'); return r.ok ? 0 : 1;
  }
  return null;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length) { const rc = await cli(argv); if (rc !== null) process.exit(rc); console.error(`commande inconnue: ${argv[0]} (t3tui --help)`); process.exit(2); }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error('t3tui: il faut un terminal interactif (t3tui ls sinon)'); process.exit(1); }
  if (!fs.existsSync(DB)) { console.error(`t3tui: T3 n’est pas installé ici (${DB})`); process.exit(1); }
  try { PROVIDERS = JSON.parse(fs.readFileSync(path.join(CFGDIR, 'providers-cache.json'), 'utf8')); } catch {}
  out(E.alt + E.hide + E.bpOn + E.clear);
  process.stdin.setRawMode(true); process.stdin.resume();
  process.stdin.on('data', onData);
  process.stdout.on('resize', () => { out(E.clear); draw(); });
  for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => quit(0));
  process.on('uncaughtException', e => { restore(); console.error('t3tui a planté:', e.stack || e); try { fs.appendFileSync(path.join(CFGDIR, 'crash.log'), `${new Date().toISOString()} ${e.stack || e}\n`); } catch {} process.exit(70); });
  refresh(); draw();
  if (!token()) note(`${C.ye}Jeton T3 absent : renommer/archiver/supprimer indisponibles (t3tui --setup).${C.r}`);
  loadProviders().then(draw);
  startTimer();
}
main();
