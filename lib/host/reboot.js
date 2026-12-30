'use strict';

/**
 * Bringing sessions back after a reboot, and what the snapshot does every five minutes for that.
 */

const fs = require('node:fs');
const path = require('node:path');

const harness = require('../harness');
const { readJson, writeJsonAtomic } = require('../util/files');
const { autoMarkDone } = require('./autodone');
const { roots } = require('./folders');
const { readMark, recordLifecycle, renameHint, safeLifecycle, snapshotName } = require('./state');

function bootTime(h) {
  return h.now() - h.uptime() * 1000;
}

/**
 * Record which background sessions run right now, per root, for `boot` to bring back after a
 * reboot. Read from the registry (no supervisor is started). Skipped until `boot` has run since
 * this machine started, so an early run cannot overwrite the list a reboot left behind.
 */
function snapshot(h) {
  const file = path.join(h.stateDir, 'running.json');
  const prev = readJson(file);
  const booted = readJson(path.join(h.stateDir, 'boot.json'));
  const since = bootTime(h);
  if (prev && prev.savedAt < since && !(booted && booted.at >= since)) {
    return { saved: false, file, reason: 'the list predates this boot and boot has not run yet' };
  }
  const out = { savedAt: h.now(), roots: {} };
  for (const root of roots(h)) {
    const live = harness.registry(root).filter((e) => e.background && e.id && h.isLive(e.pid));
    out.roots[root.dir] = live.map((e) => ({ id: e.id, sessionId: e.sessionId, name: e.name }));
  }
  writeJsonAtomic(file, out);
  return { saved: true, file, count: Object.values(out.roots).reduce((n, l) => n + l.length, 0) };
}

/**
 * What the 5-minute timer runs: the snapshot, then the supervisors' new log lines recorded
 * (see lifecycle), then sessions asleep past the auto-done limit marked done. No later step can
 * undo or fail the snapshot; their errors are reported in the result.
 */
function snapshotAll(h) {
  return { ...snapshot(h), lifecycle: recordLifecycle(h), autoDone: autoMarkDone(h) };
}

/**
 * The background sessions a reboot stopped, and only those: the ones in the last snapshot,
 * plus the workers a dead supervisor's roster still lists (a session started after the last
 * snapshot). Dropped: a session stopped by hand, one removed with `claude rm` (no job
 * folder), and one that already runs again (a live process holds its session id).
 *
 * A deliberate stop is told apart by the supervisor's log (see lifecycle): `claude stop` logs
 * `settled <id> (killed)`; a supervisor shutting down (a clean reboot, a restart) logs
 * `shutting down (cause=...)` and then the same `settled <id> (killed)` for each worker, which
 * is no deliberate stop and is respawned; a process ended from outside logs
 * `settled <id> (<its last state>)`; and a supervisor that dies with its workers (a power cut)
 * logs no settle at all. The job's state says `stopped` for a session stopped before it
 * finished a turn, so that counts as deliberate too, unless a shutdown killed it. Also left:
 * a session marked parked or done, and one the supervisor retired (put to sleep) on
 * its own. Decided for every session before any respawn, since a respawn starts the
 * supervisor, which may rewrite the others' state.
 */
function bootPlan(h) {
  const snap = readJson(path.join(h.stateDir, 'running.json')) || { roots: {} };
  const plan = [];
  for (const root of roots(h)) {
    const events = safeLifecycle(h, root).sessions;
    const ids = new Map();
    for (const e of snap.roots[root.dir] || []) ids.set(e.id, 'snapshot');
    for (const id of harness.strandedIds(h, root)) if (!ids.has(id)) ids.set(id, 'roster');
    const liveIds = new Set();
    for (const e of harness.registry(root)) {
      if (h.isLive(e.pid)) {
        if (e.sessionId) liveIds.add(e.sessionId);
        if (e.id) liveIds.add(e.id);
      }
    }
    for (const [id, from] of ids) {
      const st = harness.jobState(root, id);
      const ev = events[id] || null;
      const mark = readMark(h, root.account, id);
      let skip = null;
      if (!st) skip = 'removed';
      else if (harness.isShellCommand(st)) skip = 'a shell command, which would run again';
      else if (harness.markHolds(mark, ev)) skip = mark.mark === 'parked' ? 'parked' : 'marked done';
      else if (ev && ev.event === 'killed-by-shutdown') skip = null;
      else if (st.state === 'stopped' || (ev && ev.event === 'killed')) skip = 'stopped on purpose';
      else if (ev && ev.event === 'retired') skip = `asleep (retired by its supervisor: ${ev.cause})`;
      if (!skip && st && (liveIds.has(id) || (st.sessionId && liveIds.has(st.sessionId)))) skip = 'already running';
      // A job that keeps no name comes back as its id; the snapshot still has the name it ran under.
      const lost = st && !st.name ? snapshotName(snap, root, id) : null;
      plan.push({
        account: root.account,
        rootDir: root.dir,
        id,
        name: (st && st.name) || lost,
        from,
        skip,
        ...(lost ? { nameLost: true } : {}),
      });
    }
  }
  return plan;
}

/**
 * The command that respawns one background session. The first respawn starts the supervisor
 * as its child, and when boot runs as a systemd unit, systemd kills everything left in the
 * unit's cgroup once boot exits, the supervisor and the sessions it just restarted included.
 * Under systemd (INVOCATION_ID is set for every unit) the respawn therefore runs in its own
 * transient scope, which outlives the unit.
 * @returns {[string, string[]]}
 */
function respawnCommand(h, id) {
  const [bin, ...args] = harness.respawnArgv(h, id);
  const direct = [bin, args];
  if (h.platform !== 'linux' || !h.env.INVOCATION_ID) return direct;
  return [
    'systemd-run',
    [
      '--user',
      '--scope',
      '--collect',
      '--quiet',
      '--description=Claude Code background supervisor (agents boot)',
      direct[0],
      ...direct[1],
    ],
  ];
}

/** Respawn what `bootPlan` picks, log it, and mark that boot ran. */
function boot(h, { dryRun = false } = {}) {
  const plan = bootPlan(h);
  if (!dryRun && plan.some((p) => !p.skip)) harness.requireProgram(h);
  const log = [];
  const rs = roots(h);
  for (const p of plan) {
    if (p.skip || dryRun) {
      p.result = p.skip ? `skipped: ${p.skip}` : 'would respawn';
      continue;
    }
    const root = rs.find((r) => r.dir === p.rootDir);
    const [bin, args] = respawnCommand(h, p.id);
    const r = h.exec(bin, args, { env: harness.rootEnv(h, root), cwd: h.home, timeout: 90000 });
    p.result =
      r.code === 0 ? 'respawned' : `failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`;
    if (r.code === 0 && p.nameLost) p.result += ` (${renameHint(p.id, null, p.name)})`;
  }
  if (!dryRun) {
    const at = h.now();
    for (const p of plan)
      log.push(`${new Date(at).toISOString()} ${p.account} ${p.id} ${p.name || ''} (${p.from}): ${p.result}`);
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(
      path.join(h.stateDir, 'boot.log'),
      log.length ? log.join('\n') + '\n' : `${new Date(at).toISOString()} nothing to respawn\n`,
    );
    writeJsonAtomic(path.join(h.stateDir, 'boot.json'), { at, plan });
  }
  return { dryRun, plan };
}

module.exports = { respawnCommand, bootPlan, snapshot, snapshotAll, boot };
