'use strict';

/**
 * How a command works on a host where nothing of this package is installed: the files that answer a
 * request there are read here, joined into one script, and sent to `node -` over ssh together with
 * the request. So every host runs the version of the one that asks, and there is nothing to update.
 *
 * The files are those that lib/host/index.js needs, found by following their `require`s: lib/host,
 * lib/harness and lib/util. They may use each other and what comes with Node, and nothing else.
 */

const fs = require('node:fs');
const path = require('node:path');

const LIB = path.join(__dirname, '..');
const ENTRY = 'host/index.js';

/** The file of this package that `require(name)` in the file `from` means; both below lib. */
function fileOf(name, from) {
  const id = path.posix.join(path.posix.dirname(from), name);
  return fs.existsSync(path.join(LIB, `${id}.js`)) ? `${id}.js` : `${id}/index.js`;
}

/**
 * The files the entry needs, itself first.
 * @returns {Map<string, { source: string, links: Record<string, string> }>} by their place below lib, with what each name they require means
 */
function filesNeeded() {
  const files = new Map();
  const add = (id) => {
    if (files.has(id)) return;
    const source = fs.readFileSync(path.join(LIB, id), 'utf8');
    const names = [...source.matchAll(/require\('(\.{1,2}\/[^']+)'\)/g)].map((m) => m[1]);
    const links = Object.fromEntries(names.map((name) => [name, fileOf(name, id)]));
    files.set(id, { source, links });
    Object.values(links).forEach(add);
  };
  add(ENTRY);
  return files;
}

/**
 * The files as one script. `node - <request>` runs it from its stdin and prints the answer. A file
 * that was sent this way has no `__filename`, which is how it can tell.
 */
function bundle() {
  const files = [...filesNeeded()].map(
    ([id, { source, links }]) =>
      `${JSON.stringify(id)}: [${JSON.stringify(links)}, (module, require, __filename, __dirname) => {\n${source}\n}],`,
  );
  return `const files = {
${files.join('\n')}
};
const loaded = {};
const load = (id) => {
  if (!loaded[id]) {
    const [links, run] = files[id];
    loaded[id] = { exports: {} };
    run(loaded[id], (name) => (links[name] ? load(links[name]) : require(name)));
  }
  return loaded[id].exports;
};
load(${JSON.stringify(ENTRY)}).cli(process.argv.slice(2));
`;
}

module.exports = { filesNeeded, bundle };
