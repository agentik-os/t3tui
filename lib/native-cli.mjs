// Native vendor CLIs that t3tui can open in place of the T3 chat view (Enter on a session).
// Claude Code, Codex and Hermès are handled in t3tui.mjs because they need seat / profile arguments.
// Every other driver is described here, or by the user in local.json under "nativeCli".
//
//   bin:     candidate executable names (first one found on PATH wins)
//   args:    arguments for a new session
//   resume:  arguments to resume the same conversation; "{sid}" is the provider's native session id.
//            null = the vendor CLI cannot resume what T3 holds, so an existing thread keeps the T3 chat view
//   model:   flag that takes the model slug, or null
//   label:   name shown in the menu
//
// Sources: Grok Build CLI reference (docs.grok.com/build/cli/reference: `grok --resume <id>`, `-m <model>`),
// OpenCode (`opencode --session <id>`). The other entries launch a fresh CLI only.
// T3's current Grok Build provider (driver `cursor`) runs on the Cursor SDK; its sessions are not CLI sessions.
export const NATIVE_DEFAULTS = {
  grok: { bin: ['grok'], args: [], resume: ['--resume', '{sid}'], model: '-m', label: 'Grok Build' },
  opencode: { bin: ['opencode'], args: [], resume: ['--session', '{sid}'], model: '--model', label: 'OpenCode' },
  kiro: { bin: ['kiro-cli', 'kiro'], args: ['chat'], resume: null, model: null, label: 'Kiro' },
  pi: { bin: ['pi'], args: [], resume: null, model: null, label: 'Pi' },
};

const okName = s => typeof s === 'string' && /^[\w.+-]+$/.test(s);

/** Merge the user's "nativeCli" (by instance id, then by driver) over the defaults. Returns a normalised entry or null. */
export function nativeEntry(driver, instanceId, userMap = {}) {
  const m = userMap && typeof userMap === 'object' ? userMap : {};
  const u = Object.hasOwn(m, instanceId) ? m[instanceId] : (Object.hasOwn(m, driver) ? m[driver] : null);
  if (u === false) return null;
  const d = NATIVE_DEFAULTS[driver] || null;
  const e = u && typeof u === 'object' ? { ...(d || {}), ...u } : d;
  if (!e) return null;
  const bins = (Array.isArray(e.bin) ? e.bin : [e.bin]).filter(x => typeof x === 'string' && x);
  if (!bins.length) return null;
  const strs = a => Array.isArray(a) && a.every(x => typeof x === 'string') ? a : null;
  return { bin: bins, args: strs(e.args) || [], resume: e.resume === null ? null : (strs(e.resume) || null), model: okName((e.model || '').replace(/^-+/, '')) ? e.model : null, label: String(e.label || driver) };
}

/** Build { bin, args, label } or null. `which` finds an executable by name. */
export function buildNative(driver, instanceId, userMap, which, o = {}) {
  const e = nativeEntry(driver, instanceId, userMap);
  if (!e) return null;
  let bin = null;
  for (const b of e.bin) { bin = b.includes('/') ? b : which(b); if (bin) break; }
  if (!bin) return null;
  let args = [...e.args];
  if (o.sid) {
    if (!e.resume) return null; // cannot resume this conversation natively
    args = e.resume.map(a => a.replace('{sid}', o.sid));
  }
  if (o.model && e.model) args.push(e.model, o.model);
  return { bin, args, label: e.label };
}
