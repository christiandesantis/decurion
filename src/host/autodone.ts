/** Marking a session done that has slept past the limit of the config, `autoDoneAfterDays`. */

import * as harness from '../harness/index.ts';
import type { Root, SessionClass, Sleep } from '../harness/index.ts';
import { toMs } from '../util/text.ts';
import { errorText } from '../util/unknown.ts';
import type { Host } from './context.ts';
import { roots } from './folders.ts';
import type { AutoDone } from './protocol.ts';
import { liveIds, readMark, safeLifecycle, saveMark, sleepFields, unfinished } from './state.ts';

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
 * One account's sessions that are due now, read from the job folders, the supervisor's
 * lifecycle record and the registry (no `claude` call), then marked done with `auto: true`.
 * A live process on the session, or a mark that holds, leaves it alone. A lapsed mark's handoff
 * is kept in the new one.
 */
function autoMarkRoot(h: Host, root: Root, afterDays: number): AutoDone['marked'] {
  const live = liveIds(h, root);
  const events = safeLifecycle(h, root).sessions;
  const now = h.now();
  const marked: AutoDone['marked'] = [];
  for (const id of harness.jobIds(root)) {
    if (live.has(id)) continue;
    const st = harness.jobState(root, id);
    if (!st || (st.sessionId && live.has(st.sessionId))) continue;
    const prev = readMark(h, root.account, id);
    const c = harness.classify(
      { kind: 'background', running: false, state: st.state },
      { ev: events[id], st, mark: prev },
    );
    if (!autoDoneDue({ kind: 'background', running: false, class: c.class, sleep: sleepFields(c) }, afterDays, now))
      continue;
    const mark = {
      mark: 'done' as const,
      at: new Date(now).toISOString(),
      id,
      sessionId: st.sessionId,
      name: st.name,
      account: root.account,
      cwd: st.cwd,
      handoff: prev?.handoff ?? null,
      note: `auto: asleep over ${afterDays} days`,
      auto: true,
      wokenAt: null,
    };
    saveMark(h, mark);
    marked.push({ account: root.account, id, name: mark.name, class: c.class, since: c.since });
  }
  return marked;
}

/**
 * The snapshot's auto-done step: when the config sets `autoDoneAfterDays`, mark done every
 * background session on every account that has slept past it. Never throws; an account that
 * fails is reported.
 */
export function autoMarkDone(h: Host): AutoDone {
  const res: AutoDone = { afterDays: h.config.autoDoneAfterDays, marked: [], errors: [] };
  if (!res.afterDays) return res;
  for (const root of roots(h)) {
    try {
      res.marked.push(...autoMarkRoot(h, root, res.afterDays));
    } catch (e) {
      res.errors.push({ account: root.account, error: errorText(e) });
    }
  }
  return res;
}
