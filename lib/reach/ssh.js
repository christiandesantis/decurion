'use strict';

/** One command on another host over ssh, never with a question: a host that wants a password is not reached. */

const cp = require('node:child_process');
const path = require('node:path');

const { findExe } = require('../util/programs');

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
function sshAlias(hosts, name) {
  const h = hosts.find((x) => x.name === name);
  return h ? h.ssh : name;
}

/**
 * The remote shell command: find node, which a non-interactive shell may not have on PATH, and
 * run the script from stdin with the request as its one argument.
 * @param {string} b64 the request
 */
function remoteCommand(b64) {
  return (
    'for n in node "$HOME/.local/bin/node" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do ' +
    `if command -v "$n" >/dev/null 2>&1; then exec "$n" - ${b64}; fi; done; ` +
    'echo "agents: no node on this host" >&2; exit 127'
  );
}

/** The `ssh` to run: on Windows its full path, because Windows looks for a bare name in the current folder first. */
function sshProgram(platform = process.platform, env = process.env) {
  return platform === 'win32'
    ? findExe('ssh', env, [path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')])
    : 'ssh';
}

/** Run ssh with stdin, collecting output; resolves {code, stdout, stderr}. */
function ssh(alias, command, input, timeoutMs) {
  return new Promise((resolve) => {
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
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', (e) => {
      stderr += e.message;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code === null ? 255 : code, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

module.exports = { sshAlias, remoteCommand, sshProgram, ssh };
