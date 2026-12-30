'use strict';

/** The terminal of the person: asking, and running a program in it. */

const cp = require('node:child_process');

const harness = require('../harness');
const { Failure } = require('../util/errors');
const { shq } = require('../util/text');
const { sshAlias, sshProgram } = require('../reach/ssh');

/** Whether a person is at this terminal. */
function interactive(deps) {
  return deps.tty !== undefined ? deps.tty : Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/** The program and arguments that run the harness on an account of a host, for a terminal; `dir` is the folder on another host. */
function harnessArgv(where, root, bin, args, deps, dir = null) {
  if (where === deps.here) return [...harness.accountArgv(root, deps.platform), bin, ...args];
  const words = [...harness.accountArgv(root, 'linux'), bin, ...args];
  return [
    sshProgram(deps.platform),
    '-t',
    sshAlias(deps.hosts, where),
    `cd ${dir ? shq(dir) : '~'} && ${words.map(shq).join(' ')}`,
  ];
}

/** Read one line from the terminal. */
function defaultAsk(question) {
  const readline = require('node:readline');
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

/** Run a program on this terminal and wait for it. */
function defaultSpawn(bin, args, opts = {}) {
  // On Windows Ctrl+C reaches every program on the terminal; this one has to outlive the one it runs.
  if (process.platform === 'win32') process.on('SIGINT', () => {});
  const r = cp.spawnSync(bin, args, { stdio: 'inherit', cwd: opts.cwd });
  if (r.error) throw new Failure(`could not run ${bin}: ${r.error.message}`);
  return r.status === null ? 1 : r.status;
}

module.exports = { interactive, harnessArgv, defaultAsk, defaultSpawn };
