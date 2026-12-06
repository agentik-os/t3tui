import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { FEATURES, FOLLOW_UPS, PROVIDERS, status } from '../lib/provider-matrix.mjs';

const ALLOWED = new Set(['supported', 'partial', 'missing']);

test('every provider has every feature', () => {
  assert.ok(PROVIDERS.length >= 11);
  for (const p of PROVIDERS) {
    for (const f of FEATURES) {
      assert.ok(ALLOWED.has(p.row[f]), `${p.id} ${f}`);
      assert.equal(status(p.id, f), p.row[f]);
    }
  }
  assert.equal(status('nope', 'session'), 'missing');
  assert.ok(FOLLOW_UPS.length >= 5);
});

test('docs/PROVIDERS.md names each provider', () => {
  const doc = fs.readFileSync(new URL('../docs/PROVIDERS.md', import.meta.url), 'utf8');
  for (const p of PROVIDERS) assert.ok(doc.includes(p.name), p.name);
  for (const f of FEATURES) assert.ok(doc.toLowerCase().includes(f === 'mcp' ? 'mcp' : f.slice(0, 4)) || doc.includes(f), f);
});
