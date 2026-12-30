/** The terminal of the person: asking, and running a program in it. */

import cp from 'node:child_process';
import readline from 'node:readline';

import * as harness from '../harness/index.ts';
import type { RootRef } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { shq } from '../util/text.ts';
import type { Fleet } from '../reach/index.ts';
import { sshAlias, sshProgram } from '../reach/ssh.ts';

/** Whether a person is at this terminal. */
export function interactive(deps: { tty?: boolean | undefined }): boolean {
  return deps.tty ?? (process.stdin.isTTY && process.stdout.isTTY);
}

/** The program and arguments that run the harness on an account of a host, for a terminal; `dir` is the folder on another host. */
export function harnessArgv(
  where: string,
  root: RootRef,
  bin: string,
  args: readonly string[],
  deps: Fleet & { platform: NodeJS.Platform },
  dir: string | null = null,
): [string, ...string[]] {
  if (where === deps.here) return harness.accountArgv(root, deps.platform, [bin, ...args]);
  const words = harness.accountArgv(root, 'linux', [bin, ...args]);
  return [
    sshProgram(deps.platform),
    '-t',
    sshAlias(deps.hosts, where),
    `cd ${dir ? shq(dir) : '~'} && ${words.map(shq).join(' ')}`,
  ];
}

/** Read one line from the terminal. */
export function defaultAsk(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

/** Run a program on this terminal and wait for it. */
export function defaultSpawn(bin: string, args: readonly string[], opts: { cwd?: string } = {}): number {
  // On Windows Ctrl+C reaches every program on the terminal; this one has to outlive the one it runs.
  if (process.platform === 'win32') process.on('SIGINT', () => {});
  const r = cp.spawnSync(bin, args, { stdio: 'inherit', cwd: opts.cwd });
  if (r.error) throw new Failure(`could not run ${bin}: ${r.error.message}`);
  return r.status ?? 1;
}
