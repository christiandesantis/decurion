/** Whether this host is ready: the harness installed and new enough, and each account signed in. */

import fs from 'node:fs';

import * as harness from '../harness/index.ts';
import { configPath } from './config.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import type { Answers } from './protocol.ts';

/** `signedIn` is null when the harness did not say, `config` when there is no config file. */
export function check(h: Host): Answers['check'] {
  const version = harness.programVersion(h);
  const config = configPath(h.home, h.env, h.platform);
  return {
    harness: { name: harness.NAME, program: h.program, version, minimum: harness.MIN_CLAUDE },
    accounts: roots(h).map((root) => ({
      account: root.account,
      dir: root.dir,
      signedIn: harness.signedIn(h, root),
      login: harness.loginCommand(root, h.platform),
    })),
    config: fs.existsSync(config) ? config : null,
    state: h.stateDir,
  };
}
