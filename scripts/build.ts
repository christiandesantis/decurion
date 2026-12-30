/**
 * Builds the package into dist: agents.js, which is the whole command, the two scripts that it has
 * others run (remote.cjs is what is sent to another machine, see src/reach/bundle.ts), index.js with
 * the types of the JSON, and gate.js and worker.js, the two halves of the link. The road between machines is
 * the package in link/, built here too.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { build, type BuildOptions, type Metafile } from 'esbuild';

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
  entryPoints: {
    agents: 'src/agents.ts',
    index: 'src/index.ts',
    'on-account': 'src/harness/claude/on-account.ts',
    worker: 'src/link/main.ts',
  },
  outdir: 'dist',
  format: 'esm',
  sourcemap: true,
  sourcesContent: false,
});

const gate = await build({
  ...common,
  entryPoints: ['src/gate/main.ts'],
  outfile: 'dist/gate.js',
  format: 'esm',
  sourcemap: true,
  sourcesContent: false,
  metafile: true,
});

const remote = await build({
  ...common,
  entryPoints: ['src/host/main.ts'],
  outfile: 'dist/remote.cjs',
  format: 'cjs', // what Node takes a script from stdin for
  define: { 'import.meta.url': '""' }, // there it has no file, which is how it can tell
  metafile: true,
});

// The second package, when what it needs is installed (npm ci --prefix link). Only types come from here.
if (existsSync(path.join(root, 'link', 'node_modules')))
  await build({
    ...common,
    entryPoints: ['link/src/index.ts'],
    outfile: 'link/dist/index.js',
    format: 'esm',
    packages: 'external',
  });

/** These two stand alone on purpose: one goes to another machine, one guards this one. */
function madeOf(metafile: Metafile, folders: RegExp): void {
  const foreign = Object.keys(metafile.inputs).filter((file) => !folders.test(file));
  if (foreign.length)
    throw new Error(`${foreign.join(', ')} must not be in ${Object.keys(metafile.outputs).join(', ')}`);
}

madeOf(remote.metafile, /^src\/(host|harness|util)\//);
madeOf(gate.metafile, /^src\/(gate|util)\//);
