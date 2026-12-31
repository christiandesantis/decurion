/**
 * Bringing sessions back after a reboot, and what the snapshot does every five minutes for that.
 */

import fs from 'node:fs';
import path from 'node:path';

import * as harness from '../harness/index.ts';
import type { JobState, Mark, SessionEvent } from '../harness/index.ts';
import { readJson, writeJsonAtomic } from '../util/files.ts';
import { count, fields } from '../util/unknown.ts';
import { autoMarkDone } from './autodone.ts';
import type { Host } from './context.ts';
import { accountOf, roots } from './folders.ts';
import type { Answers, Asked, BootStep } from './protocol.ts';
import {
  liveIds,
  noteRestart,
  readMark,
  readSnapshot,
  recordLifecycle,
  renameHint,
  safeLifecycle,
  snapshotFile,
  snapshotName,
  type Snapshot,
} from './state.ts';

function bootTime(h: Host): number {
  return h.now() - h.uptime() * 1000;
}

type Saved = { saved: false; file: string; reason: string } | { saved: true; file: string; count: number };

/**
 * Record which sessions run right now, per root: the background ones for `boot` to bring back after a
 * reboot, the others so that it is known what the reboot ended. Read from the registry (no supervisor is started). Skipped until `boot` has run since
 * this machine started, so an early run cannot overwrite the list a reboot left behind.
 */
export function snapshot(h: Host): Saved {
  const file = snapshotFile(h);
  const prev = readSnapshot(h);
  const booted = count(fields(readJson(path.join(h.stateDir, 'boot.json'))).at);
  const since = bootTime(h);
  if (prev && prev.savedAt < since && !(booted !== null && booted >= since)) {
    return { saved: false, file, reason: 'the list predates this boot and boot has not run yet' };
  }
  const out: Snapshot = { savedAt: h.now(), roots: {}, others: {} };
  let running = 0;
  for (const root of roots(h)) {
    const alive = harness.registry(root).filter((e) => h.isLive(e.pid));
    const live = alive.flatMap((e) =>
      e.background && e.id ? [{ id: e.id, sessionId: e.sessionId, name: e.name }] : [],
    );
    out.roots[root.dir] = live;
    out.others[root.dir] = alive.flatMap((e) => (e.background ? [] : (e.sessionId ?? [])));
    running += live.length;
  }
  writeJsonAtomic(file, out);
  return { saved: true, file, count: running };
}

/**
 * What the 5-minute timer runs: the snapshot, then the supervisors' new log lines recorded
 * (see lifecycle), then sessions asleep past the auto-done limit marked done. No later step can
 * undo or fail the snapshot; their errors are reported in the result.
 */
export function snapshotAll(h: Host): Answers['snapshot'] {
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
export function bootPlan(h: Host): BootStep[] {
  const snap = readSnapshot(h);
  return roots(h).flatMap((root) => {
    const events = safeLifecycle(h, root).sessions;
    const ids = new Map<string, BootStep['from']>();
    for (const e of snap?.roots[root.dir] ?? []) ids.set(e.id, 'snapshot');
    for (const id of harness.strandedIds(h, root)) if (!ids.has(id)) ids.set(id, 'roster');
    const live = liveIds(h, root);
    return [...ids].map(([id, from]): BootStep => {
      const st = harness.jobState(root, id);
      const runs = live.has(id) || (st?.sessionId ? live.has(st.sessionId) : false);
      const skip = whyLeft(st, readMark(h, root.account, id), events[id]) ?? (runs ? 'already running' : null);
      // A job that keeps no name comes back as its id; the snapshot still has the name it ran under.
      const lost = st && !st.name ? snapshotName(snap, root, id) : null;
      return {
        account: root.account,
        rootDir: root.dir,
        id,
        name: st?.name ?? lost,
        from,
        skip,
        ...(lost ? { nameLost: true } : {}),
      };
    });
  });
}

/** Why a session that ran before the reboot is not brought back, or null when the reboot is all that ended it. */
function whyLeft(st: JobState | null, mark: Mark | null, ev: SessionEvent | undefined): string | null {
  if (!st) return 'removed';
  if (st.shell) return 'a shell command, which would run again';
  if (harness.markHolds(mark, ev)) return mark.mark === 'parked' ? 'parked' : 'marked done';
  if (ev?.event === 'killed-by-shutdown') return null;
  if (st.state === 'stopped' || ev?.event === 'killed') return 'stopped on purpose';
  return ev?.event === 'retired' ? `asleep (retired by its supervisor: ${ev.cause})` : null;
}

/**
 * The command that respawns one background session. The first respawn starts the supervisor
 * as its child, and when boot runs as a systemd unit, systemd kills everything left in the
 * unit's cgroup once boot exits, the supervisor and the sessions it just restarted included.
 * Under systemd (INVOCATION_ID is set for every unit) the respawn therefore runs in its own
 * transient scope, which outlives the unit.
 */
export function respawnCommand(h: Host, id: string): [bin: string, args: string[]] {
  const [bin, ...args] = harness.respawnArgv(h, id);
  if (h.platform !== 'linux' || !h.env.INVOCATION_ID) return [bin, args];
  const description = '--description=Claude Code background supervisor (agents boot)';
  return ['systemd-run', ['--user', '--scope', '--collect', '--quiet', description, bin, ...args]];
}

/** Respawn what `bootPlan` picks, log it, and mark that boot ran. */
export function boot(h: Host, { dryRun = false }: Asked['boot'] = {}): Answers['boot'] {
  const plan = bootPlan(h);
  if (!dryRun && plan.some((p) => !p.skip)) harness.requireProgram(h);
  for (const p of plan) {
    if (p.skip) p.result = `skipped: ${p.skip}`;
    else p.result = dryRun ? 'would respawn' : respawn(h, p);
  }
  if (!dryRun) {
    noteRestart(h, bootTime(h), readSnapshot(h));
    const at = h.now();
    const time = new Date(at).toISOString();
    const log = plan.map((p) => `${time} ${p.account} ${p.id} ${p.name ?? ''} (${p.from}): ${p.result}\n`);
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(path.join(h.stateDir, 'boot.log'), log.join('') || `${time} nothing to respawn\n`);
    writeJsonAtomic(path.join(h.stateDir, 'boot.json'), { at, plan });
  }
  return { dryRun, plan };
}

/** Bring one session back; gives how that went, for the log. */
function respawn(h: Host, p: BootStep): string {
  const root = accountOf(h, { root: { account: p.account } });
  const [bin, args] = respawnCommand(h, p.id);
  const r = h.exec(bin, args, { env: harness.rootEnv(h, root), cwd: h.home, timeout: 90000 });
  if (r.code !== 0) return `failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`;
  return p.nameLost && p.name ? `respawned (${renameHint(p.id, null, p.name)})` : 'respawned';
}
