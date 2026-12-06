// rotor.mjs: auto-rotation of Claude accounts for T3 sessions (t3tui).
// Health comes from a read-only seat-proxy state file (lib/seat-health.py); nothing is proxied here.
// A session whose account hits a usage limit / auth error is moved (thread.model-selection.set) to the next healthy
// account of this machine's chain, and moved back to its original account once that one is healthy again.
// Config: ~/.config/t3tui/rotation.json (written by the installer from the machine profile). No token is read or printed.
// Accounts listed in rotation.json "deny" or in local.json rotationDeny are never chosen unless "allow" names them.
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocal } from './local-config.mjs';

const HOME = process.env.T3TUI_HOME || os.homedir();
const APPDIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const T3HOME = process.env.T3CODE_HOME || path.join(HOME, '.t3');
const DB = path.join(T3HOME, 'userdata/statev2.sqlite');
const PORT = Number(process.env.T3CODE_PORT || 3773);
export const CFGDIR = path.join(HOME, '.config/t3tui');
export const ROT_FILE = process.env.T3TUI_ROTATION_FILE || path.join(CFGDIR, 'rotation.json');
const STATE_FILE = path.join(CFGDIR, 'rotation-state.json');
export const EVENTS_FILE = path.join(CFGDIR, 'rotation-events.jsonl');
const SIM_FILE = path.join(CFGDIR, 'rotation-sim.json');
const HEALTH_FILE = path.join(CFGDIR, 'seat-health.json');
const OFF_FILE = path.join(CFGDIR, 'rotor-off');
const SQLITE = fs.existsSync('/usr/bin/sqlite3') ? '/usr/bin/sqlite3' : 'sqlite3';
const T3BIN = [path.join(HOME, '.local/bin/t3'), '/opt/homebrew/bin/t3'].find(p => fs.existsSync(p)) || 't3';
const PY = ['/usr/bin/python3', '/opt/homebrew/bin/python3'].find(p => fs.existsSync(p)) || 'python3';

