/**
 * How a command works on a host where nothing of this package is installed: src/host/main.ts and all
 * it needs are one script, made when the package is built, and sent to `node -` over ssh together
 * with the request. So every host runs the version of the one that asks, and there is nothing to
 * update. What is in it may use src/host, src/harness, src/util and what comes with Node, and nothing
 * else.
 */

import fs from 'node:fs';

const FILE = new URL('../../dist/remote.cjs', import.meta.url);

let script: string | null = null;

/** The script. `node - <request>` runs it from its stdin and prints the answer. */
export function bundle(): string {
  script ??= fs.readFileSync(FILE, 'utf8');
  return script;
}
