/** The files of this package that are run by themselves, as scripts/build.ts makes them. */

import { fileURLToPath } from 'node:url';

type Part = 'agents.js' | 'on-account.js' | 'remote.cjs' | 'worker.js' | '../package.json';

/** Whether this runs from a file of the package. On another machine it came over ssh and there is none. */
export function isInstalled(): boolean {
  return Boolean(import.meta.url);
}

/** Where a part lies: next to this program, which is one file, or in `dist` when src is run as it is. */
export function partOf(name: Part): string {
  const here = new URL('.', import.meta.url);
  return fileURLToPath(new URL(name, here.pathname.endsWith('/src/util/') ? new URL('../../dist/', here) : here));
}
