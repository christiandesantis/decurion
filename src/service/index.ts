/**
 * What brings sessions back after a reboot, behind `agents service`: something that runs `agents
 * boot` at boot or login, and something that runs `agents snapshot` every five minutes. Nothing
 * here runs unless the user asks for it.
 */

import fs from 'node:fs';
import path from 'node:path';

import { Failure } from '../util/errors.ts';
import type { Host } from '../host/context.ts';
import { readSnapshot } from '../host/state.ts';
import { launchd, launchdLink } from './launchd.ts';
import type { LinkManager, Manager } from './shared.ts';
import { BOOT, formerName, systemd, systemdLink, unitDir } from './systemd.ts';

// On another system nothing can be installed, so there is nothing to find either.
const none: Manager = { ...systemd, enabled: () => false, linger: () => null };

function managerOf(h: Host): Manager {
  if (h.platform === 'linux') return systemd;
  return h.platform === 'darwin' ? launchd : none;
}

function presentIn(dir: string, names: readonly string[]): string[] {
  return names.filter((n) => fs.existsSync(path.join(dir, n)));
}

export type Installed =
  | { action: 'install'; dryRun: true; dir: string; files: Record<string, string> }
  | {
      action: 'install';
      dryRun: false;
      dir: string;
      files: Record<string, string>;
      replaced: string[];
      linger: boolean | null;
      atLogin: boolean;
    };

export interface Uninstalled {
  action: 'uninstall';
  dryRun: boolean;
  dir: string;
  removed: string[];
}

export interface Status {
  action: 'status';
  dir: string;
  units: { name: string; installed: boolean; enabled: boolean }[];
  linger: boolean | null;
  lastSnapshot: string | null;
}

/** A unit whose program is gone. */
export interface Broken {
  name: string;
  script: string;
}

/**
 * Write the files and turn them on, in place of any of the former name. Running it again updates
 * them.
 */
export function install(
  h: Host,
  { node = process.execPath, script, dryRun = false }: { node?: string; script: string; dryRun?: boolean },
): Installed {
  const manager = managerOf(h);
  if (manager === none)
    throw new Failure(
      'refused: agents service works with systemd and launchd, so on Linux and macOS only. Elsewhere, have your own scheduler run "agents boot" at login and "agents snapshot" every 5 minutes.',
      'refused',
    );
  const dir = manager.dir(h);
  const log = path.join(h.stateDir, 'service.log');
  const files = manager.files({ node: manager.node(h, node), script, env: h.env, log });
  if (dryRun) return { action: 'install', dryRun, dir, files };
  manager.ready(h);
  for (const d of [dir, h.stateDir]) fs.mkdirSync(d, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  manager.on(h, dir);
  // Two that run boot would both bring the same sessions back.
  const replaced = remove(h, manager, dir, presentIn(dir, manager.former));
  const { atLogin } = manager;
  return { action: 'install', dryRun, dir, files, replaced, linger: manager.linger(h), atLogin };
}

function remove(h: Host, manager: Manager, dir: string, present: string[]): string[] {
  if (!present.length) return present;
  manager.off(h, present);
  for (const n of present) fs.unlinkSync(path.join(dir, n));
  manager.removed(h);
  return present;
}

/** Turn them off and remove them. The saved state is kept. */
export function uninstall(h: Host, { dryRun = false } = {}): Uninstalled {
  const manager = managerOf(h);
  const dir = manager.dir(h);
  const present = presentIn(dir, [...manager.names, ...manager.former]);
  if (dryRun || !present.length) return { action: 'uninstall', dryRun, dir, removed: present };
  manager.ready(h);
  return { action: 'uninstall', dryRun: false, dir, removed: remove(h, manager, dir, present) };
}

/** What is installed, whether it is on, and when the last snapshot was saved. */
export function status(h: Host): Status {
  const manager = managerOf(h);
  const dir = manager.dir(h);
  // Those of the former name do the same work until `agents service install` replaces them.
  const former = !presentIn(dir, manager.names).length && presentIn(dir, manager.former).length > 0;
  const units = manager.shown
    .map((n) => (former ? formerName(n) : n))
    .map((name) => {
      const installed = fs.existsSync(path.join(dir, name));
      return { name, installed, enabled: installed && manager.enabled(h, name) };
    });
  const snapshot = readSnapshot(h);
  const savedAt = snapshot?.savedAt ? new Date(snapshot.savedAt).toISOString() : null;
  return { action: 'status', dir, units, linger: manager.linger(h), lastSnapshot: savedAt };
}

/** The service of the link as it was set up. */
export interface LinkSetUp {
  file: string;
  atLogin: boolean;
  linger: boolean | null;
  log: string; // the command that shows what it said
}

function linkManagerOf(h: Host): LinkManager | null {
  if (h.platform === 'linux') return systemdLink;
  return h.platform === 'darwin' ? launchdLink : null;
}

/** Have the server of the link run from now on; null where the system has nothing for that. Again, it starts anew. */
export function installLink(
  h: Host,
  { node = process.execPath, script }: { node?: string; script: string },
): LinkSetUp | null {
  const link = linkManagerOf(h);
  if (!link) return null;
  const manager = managerOf(h);
  const dir = manager.dir(h);
  const runs = { node: manager.node(h, node), script, env: h.env, log: path.join(h.stateDir, 'link.log') };
  manager.ready(h);
  for (const d of [dir, h.stateDir]) fs.mkdirSync(d, { recursive: true });
  const file = path.join(dir, link.name);
  fs.writeFileSync(file, link.file(runs));
  link.on(h, dir);
  return { file, atLogin: link.atLogin, linger: manager.linger(h), log: link.log(runs) };
}

/** End it and take it away. Gives the files that went. */
export function uninstallLink(h: Host): string[] {
  const link = linkManagerOf(h);
  if (!link) return [];
  const manager = managerOf(h);
  const dir = manager.dir(h);
  const present = presentIn(dir, [link.name]);
  if (!present.length) return present;
  manager.ready(h);
  link.off(h);
  for (const n of present) fs.unlinkSync(path.join(dir, n));
  manager.removed(h);
  return present;
}

/**
 * A unit of the former name whose program is gone, which happens when the package of that name was
 * removed: nothing would bring sessions back then. Null when there is none.
 */
export function broken(h: Host): Broken | null {
  if (h.platform !== 'linux') return null;
  const name = formerName(BOOT);
  let text: string;
  try {
    text = fs.readFileSync(path.join(unitDir(h), name), 'utf8');
  } catch {
    return null;
  }
  const [, script] = /^ExecStart="[^"]*" "([^"\\$%]+)" boot$/m.exec(text) ?? [];
  return script && !fs.existsSync(script) ? { name, script } : null;
}
