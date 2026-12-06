// Syntax-check every tracked JavaScript module. This is the typecheck stand-in:
// the program is plain Node, with no TypeScript project.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const listed = spawnSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard'], { cwd: root, encoding: 'buffer' });
const files = listed.stdout.toString('utf8').split('\0').filter(f => f.endsWith('.mjs') || f.endsWith('.js'));
let failed = 0;
for (const rel of files) {
  if (!fs.existsSync(path.join(root, rel))) continue;
  const r = spawnSync(process.execPath, ['--check', rel], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) { failed++; process.stderr.write(r.stderr || r.stdout || `${rel} failed\n`); }
}
if (failed) { console.error(`${failed} file(s) failed node --check`); process.exit(1); }
console.log(`node --check: ${files.length} files`);
