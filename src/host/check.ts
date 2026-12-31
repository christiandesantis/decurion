/** Whether this host is ready: each harness installed and new enough, and each account signed in. */

import fs from 'node:fs';

import { harnessOf } from '../harness/index.ts';
import { configPath } from './config.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import { harnessesHere } from './list.ts';
import type { Answers } from './protocol.ts';

/** `signedIn` is null when the harness did not say, `config` when there is no config file. */
export function check(h: Host): Answers['check'] {
  const config = configPath(h.home, h.env, h.platform);
  return {
    harnesses: harnessesHere(h).map((harness) => ({
      id: harness.id,
      name: harness.name,
      program: h.programs[harness.id],
      version: harness.version(h),
      minimum: harness.minimum,
    })),
    accounts: roots(h).map((root) => ({
      account: root.account,
      dir: root.dir,
      signedIn: harnessOf(root).signedIn(h, root),
      login: harnessOf(root).signIn(h, root),
    })),
    config: fs.existsSync(config) ? config : null,
    state: h.stateDir,
  };
}