export const NUDGE = process.env.T3TUI_NUDGE || "Le token est revenu. Reprends le Dynamic Workflow en cours là où tu t'es arrêté et continue jusqu'au bout.";
const GATEWAY_ERR = /ECONNRESET|ECONNREFUSED|Connection dropped|ANTHROPIC_BASE_URL|gateway|socket hang up/i;
const LIMIT_CLASSES = /usage_limit|rate_limit|quota|overloaded|auth|unauthori|forbidden|expired|login/i;
function denyTables(rot) {
  const fromFile = rot?.deny && typeof rot.deny === 'object' ? rot.deny : null;
  if (fromFile && Object.keys(fromFile).length) return fromFile;
  return loadLocal().rotationDeny || {};
}

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 }); const t = `${f}.tmp${process.pid}`; fs.writeFileSync(t, JSON.stringify(o, null, 2)); fs.renameSync(t, f); };
function sql(q) {
  try { const o = execFileSync(SQLITE, ['-readonly', '-json', '-cmd', '.timeout 1500', DB, q], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }); return o.trim() ? JSON.parse(o) : []; } catch { return null; }
}
const esc = s => String(s).replace(/'/g, "''");

function rotationPath() {
  return process.env.T3TUI_ROTATION_FILE || path.join(process.env.T3TUI_CONFIG_DIR || CFGDIR, 'rotation.json');
}
export function loadRotation() {
  const r = readJson(rotationPath(), null);
  const lc = loadLocal();
  const base = { enabled: false, chain: [], allow: [], adoptOthers: true, resend: true, proactiveHours: 6, health: { via: 'local', host: lc.healthHostDefault || '' }, deny: lc.rotationDeny || {} };
  if (!r) return { ...base, missing: true };
  const out = { ...base, enabled: true, ...r, deny: (r.deny && Object.keys(r.deny).length) ? r.deny : (lc.rotationDeny || {}) };
  if (Array.isArray(out.chain) && out.chain.some(c => c.provider === 'claudeAgent')) {   // local login: live account (email only)
    const la = liveLocalAccount(); if (la) out.chain = out.chain.map(c => c.provider === 'claudeAgent' ? { ...c, account: la } : c);
  }
  return out;
}
export function saveRotation(r) { const o = { ...r }; delete o.missing; writeJson(rotationPath(), o); }
export function denyReason(acct, rot = loadRotation()) {
  if (!acct || acct === 'auto' || (rot.allow || []).includes(acct)) return null;
  for (const [k, l] of Object.entries(denyTables(rot))) if (Array.isArray(l) && l.includes(acct)) return k;
  return null;
}
// provider instance -> account short name (chain entry, or the first capture of accountIdPattern)
export function accountOf(provId, rot = loadRotation()) {
  const e = (rot.chain || []).find(c => c.provider === provId); if (e) return e.account;
  const pat = rot.accountIdPattern || loadLocal().accountIdPattern;
  if (pat) { try { const m = new RegExp(pat).exec(provId || ''); if (m?.[1]) return m[1]; } catch {} }
  if (provId === 'claudeAgent') return liveLocalAccount() || rot.localAccount || null;
  return null;
}
// The built-in claudeAgent instance uses this Mac's own claude.ai login (keychain). Its account changes when someone runs
// `claude auth login`, so read it live (email only; no token is read) instead of trusting rotation.json "localAccount".
let _la = { t: 0, v: null };
export function liveLocalAccount() {
  if (process.env.T3TUI_LOCAL_ACCOUNT) return process.env.T3TUI_LOCAL_ACCOUNT;
  if (Date.now() - _la.t < 300000) return _la.v;
  let v = null;
  try {
    const bin = [path.join(HOME, '.local/bin/claude'), '/opt/homebrew/bin/claude'].find(p => fs.existsSync(p)) || 'claude';
    const j = JSON.parse(execFileSync(bin, ['auth', 'status', '--json'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }));
    if (j.loggedIn && j.email) v = String(j.email).split('@')[0].toLowerCase(); else v = null;
  } catch {}
  _la = { t: Date.now(), v };
  return v;
}

// ── health ──
// The proxy snapshot (state.json) is only as fresh as the proxy's poller. If its own timestamp is older than 30 min the
// readings are not "expired logins": they are unknown (typically the proxy host is stuck, e.g. on a locked keychain).
export const STALE_SECONDS = 1800;
function markStale(h) {
  if (h?.ok && Number(h.updated_at) > 0) { const age = Date.now() / 1000 - Number(h.updated_at); h.ageSec = Math.round(age); h.stale = age > STALE_SECONDS; }
  return h;
}
export function ageLabel(sec) { if (!(sec > 0)) return ''; return sec < 5400 ? `${Math.round(sec / 60)} min` : sec < 172800 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 86400)} j`; }
// Seat-proxy endpoints used by the provider instances (ANTHROPIC_BASE_URL in their --settings file). Any HTTP answer = up.
export async function proxyProbe(timeoutMs = 2500) {
  const set = readJson(path.join(T3HOME, 'userdata/settings.json'), {}); const origins = new Map();
  for (const [id, v] of Object.entries(set.providerInstances || {})) {
    const m = String(v?.config?.launchArgs || '').match(/--settings\s+("[^"]+"|'[^']+'|\S+)/); if (!m) continue;
    const env = readJson(m[1].replace(/^["']|["']$/g, '').replace(/^~/, HOME), {}).env || {};
    try { const u = new URL(env.ANTHROPIC_BASE_URL || ''); if (u.hostname) { const o = u.origin; (origins.get(o) || origins.set(o, []).get(o)).push(id); } } catch {}
  }
  const res = [];
  for (const [origin, ids] of origins) {
    let up = false, err = '';
    try { await fetch(origin + '/', { signal: AbortSignal.timeout(timeoutMs) }); up = true; } catch (e) { err = String(e.cause?.code || e.name || e.message).slice(0, 40); }
    res.push({ origin, up, err, providers: ids });
  }
  return res;
}
export function health(force = false, rot = loadRotation()) {
  if (rot.missing) return { ok: false, error: 'rotation non configurée sur cette machine', fetchedAt: Date.now() };
  const via = rot.health?.via || 'local';
  if (via !== 'local' && !rot.health?.host) return { ok: false, error: 'hôte de santé non configuré', fetchedAt: Date.now() };
  const cached = readJson(HEALTH_FILE, null);
  if (!force && cached && Date.now() - (cached.fetchedAt || 0) < 60000) return markStale(cached);
  let out = null;
  try {
    const helper = path.join(APPDIR, 'lib/seat-health.py');
    const src = fs.readFileSync(helper);
    const txt = via === 'local'
      ? execFileSync(PY, ['-'], { input: src, encoding: 'utf8', timeout: 8000 })
      : execFileSync('/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', ...(rot.health?.identity ? ['-o', 'IdentitiesOnly=yes', '-i', rot.health.identity.replace(/^~/, HOME)] : []), rot.health.host, '/usr/bin/python3', '-'], { input: src, encoding: 'utf8', timeout: 12000, stdio: ['pipe', 'pipe', 'ignore'] });
    out = JSON.parse(txt);
  } catch (e) { out = { ok: false, error: String(e.message || e).split('\n')[0].slice(0, 120) }; }
  out.fetchedAt = Date.now();
  markStale(out);
  if (!out.ok && cached?.ok) { cached.stale = true; cached.error = out.error; return cached; }
  try { writeJson(HEALTH_FILE, out); } catch {}
  return out;
}
let _px = { t: 0, v: [] };
export async function proxyProbeCached() { if (Date.now() - _px.t > 30000) _px = { t: Date.now(), v: await proxyProbe().catch(() => []) }; return _px.v; }
export function sims() { const s = readJson(SIM_FILE, {}); const now = Date.now() / 1000; for (const k of Object.keys(s)) if ((s[k].until || 0) < now) delete s[k]; return s; }
export function simulate(acct, state, minutes = 15) { const s = sims(); s[acct] = { state, until: Date.now() / 1000 + 60 * Number(minutes) }; writeJson(SIM_FILE, s); }
export function clearSim(acct) { const s = sims(); if (acct) delete s[acct]; else for (const k of Object.keys(s)) delete s[k]; writeJson(SIM_FILE, s); }
export function loadState() { return readJson(STATE_FILE, { moved: {}, handled: {}, limited: {} }); }
function saveState(st) { writeJson(STATE_FILE, st); }
export function clearLimit(acct) { const st = loadState(); if (acct) delete st.limited[acct]; else st.limited = {}; saveState(st); }

// Manual account choice (/compte): the rotor leaves a pinned thread on its account (no "back" move, no proactive move).
const PINS_FILE = path.join(CFGDIR, 'rotation-pins.json');
export function loadPins() { const p = readJson(PINS_FILE, {}); const now = Date.now() / 1000; for (const k of Object.keys(p)) if ((p[k].until || 0) < now) delete p[k]; return p; }
export function pinThread(threadId, provider, hours = 24) { const p = loadPins(); p[threadId] = { to: provider, at: Date.now() / 1000, until: Date.now() / 1000 + hours * 3600 }; writeJson(PINS_FILE, p); }
export function unpinThread(threadId) { const p = loadPins(); delete p[threadId]; writeJson(PINS_FILE, p); }
// Forget a rotor "moved" mark for a thread that the user switched by hand (so the rotor will not move it back).
export function forgetMoved(threadId) { const st = loadState(); if (st.moved?.[threadId]) { delete st.moved[threadId]; saveState(st); } }
// -> { ok:boolean, why:string, until:epoch|null, h5, week }
export function acctStatus(acct, h = health(), st = loadState(), rot = loadRotation()) {
  const now = Date.now() / 1000;
  if (!acct) return { ok: false, why: 'inconnu', until: null };
  const sim = sims()[acct];
  if (sim?.state === 'limited') return { ok: false, why: 'limite simulée', until: sim.until };
  const lim = st.limited?.[acct];
  if (lim && lim.until > now) return { ok: false, why: lim.why || 'limite', until: lim.until };
  if (sim?.state === 'ok') return { ok: true, why: 'ok (simulé)', until: null };
  if (acct === 'auto') return { ok: true, why: 'proxy auto', until: null };
  const a = h?.accounts?.[acct]; const thr = h?.threshold || 95;
  if (a && h?.stale) return { ok: true, unknown: true, why: `relevé périmé (${ageLabel(h.ageSec)})`, until: null, h5: a.h5, week: a.week };
  if (!a) return { ok: !h?.ok, why: h?.ok ? 'absent du proxy' : 'santé inconnue', until: null };
  // token_ok=false seul ne veut rien dire (jeton d'accès court, le proxy le renouvelle) : expiré seulement si le
  // proxy n'arrive plus à lire l'usage (erreur, ou dernier relevé de plus de 30 min).
  const pa = Number(a.polled_at) > 1e12 ? Number(a.polled_at) / 1000 : Number(a.polled_at); const stale = !pa || now - pa > 1800;
  if (a.token_ok === false && (a.usage_error || stale)) return { ok: false, why: a.usage_error ? 'connexion expirée (usage illisible)' : 'connexion expirée (pas de relevé depuis 30 min)', until: null, h5: a.h5, week: a.week };
  if ((a.week ?? 0) >= thr) return { ok: false, why: `hebdo ${Math.round(a.week)}%`, until: a.reset_week, h5: a.h5, week: a.week };
  if ((a.h5 ?? 0) >= thr) return { ok: false, why: `5 h ${Math.round(a.h5)}%`, until: a.reset_h5, h5: a.h5, week: a.week };
  if ((a.cooldown_until || 0) > now) return { ok: false, why: 'pause proxy', until: a.cooldown_until, h5: a.h5, week: a.week };
  return { ok: true, why: 'ok', until: null, h5: a.h5, week: a.week };
}

// ── events ──
export function logEvent(ev) { try { fs.mkdirSync(CFGDIR, { recursive: true, mode: 0o700 }); fs.appendFileSync(EVENTS_FILE, JSON.stringify({ ts: new Date().toISOString(), ...ev }) + '\n'); } catch {} }
export function eventsFor(threadId, n = 3) {
  try { const lines = fs.readFileSync(EVENTS_FILE, 'utf8').trim().split('\n').slice(-2000);
    const r = []; for (let i = lines.length - 1; i >= 0 && r.length < n; i--) { try { const j = JSON.parse(lines[i]); if (!threadId || j.thread === threadId) r.push(j); } catch {} } return r; } catch { return []; }
}

// ── T3 RPC (same protocol as t3tui) ──
function token() { try { return fs.readFileSync(path.join(CFGDIR, 'token'), 'utf8').trim(); } catch { return ''; } }
async function rpc(tag, payload = {}, timeoutMs = 10000) {
  const tok = token(); if (!tok) throw new Error('t3tui token missing (t3tui --setup)');
  const r = await fetch(`http://127.0.0.1:${PORT}/api/auth/websocket-ticket/rpc`, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`T3 refused the token (${r.status})`);
  const { ticket } = await r.json();
  return await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`);
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('T3 timeout')); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] }));
    ws.onmessage = e => { let j; try { j = JSON.parse(String(e.data)); } catch { return; }
      if (j._tag === 'Ping') { ws.send(JSON.stringify({ _tag: 'Pong' })); return; }
      if (j._tag !== 'Exit') return; clearTimeout(t); try { ws.close(); } catch {}
      if (j.exit?._tag === 'Success') resolve(j.exit.value); else reject(new Error(JSON.stringify(j.exit?.cause || j).slice(0, 300))); };
    ws.onerror = () => { clearTimeout(t); reject(new Error('T3 connection failed')); };
  });
}
const dispatch = cmd => rpc('orchestration.dispatchCommand', { ...cmd, commandId: crypto.randomUUID() });
// Manual / provider-manager move of one thread to another provider instance (same model).
export async function moveThread(threadId, instanceId) {
  const m = (sql(`SELECT json_extract(payload_json,'$.modelSelection.model') model FROM orchestration_v2_projection_threads WHERE thread_id='${esc(threadId)}'`) || [])[0];
  if (!m) throw new Error('thread inconnu');
  return dispatch({ type: 'thread.model-selection.set', threadId, modelSelection: { instanceId, model: m.model } });
}
function t3send(threadId, text) {
  return new Promise(res => { const p = execFile(T3BIN, ['thread', 'send', threadId, '-'], { encoding: 'utf8', timeout: 30000 }, err => res(!err)); p.stdin.end(text); });
}

// ── one pass ──
export async function tick({ dry = false, log = () => {} } = {}) {
  const rot = loadRotation();
  if (!rot.enabled || fs.existsSync(OFF_FILE)) return { skipped: rot.missing ? 'no rotation.json' : 'off' };
  const chain = (rot.chain || []).map(c => c.provider === 'claudeAgent' ? { ...c, account: accountOf('claudeAgent', rot) || c.account } : c).filter(c => c.provider && (c.provider === 'claudeAgent' || !denyReason(c.account, rot)));
  if (!chain.length) return { skipped: 'empty chain' };
  const chainProv = new Set(chain.map(c => c.provider));
  const h = health(false, rot); const st = loadState(); st.moved ||= {}; st.handled ||= {}; st.limited ||= {};
  const now = Date.now() / 1000; const actions = [];
  for (const [k, v] of Object.entries(st.limited)) if (v.until <= now) delete st.limited[k];
  const threads = sql(`SELECT t.thread_id id, t.title, t.provider_instance_id prov, json_extract(t.payload_json,'$.modelSelection.model') model, t.updated_at upd,
      (SELECT r.run_id FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) rid,
      (SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) run,
      (SELECT r.requested_at FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) rq,
      (SELECT r.provider_instance_id FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) rprov,
      (SELECT json_extract(r.payload_json,'$.userMessageId') FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) umid
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.thread_id NOT LIKE 'thread:subagent:%'
      AND t.updated_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')`) || [];
  const isClaude = p => chainProv.has(p) || !!accountOf(p, rot) || p === 'claudeAgent';
  const dead = new Set((await proxyProbeCached()).filter(x => !x.up).flatMap(x => x.providers));   // seat proxy stopped: its accounts cannot answer
  const AS = (prov, acct) => dead.has(prov) ? { ok: false, why: 'proxy de comptes arrêté', until: null } : acctStatus(acct, h, st, rot);
  const pickNext = (exclude) => chain.find(c => !exclude.includes(c.provider) && AS(c.provider, c.account).ok);
  const tz = loadLocal().timezone;
  const fmt = e => (e ? new Date(e * 1000).toLocaleTimeString('fr-FR', tz ? { hour: '2-digit', minute: '2-digit', timeZone: tz } : { hour: '2-digit', minute: '2-digit' }) : '');
  const pins = loadPins();
  const only = process.env.T3TUI_ROTOR_ONLY;   // tests: limit the pass to one thread
  for (const t of threads) { try {
    if (only && t.id !== only) continue;
    if (!isClaude(t.prov)) continue;
    const managed = chainProv.has(t.prov) || (rot.adoptOthers && st.moved[t.id]);
    const running = /running|starting|queued|pending/.test(t.run || '');
    const mv = st.moved[t.id];
    if (mv && t.prov !== mv.to) { delete st.moved[t.id]; continue; }   // changed by hand: respect it
    // 0) turn stuck on a seat whose proxy is down (claude retries ECONNRESET for minutes): stop it, move, resend
    if (running && dead.has(t.rprov || t.prov) && t.rid && !st.handled[t.rid] && Date.parse(t.rq) / 1000 < now - Number(process.env.T3TUI_ROTOR_STUCK_SEC || 40) && (managed || rot.adoptOthers)) {
      const next = pickNext([t.prov, t.rprov]);
      if (!next) { if (!st.handled['stuck:' + t.rid]) { st.handled['stuck:' + t.rid] = now; logEvent({ thread: t.id, kind: 'stuck', from: t.prov, reason: 'proxy de comptes arrêté', note: 'aucun compte sain' }); actions.push(`${t.id}: proxy down, no healthy account`); } continue; }
      st.handled[t.rid] = now;
      const why = `proxy de comptes injoignable (${accountOf(t.prov, rot) || t.prov}), tour bloqué arrêté`;
      actions.push(`${t.id}: ${t.prov} -> ${next.provider} (${why})`);
      if (!dry) {
        await dispatch({ type: 'thread.stop', threadId: t.id, reason: 'seat proxy down: t3tui rotor moves the thread' }).catch(() => {});
        await new Promise(r => setTimeout(r, 2500));
        await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: next.provider, model: t.model } });
        st.moved[t.id] = { orig: mv?.orig || t.prov, to: next.provider, at: now };
        let resent = false;
        if (rot.resend && t.umid) {
          const hadAnswer = (sql(`SELECT count(*) n FROM orchestration_v2_projection_turn_items WHERE thread_id='${esc(t.id)}' AND run_id='${esc(t.rid)}' AND type='assistant_message'`) || [{ n: 1 }])[0].n > 0;
          const msg = (sql(`SELECT json_extract(payload_json,'$.text') text FROM orchestration_v2_projection_messages WHERE thread_id='${esc(t.id)}' AND message_id='${esc(t.umid)}' AND (json_extract(payload_json,'$.role')='user' OR json_extract(payload_json,'$.createdBy')='user') ORDER BY created_at DESC LIMIT 1`) || [])[0]?.text;
          resent = await t3send(t.id, !hadAnswer && msg ? msg : NUDGE);
        }
        logEvent({ thread: t.id, kind: 'switch', from: t.prov, to: next.provider, reason: why, resent });
      }
      continue;
    }
    // 1) failed turn with a limit / auth error
    if (t.run === 'failed' && t.rid && !st.handled[t.rid]) {
      const er = (sql(`SELECT json_extract(payload_json,'$.failure.class') cls, json_extract(payload_json,'$.failure.code') code, json_extract(payload_json,'$.failure.resetAt') reset, json_extract(payload_json,'$.title') title, json_extract(payload_json,'$.failure.message') detail, updated_at upd
          FROM orchestration_v2_projection_turn_items WHERE thread_id='${esc(t.id)}' AND run_id='${esc(t.rid)}' AND type='error' ORDER BY ordinal DESC LIMIT 1`) || [])[0];
      const gw = er && (dead.has(t.prov) || GATEWAY_ERR.test(`${er.cls} ${er.code} ${er.title} ${er.detail || ''}`)) && !!accountOf(t.prov, rot) && t.prov !== 'claudeAgent';
      if (er && Date.parse(er.upd) / 1000 > now - Number(process.env.T3TUI_ROTOR_ERR_WINDOW || 900) && (gw || LIMIT_CLASSES.test(`${er.cls} ${er.code} ${er.title}`)) && (managed || rot.adoptOthers)) {
        st.handled[t.rid] = now;
        const acct = accountOf(t.prov, rot); const auth = !gw && /auth|unauthori|expired|login|forbidden/i.test(`${er.cls} ${er.code}`);
        const until = er.reset ? Date.parse(er.reset) / 1000 : now + (auth ? 1800 : 3600);
        if (!gw && acct && acct !== 'auto') st.limited[acct] = { until, why: auth ? 'connexion refusée' : 'limite atteinte' };
        const next = pickNext([t.prov]);
        if (!next) { logEvent({ thread: t.id, kind: 'stuck', from: t.prov, reason: er.title || er.cls, note: 'aucun compte sain' }); actions.push(`${t.id}: no healthy account`); continue; }
        const why = gw ? `proxy de comptes injoignable (${acct || t.prov})` : `${auth ? 'connexion refusée' : 'limite'} ${acct || t.prov}${until ? ' · reset ' + fmt(until) : ''}`;
        actions.push(`${t.id}: ${t.prov} -> ${next.provider} (${why})`);
        if (!dry) {
          await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: next.provider, model: t.model } });
          st.moved[t.id] = { orig: mv?.orig || t.prov, to: next.provider, at: now };
          let resent = false;
          if (rot.resend && t.umid) {
            const hadAnswer = (sql(`SELECT count(*) n FROM orchestration_v2_projection_turn_items WHERE thread_id='${esc(t.id)}' AND run_id='${esc(t.rid)}' AND type='assistant_message'`) || [{ n: 1 }])[0].n > 0;
            const msg = (sql(`SELECT json_extract(payload_json,'$.text') text FROM orchestration_v2_projection_messages WHERE thread_id='${esc(t.id)}' AND message_id='${esc(t.umid)}' AND (json_extract(payload_json,'$.role')='user' OR json_extract(payload_json,'$.createdBy')='user') ORDER BY created_at DESC LIMIT 1`) || [])[0]?.text;
            if (!hadAnswer && msg) resent = await t3send(t.id, msg);
            else if (hadAnswer) resent = await t3send(t.id, NUDGE);   // interrupted mid-work: ask it to resume
          }
          logEvent({ thread: t.id, kind: 'switch', from: t.prov, to: next.provider, reason: why, resent });
        }
        continue;
      }
      st.handled[t.rid] = now;
    }
    if (running) continue;
    const pin = pins[t.id]; if (pin && pin.to === t.prov) continue;   // chosen by hand with /compte
    // 2) moved earlier: go back to the original account once it is healthy
    if (mv) {
      const back = AS(mv.orig, accountOf(mv.orig, rot));
      if (back.ok) {
        actions.push(`${t.id}: back ${t.prov} -> ${mv.orig}`);
        if (!dry) { await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: mv.orig, model: t.model } }); delete st.moved[t.id]; logEvent({ thread: t.id, kind: 'back', from: t.prov, to: mv.orig, reason: `${accountOf(mv.orig, rot)} à nouveau disponible` }); }
      }
      continue;
    }
    // 3) proactive: recent idle session on an unhealthy account of the chain -> first healthy one (no resend)
    if ((managed || (dead.has(t.prov) && rot.adoptOthers)) && Date.parse(t.upd) / 1000 > now - 3600 * (rot.proactiveHours || 6)) {
      const acct = accountOf(t.prov, rot); const s = AS(t.prov, acct);
      if (!s.ok && s.why !== 'santé inconnue') {
        const next = pickNext([t.prov]);
        if (next) {
          const why = `${acct} ${s.why}${s.until ? ' · reset ' + fmt(s.until) : ''}`;
          actions.push(`${t.id}: ${t.prov} -> ${next.provider} (${why}, proactive)`);
          if (!dry) { await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: next.provider, model: t.model } }); st.moved[t.id] = { orig: t.prov, to: next.provider, at: now }; logEvent({ thread: t.id, kind: 'switch', from: t.prov, to: next.provider, reason: why, proactive: true }); }
        }
      }
    }
  } catch (e) { const m = String(e.message || e); actions.push(`${t.id}: ${/still running background/.test(m) ? 'busy (background agents running), retry later' : 'error ' + (m.match(/"cause":"([^"]+)/)?.[1] || m).slice(0, 160)}`); } }
  // terminal sessions (RMUX / agk-run): same chain, same health, same nudge
  if (process.env.T3TUI_TERM_RESCUE !== '0' && rot.terminals !== false) {
    try { const TR = await import('./term-rescue.mjs'); actions.push(...TR.termPass({ rot, chain, AS, dead, NUDGE, st, dry, logEvent })); }
    catch (e) { actions.push(`term: error ${String(e.message || e).slice(0, 120)}`); }
  }
  for (const [k, v] of Object.entries(st.handled)) if (v < now - 7 * 86400) delete st.handled[k];
  if (!dry) saveState(st);
  for (const a of actions) log(a);
  return { actions, health: h.ok ? 'ok' : (h.error || 'unknown') };
}

export async function daemon({ interval = 20000, log = m => console.log(`${new Date().toISOString()} ${m}`) } = {}) {
  log('rotor started');
  const seen = new Map(); const raw = log; log = m => { const k = m.replace(/\d\d:\d\d/g, ''); if (Date.now() - (seen.get(k) || 0) < 600000) return; seen.set(k, Date.now()); raw(m); };
  let last = ''; for (;;) { try { const r = await tick({ log }); const k = r.skipped || (r.health !== 'ok' ? 'health ' + r.health : ''); if (k !== last) { log(k ? `state: ${k}` : 'state: ok'); last = k; } } catch (e) { log(`error: ${String(e.message || e).slice(0, 200)}`); } await new Promise(r => setTimeout(r, interval)); }
}
