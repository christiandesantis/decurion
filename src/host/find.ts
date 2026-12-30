'use strict';

/** The one session that a key, an id or a name means, and why some cannot be opened or ended. */

const harness = require('../harness');
const { Failure } = require('../util/errors');
const { roots } = require('./folders');
const { endedRow, list } = require('./list');

const WHOLE_ID = /^(?:([A-Za-z0-9][\w-]*)\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/; // of a conversation, or a key without its host

/** A conversation that ended, by its whole id or key; none for anything else, since a name could mean many. */
function endedById(rs, query, account) {
  const [, on, sessionId] = WHOLE_ID.exec(query) || [];
  if (!sessionId) return [];
  return rs
    .filter((root) => (!account || root.account === account) && (!on || root.account === on))
    .flatMap((root) => {
      const file = harness.transcriptFile(root, { sessionId }, null);
      return (file && endedRow(root, sessionId, file)) || [];
    });
}

/** The rows of a list that a key, an id or a name can mean, and by which of these it was found (see find). */
function matching(all, q, account) {
  const sessions = account ? all.filter((s) => s.account === account) : all;
  const byKey = sessions.filter((s) => s.key === q);
  const byId = byKey.length
    ? byKey
    : sessions.filter(
        (s) =>
          s.id === q ||
          s.sessionId === q ||
          (q.length >= 6 && ((s.id && s.id.startsWith(q)) || (s.sessionId && s.sessionId.startsWith(q)))),
      );
  const exact = byId.length ? [] : sessions.filter((s) => s.name === q);
  const part =
    byId.length || exact.length ? [] : sessions.filter((s) => s.name && s.name.toLowerCase().includes(q.toLowerCase()));
  const by = byId.length ? 'id' : exact.length ? 'name' : part.length ? 'part' : null;
  let hits = byId.length ? byId : exact.length ? exact : part;
  if (hits.length > 1) {
    const bgRunning = hits.filter((s) => s.kind === 'background' && s.running);
    const lineages = new Set(hits.map((s) => s.sessionId || s.id));
    if (bgRunning.length === 1 && lineages.size === 1) hits = bgRunning;
    else if (lineages.size === 1) hits = [hits.find((s) => s.kind === 'background') || hits[0]];
  }
  return { by, hits };
}

/**
 * The sessions a key, an id or a name can mean on this host, on one account when `account` is
 * given: a key (without its host) is exactly one; else an id or session id (or a prefix of one
 * from 6 characters), else an exact name, else part of a name, else the whole id of a
 * conversation that ended. Copies of one conversation collapse to one: a running background session
 * wins over its own stopped or interactive copies.
 * @returns {{ by: string|null, matches: { session: object, root: { account: string, dir: string } }[], program: string, home: string }}
 */
function find(h, query, { account } = {}) {
  if (!query) throw new Failure('a session name or id is needed', 'usage');
  const q = String(query);
  const rs = roots(h);
  const { sessions: all } = list(h);
  const { by, hits } = matching(all, q, account);
  const ended = by ? [] : endedById(rs, q, account);
  const matches = (by ? hits : ended).map((s) => {
    const root = rs.find((r) => r.account === s.account);
    return { session: s, root: { account: root.account, dir: root.dir, plain: root.plain } };
  });
  return { by: ended.length ? 'id' : by, matches, program: h.program, home: h.home };
}

/** Where a session comes from, or what Claude Code calls it when that is not known. */
function originText(s) {
  return s.origin && s.origin !== 'unknown' ? s.origin : s.kind;
}

/** One line per match, for a refusal that asks the caller to pick. */
function matchLines(matches, hostName) {
  return matches
    .map((m) => {
      const s = m.session;
      const kind = `${originText(s)}${s.running ? '' : ', stopped'}`;
      return `  ${hostName ? `${hostName}  ` : ''}${m.root.account}  ${s.name || '(unnamed)'}  ${s.id || (s.sessionId || '').slice(0, 8)}  ${kind}`;
    })
    .join('\n');
}

/** The one session a name or id means on this host (see find); refuses none or several. */
function resolve(h, query, opts = {}) {
  const f = find(h, query, opts);
  const q = String(query);
  if (!f.matches.length)
    throw new Failure(
      `no session "${q}"${opts.account ? ` on the ${opts.account} account` : ''} on this host`,
      'not-found',
    );
  if (f.matches.length > 1) {
    throw new Failure(
      `"${q}" matches ${f.matches.length} sessions; give the id, or --account to pick an account:\n${matchLines(f.matches)}`,
      'ambiguous',
    );
  }
  return { session: f.matches[0].session, root: f.matches[0].root, program: f.program, home: f.home };
}

const WHOSE = {
  terminal: 'is open in a terminal, not a background session',
  desktop: 'belongs to the Claude Desktop app, not a background session',
  editor: 'is open in an editor, not a background session',
  script: 'belongs to a script or program, not a background session',
  cloud: 'runs in the cloud, not as a background session',
};

/** Whose a session is that `agents` cannot open or end, in words that follow a refusal; null for a background one. */
function notOurs(s) {
  const who = s.name || s.sessionId;
  if (s.found) return `${who} has ended, and only its conversation is left`;
  return s.kind === 'background' ? null : `${who} ${WHOSE[s.origin] || 'is not a background session'}`;
}

/** Refuse what works only with background sessions for any other. */
function requireBackground(s, does) {
  const why = notOurs(s);
  if (why) throw new Failure(`refused: ${why}; ${does} only background sessions`, 'refused');
}

module.exports = { matching, find, originText, resolve, notOurs, requireBackground };
