import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { maybeImportLegacy, resolveLegacyHome } from '../lib/legacy-import.mjs';
import { defaultPrefix, loadLocal, prefixFromInvoked, resetLocalCache } from '../lib/local-config.mjs';
import { remoteUpdateCommand } from '../lib/release.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forbidden = ['.' + 'agentik', 'm' + 'b-'];

function isolated(dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3tui-prefix-'))) {
  process.env.T3TUI_HOME = dir;
  process.env.T3TUI_CONFIG_DIR = path.join(dir, 'config');
  process.env.T3TUI_LOCAL_FILE = path.join(dir, 'config', 'local.json');
  process.env.T3TUI_APPDIR = repo;
  delete process.env.T3TUI_PREFIX;
  delete process.env.T3TUI_LEGACY_HOME;
  delete process.env.XDG_DATA_HOME;
  resetLocalCache();
  return dir;
}

test('a new install uses the generic prefix', () => {
  isolated();
  process.env.T3TUI_NO_LEGACY = '1';
  assert.equal(resolveLegacyHome(), '');
  assert.equal(loadLocal({ refresh: true }).prefix, defaultPrefix());
  process.env.XDG_DATA_HOME = path.join(process.env.T3TUI_HOME, 'xdg');
  resetLocalCache();
  assert.equal(loadLocal({ refresh: true }).prefix, path.join(process.env.XDG_DATA_HOME, 't3tui'));
});

test('an existing install prefix is remembered from the env and then from local.json', () => {
  const dir = isolated();
  const legacy = path.join(dir, 'old-install');
  fs.mkdirSync(path.join(legacy, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'bin', 't3tui'), '');
  fs.writeFileSync(path.join(legacy, 't3s.env'), 'T3S_NAME="demo"\n');
  process.env.T3TUI_NO_LEGACY = '0';
  process.env.T3TUI_LEGACY_HOME = legacy;
  assert.equal(resolveLegacyHome(), legacy);
  const imported = maybeImportLegacy();
  assert.equal(imported.imported, true);
  const saved = JSON.parse(fs.readFileSync(process.env.T3TUI_LOCAL_FILE, 'utf8'));
  assert.equal(saved.prefix, legacy);
  const tag = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'v0.4.8'], { cwd: repo });
  if (tag.status === 0) {
    assert.equal(typeof saved.jobs?.unitsBin, 'string');
    assert.ok(saved.jobs.unitsBin.length > 0);
  }
  process.env.T3TUI_PREFIX = path.join(dir, 'somewhere-else');
  resetLocalCache();
  assert.equal(loadLocal({ refresh: true }).prefix, legacy);
  process.env.T3TUI_NO_LEGACY = '1';
});

test('the launcher rule is the parent of bin', () => {
  assert.equal(prefixFromInvoked('/var/installs/example/bin/t3tui'), '/var/installs/example');
  assert.equal(prefixFromInvoked('/var/installs/example/t3tui'), '');
  const cmd = remoteUpdateCommand('.config/t3tui/release');
  assert.match(cmd, /\$prefix\/bin\/t3tui/);
  for (const needle of forbidden) assert.equal(cmd.includes(needle), false);
});

test('tracked files do not contain the private install prefix or jobs command prefix', () => {
  const listed = execFileSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard'], { cwd: repo, encoding: 'buffer' });
  const files = listed.toString('utf8').split('\0').filter(Boolean);
  const hits = [];
  for (const rel of files) {
    const file = path.join(repo, rel);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of forbidden) if (text.includes(needle)) hits.push(rel);
  }
  assert.deepEqual(hits, []);
});

test('remote update command also looks for a legacy launcher symlink', async () => {
  const { remoteUpdateCommand } = await import('../lib/release.mjs');
  const c = remoteUpdateCommand('.config/t3tui/release');
  assert.match(c, /os\.listdir/);
  assert.match(c, /update --bundle/);
});
