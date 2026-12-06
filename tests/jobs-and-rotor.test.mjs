import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { jobsTarget, reportAllowed, unit } from '../lib/mbjobs.mjs';
import { denyReason, loadRotation } from '../lib/rotor.mjs';
import { resetLocalCache } from '../lib/local-config.mjs';

function isolated() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3tui-rot-'));
  process.env.T3TUI_NO_LEGACY = '1';
  process.env.T3TUI_HOME = dir;
  process.env.T3TUI_CONFIG_DIR = path.join(dir, 'config');
  process.env.T3TUI_LOCAL_FILE = path.join(dir, 'config', 'local.json');
  process.env.T3TUI_ROTATION_FILE = path.join(dir, 'config', 'rotation.json');
  resetLocalCache();
  return dir;
}

test('jobs stay off until configured', () => {
  isolated();
  assert.equal(jobsTarget(''), null);
  assert.equal(jobsTarget('remote-host', null), null);
});

test('jobs target follows the configured binary and report path', async () => {
  const dir = isolated();
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, 'units'), '');
  const jobs = { binDir, unitsBin: 'units', pathEntry: '$HOME/bin', gatewayBin: 'gw', gatewayNames: ['main'], reportDir: path.join(dir, 'logs'), reportPrefix: 'report-' };
  const tg = jobsTarget('', jobs);
  assert.equal(tg.local, true);
  assert.equal(reportAllowed(path.join(dir, 'logs', 'report-1.txt'), jobs, dir), true);
  assert.equal(reportAllowed(path.join(dir, 'other', 'report-1.txt'), jobs, dir), false);
  assert.equal(reportAllowed(path.join(dir, 'logs', 'notes.txt'), jobs, dir), false);
  await assert.rejects(() => unit(tg, 'nope', 'ok'), /refusée/);
  await assert.rejects(() => unit(tg, 'start', '../x'), /refusé/);
});

test('rotation deny comes from config and is empty by default', () => {
  const dir = isolated();
  assert.equal(denyReason('s1'), null);
  fs.mkdirSync(path.dirname(process.env.T3TUI_LOCAL_FILE), { recursive: true });
  fs.writeFileSync(process.env.T3TUI_LOCAL_FILE, JSON.stringify({ rotationDeny: { suspended: ['s1'] } }));
  resetLocalCache();
  assert.equal(denyReason('s1'), 'suspended');
  assert.equal(denyReason('s2'), null);
  fs.writeFileSync(process.env.T3TUI_ROTATION_FILE, JSON.stringify({
    enabled: true, chain: [{ provider: 'claude-s1', account: 's1' }], allow: ['s1'], health: { via: 'local', host: '' },
  }));
  resetLocalCache();
  assert.equal(denyReason('s1', loadRotation()), null);
  assert.equal(loadRotation().missing, undefined);
  assert.equal(dir.length > 0, true);
});

test('a stale proxy snapshot is unknown, not an expired login', async () => {
  isolated();
  const { acctStatus } = await import('../lib/rotor.mjs');
  const old = Date.now() / 1000 - 3 * 3600;
  const h = { ok: true, updated_at: old, stale: true, ageSec: 3 * 3600, threshold: 95, accounts: { acctA: { token_ok: false, h5: 10, week: 20, polled_at: old } } };
  const s = acctStatus('acctA', h, { moved: {}, handled: {}, limited: {} }, { chain: [] });
  assert.equal(s.ok, true);
  assert.equal(s.unknown, true);
  assert.match(s.why, /périmé/);
});

test('fresh readings still flag limits', async () => {
  isolated();
  const { acctStatus } = await import('../lib/rotor.mjs');
  const now = Date.now() / 1000;
  const h = { ok: true, updated_at: now, threshold: 95, accounts: { a: { token_ok: true, h5: 96, week: 10, polled_at: now, reset_h5: now + 60 } } };
  const s = acctStatus('a', h, { moved: {}, handled: {}, limited: {} }, { chain: [] });
  assert.equal(s.ok, false);
  assert.match(s.why, /5 h/);
});

test('pins are stored per thread and expire', async () => {
  const dir = isolated();
  const { pinThread, unpinThread, loadPins } = await import('../lib/rotor.mjs');
  pinThread('t-1', 'claude-seat-a', 1);
  assert.equal(loadPins()['t-1']?.to, 'claude-seat-a');
  unpinThread('t-1');
  assert.equal(loadPins()['t-1'], undefined);
  void dir;
});
