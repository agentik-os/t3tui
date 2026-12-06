import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNative, nativeEntry, NATIVE_DEFAULTS } from '../lib/native-cli.mjs';

const which = b => ({ grok: '/x/bin/grok', opencode: '/x/bin/opencode', 'kiro-cli': '/x/bin/kiro-cli' })[b] || null;

test('defaults: resume uses the native session id', () => {
  assert.deepEqual(buildNative('grok', 'grok', {}, which, { sid: 'abc' }), { bin: '/x/bin/grok', args: ['--resume', 'abc'], label: 'Grok Build' });
  assert.deepEqual(buildNative('opencode', 'opencode', {}, which, { sid: 's1', model: 'm' }).args, ['--session', 's1', '--model', 'm']);
});
test('no resume flag: new session launches, existing thread keeps the chat view', () => {
  assert.deepEqual(buildNative('kiro', 'kiro', {}, which, {}).args, ['chat']);
  assert.equal(buildNative('kiro', 'kiro', {}, which, { sid: 'abc' }), null);
});
test('missing binary or unknown driver gives null', () => {
  assert.equal(buildNative('pi', 'pi', {}, which, {}), null);
  assert.equal(buildNative('cursor', 'cursor', {}, which, {}), null);
});
test('user map overrides by instance id, then driver; false disables', () => {
  const um = { cursor: { bin: ['grok'], resume: ['--resume', '{sid}'], label: 'Grok' }, 'my-oc': { bin: '/opt/oc', args: ['--x'], resume: null }, opencode: false };
  assert.equal(buildNative('cursor', 'cursor', um, which, {}).label, 'Grok');
  assert.deepEqual(buildNative('opencode', 'my-oc', um, which, {}), { bin: '/opt/oc', args: ['--x'], label: 'OpenCode' });
  assert.equal(buildNative('opencode', 'opencode', um, which, {}), null);
});
test('bad user values are ignored, not trusted', () => {
  const e = nativeEntry('x', 'x', { x: { bin: ['y'], args: 'nope', resume: 7, model: 'a b; rm' } });
  assert.deepEqual(e, { bin: ['y'], args: [], resume: null, model: null, label: 'x' });
  assert.ok(NATIVE_DEFAULTS.grok);
});
