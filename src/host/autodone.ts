'use strict';

/** Marking a session done that has slept past the limit of the config, `autoDoneAfterDays`. */

const harness = require('../harness');
const { writeJsonAtomic } = require('../util/files');
const { toMs } = require('../util/text');
const { roots } = require('./folders');
const { markFile, readMark, safeLifecycle, sleepFields, UNFINISHED } = require('./state');

const DAY_MS = 86400000;

/**
 * Whether a session is due to be marked done at `at`: a background session that is not running
 * and is in a class that may have work left, asleep for more than `afterDays`. Asleep counts
 * from its class's `since`, and never from before a lapsed mark or its waking, so a session
 * woken from a mark gets the full time again.
 */
function autoDoneDue(s, afterDays, at) {
  if (!s || s.kind !== 'background' || s.running || s.heldElsewhere || !UNFINISHED.has(s.class) || !s.sleep)
    return false;
  const since = toMs(s.sleep.since);
  if (!Number.isFinite(since)) return false;
  const m = s.sleep.mark;
  const from = Math.max(since, ...(m ? [toMs(m.at), toMs(m.wokenAt)].filter(Number.isFinite) : []));
  return at - from > afterDays * DAY_MS;
}

/**
 * One account's sessions that are due now, read from the job folders, the supervisor's
 * lifecycle record and the registry (no `claude` call), then marked done with `auto: true`.
 * A live process on the session, or a mark that holds, leaves it alone. A lapsed mark's handoff
 * is kept in the new one.
 */
function autoMarkRoot(h, root, afterDays) {
  const live = new Set();
  for (const e of harness.registry(root)) {
    if (!h.isLive(e.pid)) continue;
    if (e.id) live.add(e.id);
    if (e.sessionId) live.add(e.sessionId);
  }
  const events = safeLifecycle(h, root).sessions;
  const now = h.now();
  const marked = [];
  for (const id of harness.jobIds(root)) {
    if (live.has(id)) continue;
    const st = harness.jobState(root, id);
    if (!st || (st.sessionId && live.has(st.sessionId))) continue;
    const prev = readMark(h, root.account, id);
    const c = harness.classify(
      { kind: 'background', running: false, state: st.state },
      { ev: events[id] || null, st, mark: prev },
    );
    if (!autoDoneDue({ kind: 'background', running: false, class: c.class, sleep: sleepFields(c) }, afterDays, now))
      continue;
    const mark = {
      mark: 'done',
      at: new Date(now).toISOString(),
      id,
      sessionId: st.sessionId || null,
      name: st.name || null,
      account: root.account,
      cwd: st.cwd || null,
      handoff: (prev && prev.handoff) || null,
      note: `auto: asleep over ${afterDays} days`,
      auto: true,
    };
    writeJsonAtomic(markFile(h, root.account, id), mark);
    marked.push({ account: root.account, id, name: mark.name, class: c.class, since: c.since });
  }
  return marked;
}

/**
 * The snapshot's auto-done step: when the config sets `autoDoneAfterDays`, mark done every
 * background session on every account that has slept past it. Never throws; an account that
 * fails is reported.
 * @returns {{ afterDays: number|null, marked: object[], errors: object[] }}
 */
function autoMarkDone(h) {
  const res = { afterDays: h.config.autoDoneAfterDays, marked: [], errors: [] };
  if (!res.afterDays) return res;
  for (const root of roots(h)) {
    try {
      res.marked.push(...autoMarkRoot(h, root, res.afterDays));
    } catch (e) {
      res.errors.push({ account: root.account, error: e.message });
    }
  }
  return res;
}

module.exports = { autoDoneDue, autoMarkDone };
