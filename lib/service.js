'use strict';

/**
 * What brings sessions back after a reboot, behind `agents service`: something that runs
 * `agents boot` once at boot or login, and something that runs `agents snapshot` every five
 * minutes. On Linux these are systemd user units, on macOS launch agents. Nothing here runs unless
 * the user asks for it.
 */

const fs = require('node:fs');
const path = require('node:path');
const { APP, FORMER, HostError, findBin, realOrSelf } = require('./host');

const BOOT = `${APP}-boot.service`;
const SNAPSHOT = `${APP}-snapshot.service`;
const TIMER = `${APP}-snapshot.timer`;
const EVERY_SECONDS = 300;
const BOOTSTRAP_TRIES = 10; // launchd may still be ending the job that a new one replaces
// What they need from the shell that installs them; systemd and launchd start with a bare environment.
const KEPT_ENV = ['PATH', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'AGENTS_CONFIG', 'AGENTS_STATE_DIR', 'AGENTS_CLAUDE_BIN', 'AGENTS_HOST'];

function keptEnv(env) {
  return KEPT_ENV.filter((k) => env[k] && !/[\n\r]/.test(env[k]));
}

/** What a unit was called up to 0.2.0. */
function formerName(unit) {
  return `${FORMER}${unit.slice(APP.length)}`;
}

function presentIn(dir, names) {
  return names.filter((n) => fs.existsSync(path.join(dir, n)));
}

// --- systemd ----------------------------------------------------------------------------------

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
  const kept = keptEnv(env).map((k) => `Environment=${quoted(`${k}=${env[k]}`)}`).join('\n');
  const run = (verb) => `[Service]\nType=oneshot\n${kept ? `${kept}\n` : ''}ExecStart=${argument(node)} ${argument(script)} ${verb}\n`;
  return {
    [BOOT]: `[Unit]\nDescription=Respawn the Claude Code background sessions a reboot stopped (agents boot)\n\n${run('boot')}TimeoutStartSec=300\n\n[Install]\nWantedBy=default.target\n`,
    [SNAPSHOT]: `[Unit]\nDescription=Record which Claude Code background sessions run, for agents boot\n\n${run('snapshot')}`,
    // The first run waits until boot has respawned what the last reboot stopped; snapshot checks that too.
    [TIMER]: '[Unit]\nDescription=Record running Claude Code background sessions every 5 minutes\n\n[Timer]\nOnBootSec=10min\nOnUnitActiveSec=5min\nAccuracySec=30s\n\n[Install]\nWantedBy=timers.target\n',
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
  if (r.code !== 0) throw new HostError(`no systemd user manager answers here: ${r.stderr.trim().split('\n').pop() || `systemctl exit ${r.code}`}`, 'refused');
}

function must(h, ...args) {
  const r = systemctl(h, ...args);
  if (r.code !== 0) throw new HostError(`systemctl --user ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`);
}

/** Whether user units start at boot without a login; null when loginctl cannot say. */
function lingering(h) {
  const r = h.exec('loginctl', ['show-user', String(h.uid === undefined ? process.getuid() : h.uid), '--property=Linger', '--value'], { env: h.env });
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
    for (const n of present.filter((x) => ![SNAPSHOT, formerName(SNAPSHOT)].includes(x))) must(h, 'disable', '--now', n);
  },
  removed: (h) => must(h, 'daemon-reload'),
  shown: [BOOT, TIMER],
  enabled: (h, name) => systemctl(h, 'is-enabled', name).stdout.trim() === 'enabled',
  linger: lingering,
};

// --- launchd ----------------------------------------------------------------------------------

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
${keptEnv(env).map((k) => `    <key>${k}</key>\n    ${text(env[k])}\n`).join('')}  </dict>
  <key>StandardErrorPath</key>
  ${text(log)}
${keys}</dict>
</plist>
`;
  return {
    // Without AbandonProcessGroup launchd ends what boot started, the supervisor and its sessions, once boot exits.
    [`${BOOT_AGENT}.plist`]: agent(BOOT_AGENT, 'boot', '  <key>RunAtLoad</key>\n  <true/>\n  <key>AbandonProcessGroup</key>\n  <true/>\n'),
    [`${SNAPSHOT_AGENT}.plist`]: agent(SNAPSHOT_AGENT, 'snapshot', `  <key>StartInterval</key>\n  <integer>${EVERY_SECONDS}</integer>\n`),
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
      else throw new HostError(`launchctl bootstrap failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}. Launch agents need you to be signed in on the Mac's own screen; both are written and start at the next such login.`);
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

// --- agents service ---------------------------------------------------------------------------

// On another system nothing can be installed, so there is nothing to find either.
const none = { ...systemd, enabled: () => false, linger: () => null };

function managerOf(h) {
  return { linux: systemd, darwin: launchd }[h.platform] || none;
}

function requireManager(h) {
  if (managerOf(h) !== none) return;
  throw new HostError('refused: agents service works with systemd and launchd, so on Linux and macOS only. Elsewhere, have your own scheduler run "agents boot" at login and "agents snapshot" every 5 minutes.', 'refused');
}

/**
 * Write the files and turn them on, in place of any of the former name. Running it again updates
 * them.
 * @param {object} h a lib/host.js context
 * @param {{ node?: string, script: string, dryRun?: boolean }} opts
 */
function install(h, { node = process.execPath, script, dryRun = false }) {
  requireManager(h);
  const manager = managerOf(h);
  const dir = manager.dir(h);
  const files = manager.files({ node: manager === launchd ? lastingNode(h, node) : node, script, env: h.env, log: path.join(h.stateDir, 'service.log') });
  if (dryRun) return { action: 'install', dryRun: true, dir, files };
  manager.require(h);
  for (const d of [dir, h.stateDir]) fs.mkdirSync(d, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  manager.on(h, dir);
  // Two that run boot would both bring the same sessions back.
  const replaced = remove(h, manager, dir, presentIn(dir, manager.former));
  return { action: 'install', dryRun: false, dir, files, replaced, linger: manager.linger(h), atLogin: manager === launchd };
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
  const units = manager.shown.map((n) => (former ? formerName(n) : n)).map((name) => {
    const installed = fs.existsSync(path.join(dir, name));
    return { name, installed, enabled: installed && manager.enabled(h, name) };
  });
  let savedAt = null;
  try {
    savedAt = new Date(JSON.parse(fs.readFileSync(path.join(h.stateDir, 'running.json'), 'utf8')).savedAt).toISOString();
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

module.exports = { BOOT, SNAPSHOT, TIMER, unitFiles, launchAgents, install, uninstall, status, broken };
