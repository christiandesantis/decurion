/** One command on another host over ssh, never with a question: a host that wants a password is not reached. */

import cp from 'node:child_process';
import path from 'node:path';

import type { HostConfig } from '../host/config.ts';
import { findExe, type Env, type Ran } from '../util/programs.ts';

const SSH_OPTS = [
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=3',
  '-o',
  'ServerAliveInterval=5',
  '-o',
  'ServerAliveCountMax=2',
];

/** The ssh destination of a host name. */
export function sshAlias(hosts: readonly HostConfig[], name: string): string {
  return hosts.find((x) => x.name === name)?.ssh ?? name;
}

/**
 * The remote shell command: find node, which a non-interactive shell may not have on PATH, and
 * run the script from stdin with the request as its one argument.
 * @param b64 the request
 */
export function remoteCommand(b64: string): string {
  return (
    'for n in node "$HOME/.local/bin/node" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do ' +
    `if command -v "$n" >/dev/null 2>&1; then exec "$n" - ${b64}; fi; done; ` +
    'echo "agents: no node on this host" >&2; exit 127'
  );
}

/** The `ssh` to run: on Windows its full path, because Windows looks for a bare name in the current folder first. */
export function sshProgram(platform: NodeJS.Platform = process.platform, env: Env = process.env): string {
  return platform === 'win32'
    ? findExe('ssh', env, [path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')])
    : 'ssh';
}

/** Runs one command on another host. */
export type Ssh = (alias: string, command: string, input: string, timeoutMs: number) => Promise<Ran>;

/** Run ssh with stdin, collecting output. */
export const ssh: Ssh = (alias, command, input, timeoutMs) =>
  new Promise((resolve) => {
    const child = cp.spawn(sshProgram(), [...SSH_OPTS, alias, command], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      stderr += `\ntimed out after ${Math.round(timeoutMs / 1000)} s`;
      child.kill('SIGKILL');
    }, timeoutMs);
    // As text, so that a letter that comes in two pieces stays one.
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
    });
    child.on('error', (e) => {
      stderr += e.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 255, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
