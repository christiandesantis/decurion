/** Whether this host is ready: each harness installed and new enough, and each account signed in. */

import fs from 'node:fs';
import path from 'node:path';

import { harnessOf } from '../harness/index.ts';
import { configPath, linkFolders } from './config.ts';
import { readJson } from '../util/files.ts';
import { fields, text } from '../util/unknown.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import { harnessesHere, problemsHere } from './list.ts';
import type { Answers } from './protocol.ts';

/** The public half of this machine's key for the link, by which it is known as the same one over ssh; null without one. */
function linkKey(h: Host): string | null {
  return text(fields(readJson(path.join(linkFolders(h.stateDir).gate, 'key.json'))).id);
}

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
    link: linkKey(h),
  };
}
