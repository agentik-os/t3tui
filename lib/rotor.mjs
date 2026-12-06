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
  return { ...base, enabled: true, ...r, deny: (r.deny && Object.keys(r.deny).length) ? r.deny : (lc.rotationDeny || {}) };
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
  if (provId === 'claudeAgent') return rot.localAccount || null;
  return null;
}

// ── health ──
export function health(force = false, rot = loadRotation()) {
  if (rot.missing) return { ok: false, error: 'rotation non configurée sur cette machine', fetchedAt: Date.now() };
  const via = rot.health?.via || 'local';
  if (via !== 'local' && !rot.health?.host) return { ok: false, error: 'hôte de santé non configuré', fetchedAt: Date.now() };
  const cached = readJson(HEALTH_FILE, null);
  if (!force && cached && Date.now() - (cached.fetchedAt || 0) < 60000) return cached;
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
  if (!out.ok && cached?.ok) { cached.stale = true; cached.error = out.error; return cached; }
  try { writeJson(HEALTH_FILE, out); } catch {}
  return out;
}
export function sims() { const s = readJson(SIM_FILE, {}); const now = Date.now() / 1000; for (const k of Object.keys(s)) if ((s[k].until || 0) < now) delete s[k]; return s; }
export function simulate(acct, state, minutes = 15) { const s = sims(); s[acct] = { state, until: Date.now() / 1000 + 60 * Number(minutes) }; writeJson(SIM_FILE, s); }
export function clearSim(acct) { const s = sims(); if (acct) delete s[acct]; else for (const k of Object.keys(s)) delete s[k]; writeJson(SIM_FILE, s); }
export function loadState() { return readJson(STATE_FILE, { moved: {}, handled: {}, limited: {} }); }
function saveState(st) { writeJson(STATE_FILE, st); }
export function clearLimit(acct) { const st = loadState(); if (acct) delete st.limited[acct]; else st.limited = {}; saveState(st); }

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
function t3send(threadId, text) {
  return new Promise(res => { const p = execFile(T3BIN, ['thread', 'send', threadId, '-'], { encoding: 'utf8', timeout: 30000 }, err => res(!err)); p.stdin.end(text); });
}

