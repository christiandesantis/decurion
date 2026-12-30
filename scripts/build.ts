/**
 * Builds the package into dist: every file of src compiled with its types and source map, and
 * remote.cjs, the one script that is sent to other machines (src/reach/bundle.ts).
 */

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { build } from 'esbuild';

const root = path.join(import.meta.dirname, '..');
rmSync(path.join(root, 'dist'), { recursive: true, force: true });

const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');
execFileSync(process.execPath, [tsc, '--project', path.join(root, 'tsconfig.build.json')], { stdio: 'inherit' });

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ['src/host/main.ts'],
  outfile: 'dist/remote.cjs',
  bundle: true,
  format: 'cjs', // what Node takes a script from stdin for
  platform: 'node',
  target: 'node22',
  legalComments: 'none',
  define: { 'import.meta.url': '""' }, // it has no file there, which is how it can tell
  metafile: true,
  logLevel: 'warning',
});

const foreign = Object.keys(metafile.inputs).filter((file) => !/^src\/(host|harness|util)\//.test(file));
if (foreign.length) throw new Error(`these are not for another machine: ${foreign.join(', ')}`);
