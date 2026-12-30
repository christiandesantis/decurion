/**
 * What has happened to each background session, kept by us: the supervisor's log does not reach back for
 * ever. An older or newer version may have written the file, so what cannot be read is left out.
 */

import { readJson, writeJsonAtomic } from '../../util/files.ts';
import { either, fields, isFields, isNumber, isText, oneOf, shape, type Guard } from '../../util/unknown.ts';
import type { Machine } from '../contract.ts';
import type { Lifecycle, LogPosition, RootRef, SessionEvent } from '../types.ts';
import { jobIds, registry } from './sessions.ts';
import { updateEvents } from './supervisor.ts';

/** The ids, short and whole, of the sessions of an account that have a process. */
export function liveIds(h: Machine, root: RootRef): Set<string> {
  const live = registry(root).filter((e) => h.isLive(e.pid));
  return new Set(live.flatMap((e) => [e.id, e.sessionId]).filter((id) => id !== null));
}

function recordOf(h: Machine, root: RootRef): string {
  return h.recordFile('lifecycle', root.account);
}

const isLogPosition: Guard<LogPosition> = shape({ ino: isNumber, headLen: isNumber, head: isText, offset: isNumber });
const isShutdown = shape({ cause: isText, at: isText });
const START = { startedAt: isText };
const isSessionEvent: Guard<SessionEvent> = either(
  either(
    shape({ event: oneOf(['started', 'killed']), at: isText }, START),
    shape({ event: oneOf(['ended']), at: isText, reason: isText }, START),
  ),
  either(
    shape({ event: oneOf(['retired']), at: isText, cause: isText, idle: isText }, START),
    shape({ event: oneOf(['killed-by-shutdown']), at: isText, cause: isText }, START),
  ),
);

/** A lifecycle record as it was saved. Without the events the log has to be read from its start again. */
function lifecycleIn(saved: unknown): Lifecycle {
  const { log, shutdown, sessions } = fields(saved);
  if (!isFields(sessions)) return { log: null, shutdown: null, sessions: {} };
  const rec: Lifecycle = {
    log: isLogPosition(log) ? log : null,
    shutdown: isShutdown(shutdown) ? shutdown : null,
    sessions: {},
  };
  for (const [id, event] of Object.entries(sessions)) if (isSessionEvent(event)) rec.sessions[id] = event;
  return rec;
}

/**
 * A root's lifecycle record: what `agents snapshot` saved, plus the log lines written since,
 * so it is current. With `save` the result is written back and sessions whose job folder is
 * gone are dropped from it.
 */
export function lifecycle(h: Machine, root: RootRef, { save = false } = {}): Lifecycle {
  const file = recordOf(h, root);
  const rec = lifecycleIn(readJson(file));
  updateEvents(root, rec);
  if (save) {
    const kept = new Set(jobIds(root));
    rec.sessions = Object.fromEntries(Object.entries(rec.sessions).filter(([id]) => kept.has(id)));
    rec.savedAt = new Date(h.now()).toISOString();
    writeJsonAtomic(file, rec);
  }
  return rec;
}

/** A root's lifecycle record for reading only; an empty one when the log or the record cannot be read. */
export function safeLifecycle(h: Machine, root: RootRef): Lifecycle {
  try {
    return lifecycle(h, root);
  } catch {
    return { log: null, shutdown: null, sessions: {} };
  }
}
