/** Bringing background sessions back after a restart of the machine. */

import type { Machine, Memory } from '../contract.ts';
import type { BootStep, JobState, Mark, Ran, Root, SessionEvent } from '../types.ts';
import { rootEnv } from './accounts.ts';
import { respawnArgv } from './control.ts';
import { liveIds, safeLifecycle } from './lifecycle.ts';
import { requireProgram } from './program.ts';
import { jobState, strandedIds } from './sessions.ts';
import { markHolds } from './supervisor.ts';

/** Respawn what `bootPlan` picks. It decides for every session before the first respawn. */
export function revive(
  h: Machine,
  root: Root,
  memory: Memory,
  before: readonly Ran[],
  { dryRun }: { dryRun: boolean },
): BootStep[] {
  const plan = bootPlan(h, root, memory, before);
  if (!dryRun && plan.some((p) => !p.skip)) requireProgram(h);
  for (const p of plan) {
    if (p.skip) p.result = `skipped: ${p.skip}`;
    else p.result = dryRun ? 'would respawn' : respawn(h, root, p);
  }
  return plan;
}

/** What to say when a background job keeps no name, so that a restart shows it as its id. */
export function renameHint(id: string, name: string): string {
  return `its background job keeps no name, so a restart shows it as ${id}, not ${name}; to fix that: agents open ${id}, then /rename ${name}`;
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
export function bootPlan(h: Machine, root: Root, memory: Memory, before: readonly Ran[]): BootStep[] {
  const events = safeLifecycle(h, root).sessions;
  const ids = new Map<string, BootStep['from']>();
  for (const e of before) if (e.id) ids.set(e.id, 'snapshot');
  for (const id of strandedIds(h, root)) if (!ids.has(id)) ids.set(id, 'roster');
  const live = liveIds(h, root);
  return [...ids].map(([id, from]): BootStep => {
    const st = jobState(root, id);
    const runs = live.has(id) || isOpen(st, live);
    const skip = whyLeft(st, memory.mark(id), events[id]) ?? (runs ? 'already running' : null);
    // A job that keeps no name comes back as its id; the snapshot still has the name it ran under.
    const lost = st && !st.name ? nameIn(before, id) : null;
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
}

/** Whether something has the conversation open that a session would go on with, which after a `/clear` is not the one it began with. */
export function isOpen(st: JobState | null, live: ReadonlySet<string>): boolean {
  return live.has(st?.resumes ?? st?.sessionId ?? '');
}

/** The name a session ran under, or null. One that already came back nameless runs under its id, which is no name. */
export function nameIn(before: readonly Ran[], id: string): string | null {
  const name = before.find((x) => x.id === id)?.name;
  return name && name !== id ? name : null;
}

/** Why a session that ran before the reboot is not brought back, or null when the reboot is all that ended it. */
function whyLeft(st: JobState | null, mark: Mark | null, ev: SessionEvent | undefined): string | null {
  if (!st) return 'removed';
  if (st.shell) return 'a shell command, which would run again';
  if (markHolds(mark, ev)) return mark.mark === 'parked' ? 'parked' : 'marked done';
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
export function respawnCommand(h: Machine, id: string): [bin: string, args: string[]] {
  const [bin, ...args] = respawnArgv(h, id);
  if (h.platform !== 'linux' || !h.env.INVOCATION_ID) return [bin, args];
  const description = '--description=Claude Code background supervisor (agents boot)';
  return ['systemd-run', ['--user', '--scope', '--collect', '--quiet', description, bin, ...args]];
}

/** Bring one session back; gives how that went, for the log. */
function respawn(h: Machine, root: Root, p: BootStep): string {
  const [bin, args] = respawnCommand(h, p.id);
  const r = h.exec(bin, args, { env: rootEnv(h, root), cwd: h.home, timeout: 90000 });
  if (r.code !== 0) return `failed: ${(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.code}`}`;
  return p.nameLost && p.name ? `respawned (${renameHint(p.id, p.name)})` : 'respawned';
}
