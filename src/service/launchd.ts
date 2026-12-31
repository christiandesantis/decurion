/** The launch agents (macOS). launchd loads what lies in their folder at login. */

import path from 'node:path';

import { Failure } from '../util/errors.ts';
import { realOrSelf } from '../util/files.ts';
import { findBin } from '../util/programs.ts';
import { shq } from '../util/text.ts';
import { APP } from '../host/config.ts';
import type { Host } from '../host/context.ts';
import type { Ran } from '../util/programs.ts';
import { keptEnv, type LinkManager, type Manager, type Runs } from './shared.ts';

const EVERY_SECONDS = 300;
const BOOTSTRAP_TRIES = 10; // launchd may still be ending the job that a new one replaces
const BOOT_AGENT = `${APP}-boot`;
const SNAPSHOT_AGENT = `${APP}-snapshot`;

function xml(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function agent({ node, script, env, log }: Runs, label: string, verbs: readonly string[], keys: string): string {
  const text = (v: string) => `<string>${xml(v)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${text(label)}
  <key>ProgramArguments</key>
  <array>
    ${[node, script, ...verbs].map(text).join('\n    ')}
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
}

/**
 * The launch agents by file name. launchd loads both at login: `boot` runs then, and the first
 * snapshot follows five minutes later. `log` takes what goes wrong.
 */
function launchAgents(runs: Runs): Record<string, string> {
  return {
    // Without AbandonProcessGroup launchd ends what boot started, the supervisor and its sessions, once boot exits.
    [`${BOOT_AGENT}.plist`]: agent(
      runs,
      BOOT_AGENT,
      ['boot'],
      '  <key>RunAtLoad</key>\n  <true/>\n  <key>AbandonProcessGroup</key>\n  <true/>\n',
    ),
    [`${SNAPSHOT_AGENT}.plist`]: agent(
      runs,
      SNAPSHOT_AGENT,
      ['snapshot'],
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

/** Load a launch agent anew, in place of the one of that name that may be loaded. */
function load(h: Host, dir: string, label: string): void {
  launchctl(h, 'bootout', `${guiDomain(h)}/${label}`);
  for (let n = 1; ; n++) {
    const r = launchctl(h, 'bootstrap', guiDomain(h), path.join(dir, `${label}.plist`));
    if (r.code === 0) return;
    if (n < BOOTSTRAP_TRIES) h.sleep(500);
    else
      throw new Failure(
        `launchctl bootstrap failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}. Launch agents need you to be signed in on the Mac's own screen; what was written starts at the next such login.`,
      );
  }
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
    load(h, dir, SNAPSHOT_AGENT);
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

const LINK_AGENT = `${APP}-link`;

export const launchdLink: LinkManager = {
  name: `${LINK_AGENT}.plist`,
  atLogin: true,
  log: ({ log }) => `tail -n 20 ${shq(log)}`,
  file: (runs) =>
    agent(
      runs,
      LINK_AGENT,
      ['link', 'run'],
      '  <key>RunAtLoad</key>\n  <true/>\n  <key>KeepAlive</key>\n  <true/>\n  <key>Umask</key>\n  <integer>63</integer>\n',
    ),
  on(h, dir) {
    launchctl(h, 'enable', `${guiDomain(h)}/${LINK_AGENT}`);
    load(h, dir, LINK_AGENT);
  },
  off(h) {
    launchctl(h, 'bootout', `${guiDomain(h)}/${LINK_AGENT}`);
  },
};