// ── one pass ──
export async function tick({ dry = false, log = () => {} } = {}) {
  const rot = loadRotation();
  if (!rot.enabled || fs.existsSync(OFF_FILE)) return { skipped: rot.missing ? 'no rotation.json' : 'off' };
  const chain = (rot.chain || []).filter(c => c.provider && !denyReason(c.account, rot));
  if (!chain.length) return { skipped: 'empty chain' };
  const chainProv = new Set(chain.map(c => c.provider));
  const h = health(false, rot); const st = loadState(); st.moved ||= {}; st.handled ||= {}; st.limited ||= {};
  const now = Date.now() / 1000; const actions = [];
  for (const [k, v] of Object.entries(st.limited)) if (v.until <= now) delete st.limited[k];
  const threads = sql(`SELECT t.thread_id id, t.title, t.provider_instance_id prov, json_extract(t.payload_json,'$.modelSelection.model') model, t.updated_at upd,
      (SELECT r.run_id FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) rid,
      (SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) run,
      (SELECT json_extract(r.payload_json,'$.userMessageId') FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) umid
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND t.thread_id NOT LIKE 'thread:subagent:%'
      AND t.updated_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')`) || [];
  const isClaude = p => chainProv.has(p) || !!accountOf(p, rot) || p === 'claudeAgent';
  const pickNext = (exclude) => chain.find(c => !exclude.includes(c.provider) && acctStatus(c.account, h, st, rot).ok);
  const tz = loadLocal().timezone;
  const fmt = e => (e ? new Date(e * 1000).toLocaleTimeString('fr-FR', tz ? { hour: '2-digit', minute: '2-digit', timeZone: tz } : { hour: '2-digit', minute: '2-digit' }) : '');
  const only = process.env.T3TUI_ROTOR_ONLY;   // tests: limit the pass to one thread
  for (const t of threads) { try {
    if (only && t.id !== only) continue;
    if (!isClaude(t.prov)) continue;
    const managed = chainProv.has(t.prov) || (rot.adoptOthers && st.moved[t.id]);
    const running = /running|starting|queued|pending/.test(t.run || '');
    const mv = st.moved[t.id];
    if (mv && t.prov !== mv.to) { delete st.moved[t.id]; continue; }   // changed by hand: respect it
    // 1) failed turn with a limit / auth error
    if (t.run === 'failed' && t.rid && !st.handled[t.rid]) {
      const er = (sql(`SELECT json_extract(payload_json,'$.failure.class') cls, json_extract(payload_json,'$.failure.code') code, json_extract(payload_json,'$.failure.resetAt') reset, json_extract(payload_json,'$.title') title, updated_at upd
          FROM orchestration_v2_projection_turn_items WHERE thread_id='${esc(t.id)}' AND run_id='${esc(t.rid)}' AND type='error' ORDER BY ordinal DESC LIMIT 1`) || [])[0];
      if (er && Date.parse(er.upd) / 1000 > now - Number(process.env.T3TUI_ROTOR_ERR_WINDOW || 900) && LIMIT_CLASSES.test(`${er.cls} ${er.code} ${er.title}`) && (managed || rot.adoptOthers)) {
        st.handled[t.rid] = now;
        const acct = accountOf(t.prov, rot); const auth = /auth|unauthori|expired|login|forbidden/i.test(`${er.cls} ${er.code}`);
        const until = er.reset ? Date.parse(er.reset) / 1000 : now + (auth ? 1800 : 3600);
        if (acct && acct !== 'auto') st.limited[acct] = { until, why: auth ? 'connexion refusée' : 'limite atteinte' };
        const next = pickNext([t.prov]);
        if (!next) { logEvent({ thread: t.id, kind: 'stuck', from: t.prov, reason: er.title || er.cls, note: 'aucun compte sain' }); actions.push(`${t.id}: no healthy account`); continue; }
        const why = `${auth ? 'connexion refusée' : 'limite'} ${acct || t.prov}${until ? ' · reset ' + fmt(until) : ''}`;
        actions.push(`${t.id}: ${t.prov} -> ${next.provider} (${why})`);
        if (!dry) {
          await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: next.provider, model: t.model } });
          st.moved[t.id] = { orig: mv?.orig || t.prov, to: next.provider, at: now };
          let resent = false;
          if (rot.resend && t.umid) {
            const hadAnswer = (sql(`SELECT count(*) n FROM orchestration_v2_projection_turn_items WHERE thread_id='${esc(t.id)}' AND run_id='${esc(t.rid)}' AND type='assistant_message'`) || [{ n: 1 }])[0].n > 0;
            const msg = (sql(`SELECT json_extract(payload_json,'$.text') text FROM orchestration_v2_projection_messages WHERE message_id='${esc(t.umid)}' AND json_extract(payload_json,'$.createdBy')='user'`) || [])[0]?.text;
            if (!hadAnswer && msg) resent = await t3send(t.id, msg);
          }
          logEvent({ thread: t.id, kind: 'switch', from: t.prov, to: next.provider, reason: why, resent });
        }
        continue;
      }
      st.handled[t.rid] = now;
    }
    if (running) continue;
    // 2) moved earlier: go back to the original account once it is healthy
    if (mv) {
      const back = acctStatus(accountOf(mv.orig, rot), h, st, rot);
      if (back.ok) {
        actions.push(`${t.id}: back ${t.prov} -> ${mv.orig}`);
        if (!dry) { await dispatch({ type: 'thread.model-selection.set', threadId: t.id, modelSelection: { instanceId: mv.orig, model: t.model } }); delete st.moved[t.id]; logEvent({ thread: t.id, kind: 'back', from: t.prov, to: mv.orig, reason: `${accountOf(mv.orig, rot)} à nouveau disponible` }); }
      }
      continue;
    }
    // 3) proactive: recent idle session on an unhealthy account of the chain -> first healthy one (no resend)
    if (managed && Date.parse(t.upd) / 1000 > now - 3600 * (rot.proactiveHours || 6)) {
      const acct = accountOf(t.prov, rot); const s = acctStatus(acct, h, st, rot);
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
