/** Marking a session done that has slept past the limit of the config, `autoDoneAfterDays`. */

import type { Root, SessionClass, Sleep } from '../harness/index.ts';
import { toMs } from '../util/text.ts';
import { errorText } from '../util/unknown.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import { withSessions } from './list.ts';
import type { AutoDone } from './protocol.ts';
import { saveMark, unfinished } from './state.ts';

const DAY_MS = 86400000;

/**
 * Whether a session is due to be marked done at `at`: a background session that is not running
 * and is in a class that may have work left, asleep for more than `afterDays`. Asleep counts
 * from its class's `since`, and never from before a lapsed mark or its waking, so a session
 * woken from a mark gets the full time again.
 */
export function autoDoneDue(
  s: { kind: string; running: boolean; heldElsewhere?: boolean; class: SessionClass | null; sleep: Sleep | null },
  afterDays: number,
  at: number,
): boolean {
  if (s.kind !== 'background' || s.running || s.heldElsewhere || !unfinished(s) || !s.sleep) return false;
  const since = toMs(s.sleep.since);
  if (!Number.isFinite(since)) return false;
  const marked = [s.sleep.mark?.at, s.sleep.mark?.wokenAt].map(toMs).filter(Number.isFinite);
  return at - Math.max(since, ...marked) > afterDays * DAY_MS;
}

/**
 * One account's sessions that are due now, as the harness knows them without being asked anew, marked done
 * with `auto: true`. A lapsed mark's handoff is kept in the new one.
 */
async function autoMarkRoot(h: Host, root: Root, afterDays: number): Promise<AutoDone['marked']> {
  const now = h.now();
  const marked: AutoDone['marked'] = [];
  for (const s of (await withSessions(h, root, (all) => all.dormant?.())) ?? []) {
    const { id, sessionId, name, cwd, since } = s;
    if (!autoDoneDue({ kind: 'background', running: false, class: s.class, sleep: s }, afterDays, now)) continue;
    saveMark(h, {
      mark: 'done',
      at: new Date(now).toISOString(),
      id,
      sessionId,
      name,
      account: root.account,
      cwd,
      handoff: s.mark?.handoff ?? null,
      note: `auto: asleep over ${afterDays} days`,
      auto: true,
      wokenAt: null,
    });
    marked.push({ account: root.account, id, name, class: s.class, since });
  }
  return marked;
}

/**
 * The snapshot's auto-done step: when the config sets `autoDoneAfterDays`, mark done every
 * background session on every account that has slept past it. Never throws; an account that
 * fails is reported.
 */
export async function autoMarkDone(h: Host): Promise<AutoDone> {
  const res: AutoDone = { afterDays: h.config.autoDoneAfterDays, marked: [], errors: [] };
  if (!res.afterDays) return res;
  for (const root of roots(h)) {
    try {
      res.marked.push(...(await autoMarkRoot(h, root, res.afterDays)));
    } catch (e) {
      res.errors.push({ account: root.account, error: errorText(e) });
    }
  }
  return res;
}
