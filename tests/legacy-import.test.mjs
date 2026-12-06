import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractFromSources, maybeImportLegacy } from '../lib/legacy-import.mjs';
import { resetLocalCache } from '../lib/local-config.mjs';

test('extractFromSources reads structure, not a built-in fleet', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't3tui-home-'));
  const main = [
    "const FLEET = (ENVF.T3TUI_FLEET || CONF.fleet || 'host-a host-b').split",
    "((kind === 'claude' || kind === 'cterm') ? 'claude-main' : null)",
    '/projname/i.test(p.title)',
    '/lab|bench/i.test(HOSTNAME)',
    "timeZone: 'UTC'",
    "source: 'registry'",
    "kind === 'unlock') return P.filter(p => p.id === 'local-model')",
    "key: 'unlock', label: 'Local'",
    'kind === \'unlock\') return ms.find(m => /local-model/',
    'if (!/^(seat[0-9]+)$/.test(seat))',
    'const CRIT_UNIT = /^(gateway|watch)$/;',
    'const GW_UNIT = /^gateway(?!restart)/;',
    'getuid()}/com.example.rotor`',
  ].join('\n');
  const rotor = "export const DENY = {\n  suspended: ['s1'],\n};\nhost: 'health-host'\nconst m = /^claude-(seat[0-9]+)$/.exec";
  const jobs = "path.join(HOME, 'jobs/bin/units')\nconst GW = new Set(['one', 'two']);\n['restart-gw', which]\n/\\.logs\\/dir\\/report-";
  const install = 'seat/$s@example.test\nANTHROPIC_AUTH_TOKEN":"placeholder"\nL="com.example.tunnel"\nLaunchDaemons/com.example.somaxconn.plist\nhostname\n*lab*) n=LAB;;\nesac';
  const patch = extractFromSources({ main, rotor, jobs, install }, { home, hostname: 'lab' });
  assert.deepEqual(patch.fleet, ['host-a', 'host-b']);
  assert.equal(patch.defaultClaudeProvider, 'claude-main');
  assert.equal(patch.preferredProject, 'projname');
  assert.equal(patch.hermesReadOnlyHostPattern, 'lab|bench');
  assert.equal(patch.timezone, 'UTC');
  assert.equal(patch.localModelProviderId, 'local-model');
  assert.equal(patch.localModelLabel, 'Local');
  assert.equal(patch.localModelModelPattern, 'local-model');
  assert.equal(patch.seat.emailDomain, 'example.test');
  assert.equal(patch.seat.authToken, 'placeholder');
  assert.equal(patch.seat.namePattern, '^(seat[0-9]+)$');
  assert.deepEqual(patch.rotationDeny.suspended, ['s1']);
  assert.equal(patch.healthHostDefault, 'health-host');
  assert.equal(patch.accountIdPattern, '^claude-(seat[0-9]+)$');
  assert.equal(patch.jobs.unitsBin, 'units');
  assert.deepEqual(patch.jobs.gatewayNames, ['one', 'two']);
  assert.equal(patch.jobs.gatewayBin, 'restart-gw');
  assert.equal(patch.jobs.criticalPattern, '^(gateway|watch)$');
  assert.equal(patch.launchd.rotorLabel, 'com.example.rotor');
  assert.equal(patch.launchd.tunnelLabel, 'com.example.tunnel');
  assert.equal(patch.launchd.somaxconnLabel, 'com.example.somaxconn');
  assert.equal(patch._profile, 'lab');
});

test('maybeImportLegacy does nothing without a legacy home', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3tui-nolegacy-'));
  process.env.T3TUI_NO_LEGACY = '0';
  process.env.T3TUI_HOME = dir;
  process.env.T3TUI_CONFIG_DIR = path.join(dir, 'config');
  process.env.T3TUI_LOCAL_FILE = path.join(dir, 'config', 'local.json');
  resetLocalCache();
  const r = maybeImportLegacy();
  assert.equal(r.skipped, 'no-legacy-home');
  assert.equal(fs.existsSync(process.env.T3TUI_LOCAL_FILE), false);
  process.env.T3TUI_NO_LEGACY = '1';
});
