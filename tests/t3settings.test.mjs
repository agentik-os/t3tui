import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { get, list, reset, set, CATALOG, RUNTIME_MODES } from '../lib/t3settings.mjs';

function opts() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3tui-set-'));
  return { home: dir, t3home: path.join(dir, 't3'), cfgdir: path.join(dir, 'cfg') };
}

test('catalog keys are unique and list shows defaults', () => {
  const keys = CATALOG.map(e => e.key);
  assert.equal(new Set(keys).size, keys.length);
  const rows = list(opts());
  const mode = rows.find(r => r.key === 'defaultRuntimeMode');
  assert.equal(mode.value, 'full-access');
  assert.equal(mode.source, 'default');
  assert.ok(RUNTIME_MODES.includes(mode.value));
});

test('set, get and reset a server enum and a boolean', () => {
  const o = opts();
  const wrote = set('defaultRuntimeMode', 'auto', o);
  assert.equal(wrote.value, 'auto');
  assert.equal(get('defaultRuntimeMode', o).source, 'settings');
  assert.equal(get('keepAwakeWhileAgentsWork', o).value, true);
  set('keepAwakeWhileAgentsWork', 'off', o);
  assert.equal(get('keepAwakeWhileAgentsWork', o).value, false);
  reset('defaultRuntimeMode', o);
  assert.equal(get('defaultRuntimeMode', o).source, 'default');
  const raw = JSON.parse(fs.readFileSync(path.join(o.t3home, 'userdata/settings.json'), 'utf8'));
  assert.equal(raw.defaultRuntimeMode, undefined);
  assert.equal(raw.keepAwakeWhileAgentsWork, false);
});

test('model selection and project override validate', () => {
  const o = opts();
  set('defaultModelSelection', 'codex gpt-5', o);
  assert.deepEqual(get('defaultModelSelection', o).value, { instanceId: 'codex', model: 'gpt-5' });
  set('defaultRuntimeMode', 'approval-required', { ...o, project: 'project-1' });
  const file = JSON.parse(fs.readFileSync(path.join(o.t3home, 'userdata/settings.json'), 'utf8'));
  assert.equal(file.projectSettingsOverrides['project-1'].defaultRuntimeMode, 'approval-required');
  assert.equal(get('defaultRuntimeMode', o).value, 'full-access');
  assert.throws(() => set('defaultRuntimeMode', 'root', o), /attendu/);
  assert.throws(() => set('cloudSpeechCredentials', 'x', o), /inconnu/);
  assert.throws(() => set('provider.codex.apiKey', 'x', o), /inconnu/);
});

test('t3tui effort and keybindings round-trip', () => {
  const o = opts();
  set('defaultEffort', 'high', o);
  assert.equal(get('defaultEffort', o).value, 'high');
  reset('defaultEffort', o);
  assert.equal(get('defaultEffort', o).value, '');
  set('keybindings', JSON.stringify([{ key: 'mod+g', command: 'terminal.toggle' }]), o);
  assert.equal(get('keybindings', o).value.length, 1);
  reset('keybindings', o);
  assert.equal(fs.existsSync(path.join(o.t3home, 'userdata/keybindings.json')), false);
});

test('provider enabled flag is editable', () => {
  const o = opts();
  set('provider.codex.enabled', 'false', o);
  assert.equal(get('provider.codex.enabled', o).value, false);
  const file = JSON.parse(fs.readFileSync(path.join(o.t3home, 'userdata/settings.json'), 'utf8'));
  assert.equal(file.providerInstances.codex.enabled, false);
});
