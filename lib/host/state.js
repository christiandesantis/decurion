'use strict';

/**
 * What `agents` itself remembers of sessions, in its state folder: marks (parked, done) and each
 * session's last event.
 */

const path = require('node:path');

const harness = require('../harness');
const { readJson, writeJsonAtomic } = require('../util/files');
const { DEFAULT_ACCOUNT } = require('./config');
const { roots } = require('./folders');

// Every class of background session that may still have work left: all but running, parked and done.
const UNFINISHED = new Set(['asleep-says-finished', 'asleep-waiting-for-you', 'asleep-stuck', 'interrupted', 'stopped-by-hand', 'asleep-other']);

/** The name an account has in the state folder. The default one keeps its own when the config calls it something else, so that its marks stay. */
function stateName(h, account) {
  return account === h.config.defaultAccount ? DEFAULT_ACCOUNT : account;
}

function lifecycleFile(h, root) {
  return path.join(h.stateDir, 'lifecycle', `${stateName(h, root.account)}.json`);
}

/**
 * A root's lifecycle record: what `agents snapshot` saved, plus the log lines written since,
 * so it is current. With `save` the result is written back and sessions whose job folder is
 * gone are dropped from it.
 * @returns {{ log: object|null, shutdown: object|null, sessions: Record<string, object> }}
 */
function lifecycle(h, root, { save = false } = {}) {
  const file = lifecycleFile(h, root);
  const saved = readJson(file);
  const rec = saved && saved.sessions && typeof saved.sessions === 'object' ? saved : { log: null, shutdown: null, sessions: {} };
  const read = harness.readLogSince(harness.logFile(root), rec.log);
  if (read) {
    for (const line of read.text.split(/\r?\n/)) {
      const e = harness.parseLogLine(line);
      if (e) harness.applyLogEvent(rec, e);
    }
    rec.log = read.log;
  }
  if (save) {
    const kept = new Set(harness.jobIds(root));
    for (const id of Object.keys(rec.sessions)) if (!kept.has(id)) delete rec.sessions[id];
    rec.savedAt = new Date(h.now()).toISOString();
    writeJsonAtomic(file, rec);
  }
  return rec;
}

/** A root's lifecycle record for reading only; an empty one when the log or the record cannot be read. */
function safeLifecycle(h, root) {
  try {
    return lifecycle(h, root);
  } catch {
    return { log: null, shutdown: null, sessions: {} };
  }
}

/** What the 5-minute snapshot records of the supervisors' logs, root by root; never throws, a root that fails is reported. */
function recordLifecycle(h) {
  const out = [];
  try {
    for (const root of roots(h)) {
      try {
        out.push({ account: root.account, sessions: Object.keys(lifecycle(h, root, { save: true }).sessions).length });
      } catch (e) {
        out.push({ account: root.account, error: e.message });
      }
    }
  } catch (e) {
    out.push({ error: e.message });
  }
  return out;
}

function markFile(h, account, id) {
  return path.join(h.stateDir, 'marks', stateName(h, account), `${id}.json`);
}

/** The mark on a session (`parked` or `done`), kept by `agents` on this host; null when none. */
function readMark(h, account, id) {
  return id && /^[0-9a-f]{6,}$/.test(id) ? readJson(markFile(h, account, id)) : null;
}

/** Note on a session's mark that it was woken through `agents`, so the mark no longer counts; its handoff stays readable. */
function markWoken(h, account, id) {
  const mark = readMark(h, account, id);
  if (!mark || mark.wokenAt) return mark;
  mark.wokenAt = new Date(h.now()).toISOString();
  writeJsonAtomic(markFile(h, account, id), mark);
  return mark;
}

/** What `ls` carries for a sleeping session: its class's details, the mark cut to what a reader needs. */
function sleepFields(c) {
  const m = c.mark;
  return {
    claim: c.claim, since: c.since, cause: c.cause, state: c.state, needs: c.needs,
    mark: m ? { mark: m.mark, at: m.at, handoff: m.handoff || null, note: m.note || null, wokenAt: m.wokenAt || null, auto: m.auto === true } : null,
  };
}

/**
 * The name the last snapshot saw a background session run under on a root, or null. A session
 * that already came back nameless runs under its id, which is no name.
 */
function snapshotName(snap, root, id) {
  const e = ((snap && snap.roots && snap.roots[root.dir]) || []).find((x) => x && x.id === id);
  return e && e.name && e.name !== id ? e.name : null;
}

/** What to say when a background job keeps no name, or another one, so a restart shows it under that instead. */
function renameHint(id, stored, name) {
  return `its background job keeps ${stored ? `the name ${stored}` : 'no name'}, so a restart shows it as ${stored || id}, not ${name}; to fix that: agents open ${id}, then /rename ${name}`;
}

module.exports = { UNFINISHED, lifecycle, safeLifecycle, recordLifecycle, markFile, readMark, markWoken, sleepFields, snapshotName, renameHint };
