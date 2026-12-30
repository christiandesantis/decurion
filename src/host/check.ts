/** Whether this host is ready: each harness installed and new enough, and each account signed in. */

import fs from 'node:fs';

import { harnessOf } from '../harness/index.ts';
import { configPath } from './config.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import { harnessesHere, problemsHere } from './list.ts';
import type { Answers } from './protocol.ts';

/** `signedIn` is null when the harness did not say, `config` when there is no config file. */
export async function check(h: Host): Promise<Answers['check']> {
  const config = configPath(h.home, h.env, h.platform);
  const problems = problemsHere(h);
  const accounts: Extract<Answers['check'], { accounts: unknown }>['accounts'] = [];
  for (const root of roots(h)) {
    const harness = harnessOf(root);
    const signedIn = problems.has(harness.id) ? null : await harness.signedIn(h, root);
    accounts.push({
      account: root.account,
      harness: harness.id,
      dir: root.dir,
      signedIn,
      login: harness.signIn(h, root),
    });
  }
  return {
    harnesses: harnessesHere(h).map((harness) => {
      const { id, name, minimum, preview } = harness;
      const problem = problems.get(id)?.message ?? null;
      const version = problem === null ? harness.version(h) : null;
      return { id, name, program: h.programs[id], version, minimum, preview, problem };
    }),
    accounts,
    config: fs.existsSync(config) ? config : null,
    state: h.stateDir,
  };
}
