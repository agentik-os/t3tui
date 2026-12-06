// term-rescue.mjs: provider switching for Claude Code / Codex sessions running in terminals (RMUX sessions, agk-run).
// Called by the rotor on every pass (same daemon, same chain, same health). T3 threads are handled by rotor.mjs;
// RMUX "term-*" panes are only mirrors of T3 threads and are skipped here.
// A pane that shows a limit / login / gateway error is either
//   - relaunched in place (respawn-pane) with `--resume <session>` on another healthy account
//     (seat of the chain via its --settings file when the seat proxy is up, or the Mac's own login), then nudged; or
//   - left waiting, and nudged (typed into the same pane) once the reset time is passed.
// Codex has a single ChatGPT login per Mac: nothing to switch, only wait + nudge.
// No token is read or printed: seat settings files are passed by path, as T3 does.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = process.env.T3TUI_HOME || os.homedir();
const RMUX = [path.join(HOME, '.local/bin/rmux'), '/opt/homebrew/bin/rmux'].find(p => fs.existsSync(p)) || 'rmux';
const CLAUDE = [path.join(HOME, '.local/bin/claude'), '/opt/homebrew/bin/claude'].find(p => fs.existsSync(p)) || 'claude';
const CODEX = [path.join(HOME, '.local/node/bin/codex'), path.join(HOME, '.local/bin/codex'), '/opt/homebrew/bin/codex'].find(p => fs.existsSync(p)) || 'codex';
const T3SET = path.join(process.env.T3CODE_HOME || path.join(HOME, '.t3'), 'userdata/settings.json');

export const LIMIT_RE = /(hit your (5-hour|weekly|session|usage) limit|usage limit reached|Claude usage limit|rate_limit_error|You've reached your usage limit|You've hit your usage limit)/i;
export const AUTH_RE = /(Please run \/login|OAuth token has expired|Invalid API key|authentication_error|Not logged in)/i;
export const GW_RE = /(ECONNRESET|ECONNREFUSED|Connection dropped|Check the gateway set in ANTHROPIC_BASE_URL)/i;

