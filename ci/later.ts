/**
 * Builds an invented later version of this one: `node ci/later.ts <folder>`. It has a word, a reason and a key
 * that this one does not know, and speaks one more version of the calls. ci/link.ts then runs the two against
 * each other.
 */

import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const to = path.resolve(process.argv[2] ?? path.join(ROOT, 'dist-later'));

for (const part of ['src', 'scripts', 'link', 'package.json', 'tsconfig.json', 'tsconfig.build.json'])
  fs.cpSync(path.join(ROOT, part), path.join(to, part), { recursive: true, dereference: false });
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(to, 'node_modules'), 'junction');

function change(file: string, before: string, after: string): void {
  const whole = path.join(to, file);
  const text = fs.readFileSync(whole, 'utf8');
  if (!text.includes(before)) throw new Error(`${file} does not have ${before}`);
  fs.writeFileSync(whole, text.replace(before, after));
}

change('src/harness/types.ts', "'cloud', 'unknown'] as const", "'cloud', 'tablet', 'unknown'] as const");
change('src/gate/calls.ts', 'newest: 1', 'newest: 2');
change(
  'src/host/list.ts',
  'roots: rs.map(rootRef), sessions, errors };',
  "roots: rs.map(rootRef), sessions: sessions.map((s) => ({ ...s, origin: 'tablet', costs: 3 })), errors };",
);
change('package.json', '"version": "', '"version": "9.');

cp.execFileSync(process.execPath, [path.join(to, 'scripts', 'build.ts')], { stdio: 'inherit' });
process.stdout.write(`${path.join(to, 'dist', 'agents.js')}\n`);
