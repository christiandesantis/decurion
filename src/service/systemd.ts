/** The systemd user units (Linux). */

import path from 'node:path';

import { Failure } from '../util/errors.ts';
import { APP, FORMER } from '../host/config.ts';
import type { Host } from '../host/context.ts';
import type { Ran } from '../util/programs.ts';
import { keptEnv, type LinkManager, type Manager, type Runs } from './shared.ts';

export const BOOT = `${APP}-boot.service`;
const SNAPSHOT = `${APP}-snapshot.service`;
const TIMER = `${APP}-snapshot.timer`;
// Each step of boot has a limit of its own. Cut off by systemd it leaves the rest asleep, and no list is kept until the next boot.
const BOOT_SECONDS = 3600;

/** What a unit was called up to 0.2.0. */
export function formerName(unit: string): string {
  return `${FORMER}${unit.slice(APP.length)}`;
}

/** A value inside double quotes in a unit file: systemd expands `%` and reads backslashes. */
function quoted(v: string): string {
  return `"${v.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')}"`;
}

/** An argument of ExecStart, where `$` is expanded too. */
function argument(v: string): string {
  return quoted(v).replace(/\$/g, '$$$$');
}

/**
 * The unit files by name.
 */
export function unitFiles({ node, script, env }: Omit<Runs, 'log'>): Record<string, string> {
  const kept = keptEnv(env)
    .map(([name, value]) => `Environment=${quoted(`${name}=${value}`)}`)
    .join('\n');
  const run = (verb: string) =>
    `[Service]\nType=oneshot\n${kept ? `${kept}\n` : ''}ExecStart=${argument(node)} ${argument(script)} ${verb}\n`;
  return {
    [BOOT]: `[Unit]\nDescription=Respawn the Claude Code background sessions a reboot stopped (agents boot)\n\n${run('boot')}TimeoutStartSec=${BOOT_SECONDS}\n\n[Install]\nWantedBy=default.target\n`,
    [SNAPSHOT]: `[Unit]\nDescription=Record which Claude Code background sessions run, for agents boot\n\n${run('snapshot')}`,
    // The first run waits until boot has respawned what the last reboot stopped; snapshot checks that too.
    [TIMER]:
      '[Unit]\nDescription=Record running Claude Code background sessions every 5 minutes\n\n[Timer]\nOnBootSec=10min\nOnUnitActiveSec=5min\nAccuracySec=30s\n\n[Install]\nWantedBy=timers.target\n',
  };
}

export function unitDir(h: Host): string {
  return path.join(h.env.XDG_CONFIG_HOME || path.join(h.home, '.config'), 'systemd/user');
}

function systemctl(h: Host, ...args: string[]): Ran {
  return h.exec('systemctl', ['--user', ...args], { env: h.env, cwd: h.home });
}

function requireSystemd(h: Host): void {
  const r = systemctl(h, 'show-environment');
  if (r.code !== 0)
    throw new Failure(
      `no systemd user manager answers here: ${r.stderr.trim().split('\n').pop() || `systemctl exit ${r.code}`}`,
      'refused',
    );
}

function must(h: Host, ...args: string[]): void {
  const r = systemctl(h, ...args);
  if (r.code !== 0)
    throw new Failure(
      `systemctl --user ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`,
    );
}

/** Whether user units start at boot without a login; null when loginctl cannot say. */
function lingering(h: Host): boolean | null {
  const r = h.exec('loginctl', ['show-user', String(h.uid), '--property=Linger', '--value'], { env: h.env });
  const v = r.stdout.trim();
  return r.code === 0 && v ? v === 'yes' : null;
}

export const systemd: Manager = {
  atLogin: false,
  node: (_, node) => node,
  former: [BOOT, SNAPSHOT, TIMER].map(formerName),
  dir: unitDir,
  names: [BOOT, SNAPSHOT, TIMER],
  files: unitFiles,
  ready: requireSystemd,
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

const LINK = `${APP}-link.service`;

export const systemdLink: LinkManager = {
  name: LINK,
  atLogin: false,
  log: () => `journalctl --user -u ${LINK} -n 20`,
  file: ({ node, script, env }) => {
    const kept = keptEnv(env).map(([name, value]) => `Environment=${quoted(`${name}=${value}`)}\n`);
    return `[Unit]\nDescription=Lets paired machines reach this one (agents link)\n\n[Service]\n${kept.join('')}ExecStart=${argument(node)} ${argument(script)} link run\nRestart=always\nRestartSec=5\nUMask=0077\n\n[Install]\nWantedBy=default.target\n`;
  },
  on(h) {
    must(h, 'daemon-reload');
    must(h, 'enable', LINK);
    must(h, 'restart', LINK);
  },
  off(h) {
    must(h, 'disable', '--now', LINK);
  },
};
