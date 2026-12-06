// Version, mise à jour et contrôle de flotte pour t3tui.
// Même release (tag vX.Y.Z) sur toutes les machines ; chaque machine garde son propre T3, ses sessions, profils, jobs.
// - `t3tui update` : récupère le dernier tag depuis GitHub (si la machine y a accès) et s'y place (fast-forward).
// - `t3tui update --bundle F` : même chose depuis un git bundle (machines sans accès GitHub).
// - `t3tui update --push h1 h2…` : depuis une machine qui a le dépôt, envoie la release et lance la mise à jour là-bas.
//   Le bundle inclut HEAD + refs/heads/main (un `git clone` / `checkout main` fonctionne).
//   `--push` ne fait que git (fast-forward) : il ne relance pas l'installeur, donc .zshrc, service.env et les réglages locaux restent.
// - `t3tui doctor --fleet` : compare la version de chaque machine à la release locale.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
import { loadLocal } from './local-config.mjs';
const HOME = os.homedir();
const sh = (bin, args, o = {}) => { const r = spawnSync(bin, args, { encoding: 'utf8', timeout: o.timeout || 60000, cwd: o.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false', ...(o.env || {}) } }); return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || r.error?.message || '').trim() }; };
export function info(appdir) {
  const g = a => sh('git', a, { cwd: appdir }).out;
  return { commit: g(['rev-parse', '--short', 'HEAD']), tag: g(['describe', '--tags', '--exact-match', 'HEAD']) || '', describe: g(['describe', '--tags', '--always', '--dirty']), dirty: !!g(['status', '--porcelain', '--untracked-files=no']) };
}
const vkey = t => (t.match(/^v(\d+)\.(\d+)\.(\d+)$/) || []).slice(1).map(Number);
export const newest = tags => tags.filter(t => vkey(t).length === 3).sort((a, b) => { const x = vkey(a), y = vkey(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; }).pop() || '';
function stamp(appdir, from) {
  const d = path.join(HOME, '.config/t3tui'); fs.mkdirSync(d, { recursive: true });
  const i = info(appdir); fs.writeFileSync(path.join(d, 'release.json'), JSON.stringify({ ...i, from, at: new Date().toISOString() }, null, 2) + '\n'); return i;
}
function moveTo(appdir, tag, log) {
  const i = info(appdir); if (i.dirty) { log(`✗ modifications locales non commitées dans ${appdir} : mise à jour annulée (rien n'est écrasé)`); return false; }
  const br = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: appdir }).out;
  if (br !== 'main') { const c = sh('git', ['checkout', '-q', 'main'], { cwd: appdir }); if (!c.ok) { log(`✗ ${c.err}`); return false; } }
  const m = sh('git', ['merge', '--ff-only', '-q', tag], { cwd: appdir });
  if (!m.ok) { log(`✗ fast-forward impossible vers ${tag} : ${m.err.split('\n')[0]}`); return false; }
  return true;
}
export function update(appdir, args, log = console.log) {
  const bi = args.indexOf('--bundle');
  if (bi >= 0) {
    const f = args[bi + 1]; if (!f || !fs.existsSync(f)) { log('✗ bundle introuvable'); return 2; }
    const v = sh('git', ['bundle', 'verify', '-q', f], { cwd: appdir }); if (!v.ok) { log(`✗ bundle invalide : ${v.err.split('\n')[0]}`); return 1; }
    const fe = sh('git', ['fetch', '-q', '--tags', '--force', f, 'refs/heads/main:refs/remotes/release/main'], { cwd: appdir }); if (!fe.ok) { log(`✗ ${fe.err}`); return 1; }
  } else {
    const fe = sh('git', ['fetch', '-q', '--tags', '--force', 'origin'], { cwd: appdir, timeout: 30000 });
    if (!fe.ok) { log(`✗ pas d'accès au dépôt ici (${fe.err.split('\n')[0] || 'échec'}).\n  Depuis une machine qui l'a : t3tui update --push ${os.hostname().split('.')[0].toLowerCase()}`); return 1; }
  }
  const tags = sh('git', ['tag', '-l', 'v*'], { cwd: appdir }).out.split('\n'); const t = newest(tags);
  if (!t) { log('✗ aucun tag de release'); return 1; }
  const before = info(appdir);
  if (before.tag === t || sh('git', ['merge-base', '--is-ancestor', t, 'HEAD'], { cwd: appdir }).ok) { const i = stamp(appdir, bi >= 0 ? 'bundle' : 'origin'); log(`✓ déjà à jour : ${t} (${i.commit})`); return 0; }
  if (!moveTo(appdir, t, log)) return 1;
  const i = stamp(appdir, bi >= 0 ? 'bundle' : 'origin'); log(`✓ ${before.describe} → ${t} (${i.commit})`); return 0;
}
export function remoteUpdateCommand(rdir) {
  return `prefix=$(python3 -c "import json,os; p=os.path.expanduser('~/.config/t3tui/local.json'); print((json.load(open(p)).get('prefix') or '') if os.path.exists(p) else '')" 2>/dev/null || true); bin=""; [ -n "$prefix" ] && [ -x "$prefix/bin/t3tui" ] && bin="$prefix/bin/t3tui"; [ -z "$bin" ] && [ -x "$HOME/.local/share/t3tui/bin/t3tui" ] && bin="$HOME/.local/share/t3tui/bin/t3tui"; [ -z "$bin" ] && [ -x "$HOME/.local/bin/t3tui" ] && bin="$HOME/.local/bin/t3tui"; [ -z "$bin" ] && bin=$(python3 -c "import os;h=os.path.expanduser('~');c=[os.path.join(h,d,'bin','t3tui') for d in sorted(os.listdir(h)) if d!='Library'];print(next((p for p in c if os.access(p,os.X_OK)),''))" 2>/dev/null || true); [ -z "$bin" ] && bin=$(command -v t3tui 2>/dev/null || true); [ -n "$bin" ] && [ -x "$bin" ] || { echo "t3tui non installé"; exit 3; }; "$bin" update --bundle ~/${rdir}/t3tui-release.bundle`;
}
export function push(appdir, hosts, log = console.log) {
  const i = info(appdir); const t = newest(sh('git', ['tag', '-l', 'v*'], { cwd: appdir }).out.split('\n'));
  if (!t) { log('✗ aucun tag local'); return 1; }
  const dir = path.join(loadLocal().prefix || path.join(HOME, '.local'), 'setup', new Date().toISOString().slice(0, 10), 't3-tui'); fs.mkdirSync(dir, { recursive: true });
  const b = path.join(dir, `t3tui-${t}.bundle`);
  const mk = sh('git', ['bundle', 'create', '-q', b, 'HEAD', 'refs/heads/main', '--branches', '--tags'], { cwd: appdir }); if (!mk.ok) { log(`✗ bundle : ${mk.err}`); return 1; }
  let rc = 0;
  for (const h of hosts) {
    const rdir = '.config/t3tui/release';
    const a = sh('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', h, `mkdir -p ${rdir}`]);
    const c = a.ok && sh('scp', ['-q', '-o', 'BatchMode=yes', b, `${h}:${rdir}/t3tui-release.bundle`]);
    if (!a.ok || !c.ok) { log(`✗ ${h} : envoi impossible (${(a.err || c.err || '').split('\n')[0]})`); rc = 1; continue; }
    const u = sh('ssh', ['-o', 'BatchMode=yes', h, remoteUpdateCommand(rdir)], { timeout: 120000 });
    log(`${u.ok ? '✓' : '✗'} ${h} : ${(u.out || u.err).split('\n').pop()}`); if (!u.ok) rc = 1;
  }
  log(`release de référence : ${t} (${i.commit}${i.dirty ? ', local modifié' : ''})`); return rc;
}
export function fleet(appdir, hosts, log = console.log) {
  const me = info(appdir); const t = newest(sh('git', ['tag', '-l', 'v*'], { cwd: appdir }).out.split('\n'));
  log(`référence ici : ${me.describe} · dernier tag ${t || '—'}`); let behind = 0;
  for (const h of hosts) {
    const r = sh('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', h, 'cd ~/Projects/t3-tui 2>/dev/null && git describe --tags --always --dirty && git rev-parse --short HEAD || echo absent'], { timeout: 20000 });
    if (!r.ok && !r.out) { log(`? ${h} : injoignable (${r.err.split('\n')[0]})`); continue; }
    const [d, c] = r.out.split('\n');
    if (d === 'absent') { log(`– ${h} : t3tui non installé`); continue; }
    const same = c === me.commit; if (!same) behind++;
    log(`${same ? '✓' : '✗'} ${h} : ${d} (${c})${same ? '' : '  ← différent de la référence : t3tui update --push ' + h}`);
  }
  return behind ? 1 : 0;
}