const run = (bin, args, t = 8000) => { try { return execFileSync(bin, args, { encoding: 'utf8', timeout: t, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
const rmux = (...a) => run(RMUX, a);

function procTable() {
  const out = run('/bin/ps', ['-Ao', 'pid=,ppid=,command=']) || '';
  return out.split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map(m => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
}
function agentIn(panePid, procs) {   // first claude / codex process in the pane's tree
  const kids = new Map(); for (const p of procs) (kids.get(p.ppid) || kids.set(p.ppid, []).get(p.ppid)).push(p);
  const q = [procs.find(p => p.pid === panePid)].filter(Boolean);
  while (q.length) { const p = q.shift(); const exe = p.cmd.split(/\s+/)[0];
    if (/(^|\/)claude$/.test(exe) && !/stream-json/.test(p.cmd)) return { ...p, kind: 'claude' };
    if (/(^|\/)codex$/.test(exe) || /\/codex(\.js)?(\s|$)/.test(p.cmd) || /\/codex\/codex(\s|$)/.test(p.cmd)) return { ...p, kind: 'codex' };
    q.push(...(kids.get(p.pid) || [])); }
  return null;
}
// Claude session id: --resume / --session-id in argv, else the newest transcript of that cwd written since the process started.
function claudeSession(agent, cwd) {
  const m = agent.cmd.match(/--(?:resume|session-id|r)\s+([0-9a-f-]{36})/); if (m) return m[1];
  const dir = path.join(HOME, '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  try { const f = fs.readdirSync(dir).filter(x => x.endsWith('.jsonl')).map(x => ({ x, t: fs.statSync(path.join(dir, x)).mtimeMs })).sort((a, b) => b.t - a.t)[0]; return f ? f.x.replace(/\.jsonl$/, '') : null; } catch { return null; }
}
function settingsOf(cmd) { const m = cmd.match(/--settings\s+(\S+)/); return m ? m[1] : null; }
function seatSettingsFile(prov) {
  try { const s = JSON.parse(fs.readFileSync(T3SET, 'utf8')); const la = s.providerInstances?.[prov]?.config?.launchArgs || ''; const m = la.match(/--settings\s+(\S+)/); return m ? m[1] : null; } catch { return null; }
}
// "resets 3:30am (Europe/Madrid)" / "resets Dec 8, 9am" / "resets at 14:00" -> epoch seconds (best effort)
export function parseReset(text, now = new Date()) {
  const m = text.match(/resets?\s+(?:at\s+)?(?:([A-Z][a-z]{2,8})\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d\d))?\s*(am|pm)?/i); if (!m) return null;
  let h = +m[3]; const mi = +(m[4] || 0); const ap = (m[5] || '').toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
  const d = new Date(now); d.setSeconds(0, 0); d.setHours(h, mi);
  if (m[1] && m[2]) { const mo = new Date(`${m[1]} 1 2000`).getMonth(); if (!isNaN(mo)) { d.setMonth(mo, +m[2]); if (d < now) d.setFullYear(d.getFullYear() + 1); } }
  else if (d <= now) d.setDate(d.getDate() + 1);
  return d.getTime() / 1000;
}

/**
 * One pass over terminal sessions.
 * ctx: { rot, chain, AS(prov, acct), dead:Set, localAcct, NUDGE, st (rotor state, we use st.term), dry, logEvent }
 */
export function termPass(ctx) {
  const { chain, AS, dead, NUDGE, st, dry, logEvent } = ctx; st.term ||= {}; const actions = []; const now = Date.now() / 1000;
  const panes = (rmux('list-panes', '-a', '-F', '#{session_name}\t#{pane_id}\t#{pane_pid}\t#{pane_current_path}') || '').trim().split('\n').filter(Boolean).map(l => { const [s, id, pid, cwd] = l.split('\t'); return { s, id, pid: +pid, cwd }; });
  if (!panes.length) return actions;
  const procs = procTable(); const live = new Set();
  for (const p of panes) {
    if (p.s.startsWith('term-')) continue;                      // mirror of a T3 thread: the rotor handles the thread
    const ag = agentIn(p.pid, procs); if (!ag) continue;
    const key = `${p.s}:${p.id}`; live.add(key);
    const tail = (rmux('capture-pane', '-p', '-J', '-t', p.id, '-S', '-25') || '').split('\n').filter(l => l.trim()).slice(-12).join('\n');
    const rec = st.term[key] || {};
    const hit = GW_RE.test(tail) ? 'gateway' : LIMIT_RE.test(tail) ? 'limit' : AUTH_RE.test(tail) ? 'auth' : null;
    if (!hit) { if (rec.state && rec.state !== 'relaunched') delete st.term[key]; else if (rec.state === 'relaunched' && now - rec.at > 600) delete st.term[key]; continue; }
    if (rec.state === 'relaunched' && now - rec.at < 300) continue;  // give the relaunched session time to answer
    const viaSeat = settingsOf(ag.cmd);
    if (ag.kind === 'claude') {
      const sid = claudeSession(ag, p.cwd);
      // candidates: chain order; the Mac's own login (claudeAgent) needs no settings file; a seat needs its proxy up
      const cur = viaSeat ? chain.find(c => seatSettingsFile(c.provider) === viaSeat)?.provider : 'claudeAgent';
      const next = chain.find(c => c.provider !== cur && !dead.has(c.provider) && AS(c.provider, c.account).ok && (c.provider === 'claudeAgent' || seatSettingsFile(c.provider)));
      if (next && sid) {
        const args = [CLAUDE, '--dangerously-skip-permissions', '--resume', sid, ...(next.provider === 'claudeAgent' ? [] : ['--settings', seatSettingsFile(next.provider)])];
        actions.push(`term ${p.s}: ${hit} on ${cur} -> ${next.provider} (resume ${sid.slice(0, 8)})`);
        if (!dry) {
          const q = a => `'${String(a).replace(/'/g, "'\\''")}'`;
          rmux('respawn-pane', '-k', '-t', p.id, '-c', p.cwd, args.map(q).join(' '));
          st.term[key] = { state: 'relaunched', at: now, to: next.provider, sid, nudge: now + 15 };
          logEvent({ thread: `term:${p.s}`, kind: 'switch', from: cur, to: next.provider, reason: `${hit} (terminal)`, resent: false });
        }
        continue;
      }
      if (!sid) { if (rec.state !== 'nosid') { actions.push(`term ${p.s}: ${hit}, session id not found (no relaunch)`); st.term[key] = { state: 'nosid', at: now }; } continue; }
    }
    // no other account (or Codex): wait for the reset, then nudge in the same pane
    if (!rec.state || rec.state === 'relaunched') {
      const until = parseReset(tail) || now + 3600;
      st.term[key] = { state: 'waiting', at: now, until, kind: ag.kind, hit };
      actions.push(`term ${p.s}: ${ag.kind} ${hit}, no other account: nudge after ${new Date(until * 1000).toLocaleTimeString('fr-FR')}${hit === 'auth' ? ' (human login needed)' : ''}`);
      if (!dry) logEvent({ thread: `term:${p.s}`, kind: 'stuck', from: ag.kind, reason: `${hit} (terminal)`, note: hit === 'auth' ? 'connexion humaine nécessaire' : 'attente du reset' });
    } else if (rec.state === 'waiting' && now > rec.until + 60 && rec.hit !== 'auth') {
      actions.push(`term ${p.s}: reset passed, nudge`);
      if (!dry) { rmux('send-keys', '-t', p.id, '-l', NUDGE); rmux('send-keys', '-t', p.id, 'Enter'); st.term[key] = { ...rec, until: now + 3600, nudged: now }; }
    }
  }
  // relaunched sessions: send the nudge once the new process is up
  for (const [key, rec] of Object.entries(st.term)) {
    if (rec.state === 'relaunched' && rec.nudge && now >= rec.nudge && !dry) { const id = key.split(':').pop(); rmux('send-keys', '-t', id, '-l', NUDGE); rmux('send-keys', '-t', id, 'Enter'); delete rec.nudge; }
    if (!live.has(key) && (rec.state !== 'relaunched' || now - rec.at > 600)) delete st.term[key];
  }
  return actions;
}

// Status for humans: local login, Codex login (no secrets).
export function loginStatus() {
  let claude = null; try { const j = JSON.parse(run(CLAUDE, ['auth', 'status', '--json']) || '{}'); claude = j.loggedIn ? j.email : null; } catch {}
  let codex = null; try { const r = spawnSync(CODEX, ['login', 'status'], { encoding: 'utf8', timeout: 8000, env: { ...process.env, PATH: `${path.join(HOME, '.local/node/bin')}:${process.env.PATH || '/usr/bin:/bin'}` } }); codex = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').pop() || null; } catch {}
  return { claude, codex };
}
