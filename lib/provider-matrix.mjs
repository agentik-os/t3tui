// What t3tui exposes for each provider driver T3 Code ships.
// Status: supported (the TUI does it), partial (works through T3 with limits), missing (follow-up).
// Upstream drivers: packages/contracts/src/model.ts PROVIDER_DISPLAY_NAMES and apps/server built-in drivers.
// T3 Code is a separate server; this matrix is about the terminal client, not a fork of those drivers.

export const FEATURES = [
  'session', 'models', 'effort', 'slash', 'plan', 'approval', 'attachments', 'mcp', 'resume', 'import', 'workflows',
];

const P = 'partial', S = 'supported', M = 'missing';

function row(over) {
  const base = { session: S, models: S, effort: P, slash: P, plan: P, approval: P, attachments: M, mcp: P, resume: P, import: M, workflows: P };
  return { ...base, ...over };
}

export const PROVIDERS = [
  { id: 'claudeAgent', name: 'Claude Code', row: row({ plan: S, workflows: S, resume: S, slash: S }) },
  { id: 'codex', name: 'Codex', row: row({ slash: S }) },
  { id: 'cursor', name: 'Grok Build', row: row() },
  { id: 'grok', name: 'Grok Build (legacy ACP)', row: row() },
  { id: 'opencode', name: 'OpenCode', row: row() },
  { id: 'antigravity', name: 'Antigravity', row: row() },
  { id: 'kiro', name: 'Kiro', row: row({ plan: M }) },
  { id: 'pi', name: 'Pi', row: row() },
  { id: 'muse', name: 'Muse Code', row: row() },
  { id: 'fx', name: 'fx', row: row({ plan: M }) },
  { id: 'acpRegistry', name: 'ACP registry (Hermès and any other ACP agent)', row: row({ resume: S, workflows: P }) },
];

export function status(providerId, feature) {
  const p = PROVIDERS.find(x => x.id === providerId);
  if (!p) return M;
  return p.row[feature] || M;
}

export const FOLLOW_UPS = [
  'Attach files and images to a turn (T3 accepts attachments on thread.turn.start; the TUI does not upload them yet).',
  'Import an existing native session into a new T3 thread (Claude --resume is only offered as /terminal, which forks into a native Claude terminal).',
  'Native full-screen resume for Antigravity, Muse and fx, and for Kiro and Pi threads that already exist (OpenCode and legacy Grok Build resume; any CLI can be declared in local.json nativeCli). T3 threads themselves stay open.',
  'Fork a T3 thread. The public command schema no longer shows thread.fork; /terminal covers the Claude case only.',
  'Add, remove and authenticate MCP servers. /mcp lists servers when T3 publishes them; editing them stays in the native /mcp UI.',
  'Answer an approval card inline when the pending-request row has no id this server exposes. /approve and /deny send thread.approval.respond when an id is present.',
  'Provider-specific effort catalogs. /effort sends reasoningEffort; a provider may ignore a level it does not implement.',
  'Per-provider non-secret options (binary path, custom model aliases) beyond enabled / default model.',
  'Client-only T3 settings (fonts, theme, send shortcut, diff layout). Those live in the web and desktop client, not in settings.json.',
  'Steer a running dynamic workflow or subagent. t3tui shows workflow name, progress, the running tool and todos.',
];
