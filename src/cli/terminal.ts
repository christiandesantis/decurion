/** The terminal of the person: asking, and running a program in it. */

import cp from 'node:child_process';
import net from 'node:net';
import readline from 'node:readline';

import type { Argv } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { shq } from '../util/text.ts';
import type { Fleet } from '../reach/index.ts';
import { sshAlias, sshProgram } from '../reach/ssh.ts';

/** Whether a person is at this terminal. */
export function interactive(deps: { tty?: boolean | undefined }): boolean {
  return deps.tty ?? (process.stdin.isTTY && process.stdout.isTTY);
}

/** What to run in a terminal here for something that runs in one of a host; `dir` is the folder on another host. */
export function terminalArgv(
  where: string,
  argv: Argv,
  deps: Fleet & { platform: NodeJS.Platform },
  dir: string | null = null,
): Argv {
  if (where === deps.here) return argv;
  const line = `cd ${dir ? shq(dir) : '~'} && ${argv.map(shq).join(' ')}`;
  return [sshProgram(deps.platform), '-t', sshAlias(deps.hosts, where), line];
}

/** Read one line from the terminal. */
export function defaultAsk(question: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // A pipe that a program holds open would keep this one alive after the answer.
    const pipe = process.stdin instanceof net.Socket ? process.stdin : null;
    pipe?.ref();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const stop = () => {
      rl.close();
    };
    rl.once('close', () => {
      pipe?.unref();
      signal?.removeEventListener('abort', stop);
      reject(new Failure('refused: there was no answer', 'refused')); // after an answer this does nothing
    });
    signal?.addEventListener('abort', stop);
    rl.question(question, (answer) => {
      resolve(answer);
      rl.close();
    });
    if (signal?.aborted) stop();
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
