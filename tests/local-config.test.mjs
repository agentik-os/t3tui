import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultPrefix, loadLocal, resetLocalCache, saveLocal } from '../lib/local-config.mjs';

function isolated() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3tui-cfg-'));
  process.env.T3TUI_NO_LEGACY = '1';
  process.env.T3TUI_HOME = dir;
  process.env.T3TUI_CONFIG_DIR = path.join(dir, 'config');
  process.env.T3TUI_LOCAL_FILE = path.join(dir, 'config', 'local.json');
  delete process.env.T3TUI_PREFIX;
  delete process.env.T3TUI_LEGACY_HOME;
  delete process.env.XDG_DATA_HOME;
  resetLocalCache();
  return dir;
}

test('defaults stay generic when no local file exists', () => {
  isolated();
  const lc = loadLocal({ refresh: true });
  assert.equal(lc.defaultClaudeProvider, null);
  assert.deepEqual(lc.fleet, []);
  assert.equal(lc.jobs, null);
  assert.deepEqual(lc.rotationDeny, {});
  assert.equal(lc.seat.emailDomain, '');
  assert.equal(lc.launchd.rotorLabel, 'com.t3tui.rotor');
  assert.equal(lc.prefix, defaultPrefix());
});

test('saveLocal merges and does not drop nested seat fields', () => {
  const dir = isolated();
  saveLocal({ fleet: ['one'], seat: { emailDomain: 'example.test' } });
  resetLocalCache();
  const lc = loadLocal({ refresh: true });
  assert.deepEqual(lc.fleet, ['one']);
  assert.equal(lc.seat.emailDomain, 'example.test');
  assert.equal(lc.seat.proxyOrigin, 'http://127.0.0.1:8790');
  const mode = fs.statSync(path.join(dir, 'config', 'local.json')).mode & 0o777;
  assert.equal(mode, 0o600);
});
