/** The launch agents (macOS). launchd loads what lies in their folder at login. */

import path from 'node:path';

import { Failure } from '../util/errors.ts';
import { realOrSelf } from '../util/files.ts';
import { findBin } from '../util/programs.ts';
import { APP } from '../host/config.ts';
import type { Host } from '../host/context.ts';
import type { Ran } from '../util/programs.ts';
import { keptEnv, type Manager, type Runs } from './shared.ts';

const EVERY_SECONDS = 300;
const BOOTSTRAP_TRIES = 10; // launchd may still be ending the job that a new one replaces
const BOOT_AGENT = `${APP}-boot`;
const SNAPSHOT_AGENT = `${APP}-snapshot`;

function xml(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The launch agents by file name. launchd loads both at login: `boot` runs then, and the first
 * snapshot follows five minutes later. `log` takes what goes wrong.
 * @param {{ node: string, script: string, env: Record<string, string|undefined>, log: string }} m
 */
function launchAgents({ node, script, env, log }: Runs): Record<string, string> {
  const text = (v: string) => `<string>${xml(v)}</string>`;
  const agent = (label: string, verb: string, keys: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${text(label)}
  <key>ProgramArguments</key>
  <array>
    ${[node, script, verb].map(text).join('\n    ')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${keptEnv(env)
  .map(([name, value]) => `    <key>${name}</key>\n    ${text(value)}\n`)
  .join('')}  </dict>
  <key>StandardErrorPath</key>
  ${text(log)}
${keys}</dict>
</plist>
`;
  return {
    // Without AbandonProcessGroup launchd ends what boot started, the supervisor and its sessions, once boot exits.
    [`${BOOT_AGENT}.plist`]: agent(
      BOOT_AGENT,
      'boot',
      '  <key>RunAtLoad</key>\n  <true/>\n  <key>AbandonProcessGroup</key>\n  <true/>\n',
    ),
    [`${SNAPSHOT_AGENT}.plist`]: agent(
      SNAPSHOT_AGENT,
      'snapshot',
      `  <key>StartInterval</key>\n  <integer>${EVERY_SECONDS}</integer>\n`,
    ),
  };
}

/**
 * The Node to write into a launch agent. Homebrew's lies in a folder of its version and goes with
 * the next update, so the link to it on PATH is taken where there is one.
 */
export function lastingNode(h: Host, node: string): string {
  const link = findBin('node', h.env, []);
  return link !== 'node' && realOrSelf(link) === realOrSelf(node) ? link : node;
}

function launchctl(h: Host, ...args: string[]): Ran {
  return h.exec('launchctl', args, { env: h.env, cwd: h.home });
}

function guiDomain(h: Host): string {
  return `gui/${h.uid}`;
}

export const launchd: Manager = {
  atLogin: true,
  node: lastingNode,
  former: [], // the version of the former name had none
  dir: (h) => path.join(h.home, 'Library', 'LaunchAgents'),
  names: [`${BOOT_AGENT}.plist`, `${SNAPSHOT_AGENT}.plist`],
  files: launchAgents,
  ready() {},
  on(h, dir) {
    for (const label of [BOOT_AGENT, SNAPSHOT_AGENT]) launchctl(h, 'enable', `${guiDomain(h)}/${label}`);
    // Only the snapshot is loaded now. Loading runs boot, whose time is the next login, when launchd loads all that lies in this folder.
    launchctl(h, 'bootout', `${guiDomain(h)}/${SNAPSHOT_AGENT}`);
    for (let n = 1; ; n++) {
      const r = launchctl(h, 'bootstrap', guiDomain(h), path.join(dir, `${SNAPSHOT_AGENT}.plist`));
      if (r.code === 0) return;
      if (n < BOOTSTRAP_TRIES) h.sleep(500);
      else
        throw new Failure(
          `launchctl bootstrap failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}. Launch agents need you to be signed in on the Mac's own screen; both are written and start at the next such login.`,
        );
    }
  },
  off(h, present) {
    for (const name of present) launchctl(h, 'bootout', `${guiDomain(h)}/${path.basename(name, '.plist')}`);
  },
  removed() {},
  shown: [`${BOOT_AGENT}.plist`, `${SNAPSHOT_AGENT}.plist`],
  enabled(h, name) {
    const label = path.basename(name, '.plist');
    if (label === SNAPSHOT_AGENT) return launchctl(h, 'print', `${guiDomain(h)}/${label}`).code === 0;
    // Older versions of macOS say true for disabled.
    return !new RegExp(`"${label}" => (disabled|true)`).test(launchctl(h, 'print-disabled', guiDomain(h)).stdout);
  },
  linger: () => null,
};
