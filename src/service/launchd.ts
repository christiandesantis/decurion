'use strict';

/** The launch agents (macOS). launchd loads what lies in their folder at login. */

const path = require('node:path');

const { Failure } = require('../util/errors');
const { realOrSelf } = require('../util/files');
const { findBin } = require('../util/programs');
const { APP } = require('../host/config');
const { keptEnv } = require('./shared');

const EVERY_SECONDS = 300;
const BOOTSTRAP_TRIES = 10; // launchd may still be ending the job that a new one replaces
const BOOT_AGENT = `${APP}-boot`;
const SNAPSHOT_AGENT = `${APP}-snapshot`;

function xml(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The launch agents by file name. launchd loads both at login: `boot` runs then, and the first
 * snapshot follows five minutes later. `log` takes what goes wrong.
 * @param {{ node: string, script: string, env: Record<string, string|undefined>, log: string }} m
 * @returns {Record<string, string>}
 */
function launchAgents({ node, script, env, log }) {
  const text = (v) => `<string>${xml(v)}</string>`;
  const agent = (label, verb, keys) => `<?xml version="1.0" encoding="UTF-8"?>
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
  .map((k) => `    <key>${k}</key>\n    ${text(env[k])}\n`)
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
function lastingNode(h, node) {
  const link = findBin('node', h.env, []);
  return link !== 'node' && realOrSelf(link) === realOrSelf(node) ? link : node;
}

function launchctl(h, ...args) {
  return h.exec('launchctl', args, { env: h.env, cwd: h.home });
}

function guiDomain(h) {
  return `gui/${h.uid === undefined ? process.getuid() : h.uid}`;
}

const launchd = {
  former: [], // the version of the former name had none
  dir: (h) => path.join(h.home, 'Library', 'LaunchAgents'),
  names: [`${BOOT_AGENT}.plist`, `${SNAPSHOT_AGENT}.plist`],
  files: launchAgents,
  require() {},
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

module.exports = { lastingNode, launchd };
