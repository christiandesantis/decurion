'use strict';

/** The systemd user units (Linux). */

const path = require('node:path');

const { Failure } = require('../util/errors');
const { APP, FORMER } = require('../host/config');
const { keptEnv } = require('./shared');

const BOOT = `${APP}-boot.service`;
const SNAPSHOT = `${APP}-snapshot.service`;
const TIMER = `${APP}-snapshot.timer`;

/** What a unit was called up to 0.2.0. */
function formerName(unit) {
  return `${FORMER}${unit.slice(APP.length)}`;
}

/** A value inside double quotes in a unit file: systemd expands `%` and reads backslashes. */
function quoted(v) {
  return `"${String(v).replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')}"`;
}

/** An argument of ExecStart, where `$` is expanded too. */
function argument(v) {
  return quoted(v).replace(/\$/g, '$$$$');
}

/**
 * The unit files by name.
 * @param {{ node: string, script: string, env: Record<string, string|undefined> }} m the node binary, agents.js and the environment to keep
 * @returns {Record<string, string>}
 */
function unitFiles({ node, script, env }) {
  const kept = keptEnv(env)
    .map((k) => `Environment=${quoted(`${k}=${env[k]}`)}`)
    .join('\n');
  const run = (verb) =>
    `[Service]\nType=oneshot\n${kept ? `${kept}\n` : ''}ExecStart=${argument(node)} ${argument(script)} ${verb}\n`;
  return {
    [BOOT]: `[Unit]\nDescription=Respawn the Claude Code background sessions a reboot stopped (agents boot)\n\n${run('boot')}TimeoutStartSec=300\n\n[Install]\nWantedBy=default.target\n`,
    [SNAPSHOT]: `[Unit]\nDescription=Record which Claude Code background sessions run, for agents boot\n\n${run('snapshot')}`,
    // The first run waits until boot has respawned what the last reboot stopped; snapshot checks that too.
    [TIMER]:
      '[Unit]\nDescription=Record running Claude Code background sessions every 5 minutes\n\n[Timer]\nOnBootSec=10min\nOnUnitActiveSec=5min\nAccuracySec=30s\n\n[Install]\nWantedBy=timers.target\n',
  };
}

function unitDir(h) {
  return path.join(h.env.XDG_CONFIG_HOME || path.join(h.home, '.config'), 'systemd/user');
}

function systemctl(h, ...args) {
  return h.exec('systemctl', ['--user', ...args], { env: h.env, cwd: h.home });
}

function requireSystemd(h) {
  const r = systemctl(h, 'show-environment');
  if (r.code !== 0)
    throw new Failure(
      `no systemd user manager answers here: ${r.stderr.trim().split('\n').pop() || `systemctl exit ${r.code}`}`,
      'refused',
    );
}

function must(h, ...args) {
  const r = systemctl(h, ...args);
  if (r.code !== 0)
    throw new Failure(
      `systemctl --user ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`,
    );
}

/** Whether user units start at boot without a login; null when loginctl cannot say. */
function lingering(h) {
  const r = h.exec(
    'loginctl',
    ['show-user', String(h.uid === undefined ? process.getuid() : h.uid), '--property=Linger', '--value'],
    { env: h.env },
  );
  const v = r.stdout.trim();
  return r.code === 0 && v ? v === 'yes' : null;
}

const systemd = {
  former: [BOOT, SNAPSHOT, TIMER].map(formerName),
  dir: unitDir,
  names: [BOOT, SNAPSHOT, TIMER],
  files: unitFiles,
  require: requireSystemd,
  on(h) {
    must(h, 'daemon-reload');
    must(h, 'enable', BOOT);
    must(h, 'enable', '--now', TIMER);
  },
  off(h, present) {
    // Stopping the boot service would stop nothing: it is a oneshot that has ended.
    for (const n of present.filter((x) => ![SNAPSHOT, formerName(SNAPSHOT)].includes(x)))
      must(h, 'disable', '--now', n);
  },
  removed: (h) => must(h, 'daemon-reload'),
  shown: [BOOT, TIMER],
  enabled: (h, name) => systemctl(h, 'is-enabled', name).stdout.trim() === 'enabled',
  linger: lingering,
};

module.exports = { BOOT, unitFiles, formerName, unitDir, systemd };
