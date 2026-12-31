/**
 * Bringing sessions back after a reboot, and what the snapshot does every five minutes for that.
 */

import fs from 'node:fs';
import path from 'node:path';

import type { BootStep, Ran } from '../harness/index.ts';
import { readJson, writeJsonAtomic } from '../util/files.ts';
import { oneLine } from '../util/text.ts';
import { count, errorText, fields } from '../util/unknown.ts';
import { autoMarkDone } from './autodone.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import { withSessions } from './list.ts';
import type { AccountError, Answers, Asked } from './protocol.ts';
import { noteRestart, readSnapshot, snapshotFile, type Snapshot } from './state.ts';

function bootTime(h: Host): number {
  return h.now() - h.uptime() * 1000;
}

type Saved =
  { saved: false; file: string; reason: string } | { saved: true; file: string; count: number; failed: AccountError[] };

/**
 * Record which sessions run right now, per root: the background ones for `boot` to bring back after a
 * reboot, the others so that it is known what the reboot ended. Read from the registry (no supervisor is started). Skipped until `boot` has run since
 * this machine started, so an early run cannot overwrite the list a reboot left behind. An account that
 * fails keeps what was noted of it, and does not keep the others from being noted.
 */
export async function snapshot(h: Host): Promise<Saved> {
  const file = snapshotFile(h);
  const prev = readSnapshot(h);
  const booted = count(fields(readJson(path.join(h.stateDir, 'boot.json'))).at);
  const since = bootTime(h);
  if (prev && prev.savedAt < since && !(booted !== null && booted >= since)) {
    return { saved: false, file, reason: 'the list predates this boot and boot has not run yet' };
  }
  const out: Snapshot = { savedAt: h.now(), roots: {}, others: {} };
  const failed: AccountError[] = [];
  let running = 0;
  for (const root of roots(h)) {
    let all: Ran[];
    try {
      all = await withSessions(h, root, (x) => x.running());
    } catch (e) {
      failed.push({ account: root.account, error: errorText(e) });
      out.roots[root.dir] = prev?.roots[root.dir] ?? [];
      out.others[root.dir] = prev?.others[root.dir] ?? [];
      continue;
    }
    const live = all.flatMap((e) => (e.id === null ? [] : [{ ...e, id: e.id }]));
    out.roots[root.dir] = live;
    out.others[root.dir] = all.flatMap((e) => (e.id === null ? (e.sessionId ?? []) : []));
    running += live.length;
  }
  writeJsonAtomic(file, out);
  return { saved: true, file, count: running, failed };
}

/**
 * What the 5-minute timer runs: the snapshot, then the supervisors' new log lines recorded
 * (see lifecycle), then sessions asleep past the auto-done limit marked done. No later step can
 * undo or fail the snapshot; their errors are reported in the result.
 */
export async function snapshotAll(h: Host): Promise<Answers['snapshot']> {
  const saved = await snapshot(h);
  return { ...saved, lifecycle: await remember(h), autoDone: await autoMarkDone(h) };
}

/** Have each harness keep what its own log will forget; never throws, an account that fails is reported. */
async function remember(h: Host): Promise<Answers['snapshot']['lifecycle']> {
  const out: Answers['snapshot']['lifecycle'] = [];
  for (const root of roots(h)) {
    const { account } = root;
    try {
      const sessions = await withSessions(h, root, (all) => all.remember?.());
      if (sessions !== undefined) out.push({ account, sessions });
    } catch (e) {
      out.push({ account, error: errorText(e) });
    }
  }
  return out;
}

/** Bring back what the restart of the machine ended and only that, log it, and mark that boot ran. */
export async function boot(h: Host, { dryRun = false }: Asked['boot'] = {}): Promise<Answers['boot']> {
  const before = readSnapshot(h);
  const plan: BootStep[] = [];
  for (const root of roots(h))
    plan.push(
      ...((await withSessions(h, root, (all) => all.revive?.(before?.roots[root.dir] ?? [], { dryRun }))) ?? []),
    );
  if (!dryRun) {
    noteRestart(h, bootTime(h), before);
    const at = h.now();
    const time = new Date(at).toISOString();
    const log = plan.map(
      (p) => `${oneLine(`${time} ${p.account} ${p.id} ${p.name ?? ''} (${p.from}): ${p.result}`)}\n`,
    );
    fs.mkdirSync(h.stateDir, { recursive: true });
    fs.appendFileSync(path.join(h.stateDir, 'boot.log'), log.join('') || `${time} nothing to respawn\n`);
    writeJsonAtomic(path.join(h.stateDir, 'boot.json'), { at, plan });
  }
  return { dryRun, plan };
}
