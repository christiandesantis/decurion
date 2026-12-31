/**
 * Builds and packs what is released, and checks it: `npm run package -- <folder>` leaves decurion.tgz,
 * decurion-link.tgz and their checksums there, as a release on GitHub has them. Fails when a package holds a
 * file that it should not, or lacks one that it needs.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { fields, items, parseJson, text } from '../src/util/unknown.ts';

const root = path.join(import.meta.dirname, '..');
const to = path.resolve(process.argv[2] ?? path.join(root, 'dist'));

// npm is a script on Windows, so its own file is run instead; npm names it to what it starts.
const npm = process.env.npm_execpath;
if (!npm) throw new Error('run it with npm: npm run package');

interface Wanted {
  folder: string;
  name: string;
  may: RegExp[];
  must: string[];
}

const PACKAGES: Wanted[] = [
  {
    folder: root,
    name: 'decurion',
    may: [
      /^(package\.json|README\.md|LICENSE|CHANGELOG\.md|DESIGN\.md)$/,
      /^docs\/[a-z]+\.md$/,
      /^skills\/[a-z-]+\/SKILL\.md$/,
      /^dist\/(agents|index|on-account|gate|worker)\.js(\.map)?$/,
      /^dist\/remote\.cjs$/,
      /^dist\/([a-z]+\/)?[a-z-]+\.d\.ts$/,
    ],
    must: [
      'LICENSE',
      'README.md',
      'dist/agents.js',
      'dist/index.d.ts',
      'dist/remote.cjs',
      'dist/worker.js',
      'dist/output/schema.d.ts',
    ],
  },
  {
    folder: path.join(root, 'link'),
    name: 'decurion-link',
    may: [/^(package\.json|README\.md|LICENSE|dist\/index\.js)$/],
    must: ['LICENSE', 'README.md', 'dist/index.js'],
  },
];

/** The version in a package.json, and what it needs at run time. */
function manifestOf(folder: string) {
  const { version, dependencies } = fields(parseJson(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')));
  return { version, dependencies: fields(dependencies) };
}

const [main, link] = PACKAGES.map(({ folder }) => manifestOf(folder));
if (main?.version !== link?.version) throw new Error('the two packages have to have the same version');
if (Object.keys(main?.dependencies ?? {}).length) throw new Error('the main package needs nothing but Node');
for (const [name, version] of Object.entries(link?.dependencies ?? {}))
  if (!/^\d+\.\d+\.\d+$/.test(text(version) ?? '')) throw new Error(`${name} has to be pinned to one version`);

fs.mkdirSync(to, { recursive: true });
for (const { folder, name, may, must } of PACKAGES) {
  // The second is built with the first, which happens before the first is packed.
  const said = execFileSync(process.execPath, [npm, 'pack', '--json', '--pack-destination', to], {
    cwd: folder,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const packed = fields(items(parseJson(said.slice(said.indexOf('[\n'))))[0]);
  const files = items(packed.files).map((f) => text(fields(f).path) ?? '');
  const wrong = files.filter((f) => !may.some((m) => m.test(f)));
  const missing = must.filter((f) => !files.includes(f));
  if (wrong.length || missing.length)
    throw new Error(
      `${name} holds ${wrong.join(', ') || 'nothing wrong'} and lacks ${missing.join(', ') || 'nothing'}`,
    );

  const tarball = path.join(to, `${name}.tgz`);
  fs.renameSync(path.join(to, text(packed.filename) ?? ''), tarball);
  const sum = createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
  fs.writeFileSync(`${tarball}.sha256`, `${sum}  ${name}.tgz\n`);
  process.stdout.write(`${tarball}: ${files.length} files, ${Number(packed.size)} bytes, sha256 ${sum}\n`);
}
