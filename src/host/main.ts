/**
 * `node remote.cjs <base64 request>`: one request as a process of its own. On another host this is what
 * arrives over ssh, with all it needs in one script (see scripts/build.ts).
 */

import { cli } from './index.ts';

void cli(process.argv.slice(2));
