'use strict';

/**
 * What brings sessions back after a reboot, behind `agents service`: something that runs `agents
 * boot` at boot or login, and something that runs `agents snapshot` every five minutes. Nothing
 * here runs unless the user asks for it.
 */

const fs = require('node:fs');
const path = require('node:path');

const { Failure } = require('../util/errors');
const { lastingNode, launchd } = require('./launchd');
const { BOOT, formerName, systemd, unitDir } = require('./systemd');

// On another system nothing can be installed, so there is nothing to find either.
const none = { ...systemd, enabled: () => false, linger: () => null };

function managerOf(h) {
  return { linux: systemd, darwin: launchd }[h.platform] || none;
}

function requireManager(h) {
  if (managerOf(h) !== none) return;
  throw new Failure(
    'refused: agents service works with systemd and launchd, so on Linux and macOS only. Elsewhere, have your own scheduler run "agents boot" at login and "agents snapshot" every 5 minutes.',
    'refused',
  );
}

function presentIn(dir, names) {
  return names.filter((n) => fs.existsSync(path.join(dir, n)));
}

/**
 * Write the files and turn them on, in place of any of the former name. Running it again updates
 * them.
 * @param {object} h a context (lib/host/context.js)
 * @param {{ node?: string, script: string, dryRun?: boolean }} opts
 */
function install(h, { node = process.execPath, script, dryRun = false }) {
  requireManager(h);
  const manager = managerOf(h);
  const dir = manager.dir(h);
  const files = manager.files({
    node: manager === launchd ? lastingNode(h, node) : node,
    script,
    env: h.env,
    log: path.join(h.stateDir, 'service.log'),
  });
  if (dryRun) return { action: 'install', dryRun: true, dir, files };
  manager.require(h);
  for (const d of [dir, h.stateDir]) fs.mkdirSync(d, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  manager.on(h, dir);
  // Two that run boot would both bring the same sessions back.
  const replaced = remove(h, manager, dir, presentIn(dir, manager.former));
  return {
    action: 'install',
    dryRun: false,
    dir,
    files,
    replaced,
    linger: manager.linger(h),
    atLogin: manager === launchd,
  };
}

function remove(h, manager, dir, present) {
  if (!present.length) return present;
  manager.off(h, present);
  for (const n of present) fs.unlinkSync(path.join(dir, n));
  manager.removed(h);
  return present;
}

/** Turn them off and remove them. The saved state is kept. */
function uninstall(h, { dryRun = false } = {}) {
  const manager = managerOf(h);
  const dir = manager.dir(h);
  const present = presentIn(dir, [...manager.names, ...manager.former]);
  if (dryRun || !present.length) return { action: 'uninstall', dryRun, dir, removed: present };
  manager.require(h);
  return { action: 'uninstall', dryRun: false, dir, removed: remove(h, manager, dir, present) };
}

/** What is installed, whether it is on, and when the last snapshot was saved. */
function status(h) {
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
  let savedAt = null;
  try {
    savedAt = new Date(
      JSON.parse(fs.readFileSync(path.join(h.stateDir, 'running.json'), 'utf8')).savedAt,
    ).toISOString();
  } catch {}
  return { action: 'status', dir, units, linger: manager.linger(h), lastSnapshot: savedAt };
}

/**
 * A unit of the former name whose program is gone, which happens when the package of that name was
 * removed: nothing would bring sessions back then. Null when there is none.
 * @returns {{ name: string, script: string }|null}
 */
function broken(h) {
  if (h.platform !== 'linux') return null;
  const name = formerName(BOOT);
  let text;
  try {
    text = fs.readFileSync(path.join(unitDir(h), name), 'utf8');
  } catch {
    return null;
  }
  const [, script] = /^ExecStart="[^"]*" "([^"\\$%]+)" boot$/m.exec(text) || [];
  return script && !fs.existsSync(script) ? { name, script } : null;
}

module.exports = { install, uninstall, status, broken };
