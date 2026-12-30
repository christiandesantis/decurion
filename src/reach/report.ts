'use strict';

/** A host that cannot be connected to and only sends its list, as a file. */

const fs = require('node:fs');

const harness = require('../harness');
const { matching } = require('../host/find');
const { abilities } = require('../host/list');

/**
 * A session as another machine's `agents ls --json` printed it, as a row of lib/host/list.js. Its
 * abilities were true over there; from here it can only be looked at.
 */
function reportedRow({ host: _, ...s }, here) {
  const rest = typeof s.key === 'string' && s.key.startsWith(`${here}/`) ? s.key.slice(here.length + 1) : null;
  return {
    ...s,
    key: rest,
    origin: harness.ORIGINS.includes(s.origin) ? s.origin : 'unknown',
    can: abilities(),
    reported: true,
    elsewhere: Array.isArray(s.elsewhere) ? s.elsewhere : [],
    subagents: Array.isArray(s.subagents)
      ? s.subagents.map((a) => ({
          ...a,
          parent: a.parentKind === 'subagent' ? a.parent : null,
          running: a.state === 'running',
        }))
      : null,
  };
}

/** Why nothing can be done on a host, or with one of its sessions, that only sends its list. */
function onlyReports(name, session = null) {
  const link = session && session.elsewhere[0] && session.elsewhere[0].link;
  return `${name} only reports its sessions, so they can be listed and nothing else${link ? `; this one also answers at ${link}` : ''}`;
}

/** Answer a request from the file a host's report is in. */
function fromReport({ name, reports }, req) {
  let text;
  try {
    text = fs.readFileSync(reports, 'utf8');
  } catch (e) {
    return { ok: false, error: `no report at ${reports} (${e.code || e.message})`, code: 'unreachable' };
  }
  let report = null;
  try {
    report = JSON.parse(text);
  } catch {}
  if (
    !report ||
    report.schema !== 1 ||
    report.ok !== true ||
    !Array.isArray(report.sessions) ||
    !Number.isFinite(Date.parse(report.at))
  ) {
    return { ok: false, error: `${reports} is not what agents ls --json prints`, code: 'unreachable' };
  }
  const sessions = report.sessions
    .filter((s) => s && s.host === report.here && typeof s.account === 'string')
    .map((s) => reportedRow(s, report.here));
  if (req.op === 'list')
    return {
      ok: true,
      result: { home: null, roots: [], errors: [], sessions, reportedAt: new Date(report.at).toISOString() },
    };
  if (req.op === 'check') return { ok: true, result: { reportedAt: new Date(report.at).toISOString() } };
  if (req.op !== 'find') return { ok: false, error: onlyReports(name), code: 'refused' };
  const { by, hits } = matching(sessions, String(req.query), req.account);
  return {
    ok: true,
    result: { by, matches: hits.map((session) => ({ session, root: { account: session.account } })) },
  };
}

module.exports = { onlyReports, fromReport };
