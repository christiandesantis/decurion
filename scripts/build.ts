/**
 * Builds the package into dist: agents.js, which is the whole command, the two scripts that it has
 * others run (remote.cjs is what is sent to another machine, see src/reach/bundle.ts), and index.js
 * with the types of the JSON.
 */

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { build, type BuildOptions } from 'esbuild';

const root = path.join(import.meta.dirname, '..');
rmSync(path.join(root, 'dist'), { recursive: true, force: true });

const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');
execFileSync(process.execPath, [tsc, '--project', path.join(root, 'tsconfig.build.json')], { stdio: 'inherit' });

const common: BuildOptions = {
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  target: 'node22', // the oldest one supported
  legalComments: 'none',
  logLevel: 'warning',
};

await build({
  ...common,
  entryPoints: { agents: 'src/agents.ts', index: 'src/index.ts', 'on-account': 'src/harness/claude/on-account.ts' },
  outdir: 'dist',
  format: 'esm',
  sourcemap: true,
  sourcesContent: false,
});

const { metafile } = await build({
  ...common,
  entryPoints: ['src/host/main.ts'],
  outfile: 'dist/remote.cjs',
  format: 'cjs', // what Node takes a script from stdin for
  define: { 'import.meta.url': '""' }, // there it has no file, which is how it can tell
  metafile: true,
});

const foreign = Object.keys(metafile.inputs).filter((file) => !/^src\/(host|harness|util)\//.test(file));
if (foreign.length) throw new Error(`these are not for another machine: ${foreign.join(', ')}`);
