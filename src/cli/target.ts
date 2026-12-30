'use strict';

/** Which session, host and folder a command line means. */

const os = require('node:os');
const path = require('node:path');

const { Failure, usage } = require('../util/errors');
const { originText } = require('../host/find');
const { fanOut, hostFlag, hostOrder, pickHost, run } = require('../reach');
const { onlyReports } = require('../reach/report');

function fail(res, where) {
  return new Failure(where ? `${where}: ${res.error}` : res.error, res.code);
}

/** A session's short id, for messages. */
function sid(s) {
  return s.id || (s.sessionId || '').slice(0, 8);
}

const KEY = /^(.+)\/([A-Za-z0-9][\w-]*\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\+\w+)?)$/;

/** A session's key (docs/json.md, "A session") as its host and the rest; null for a name or id. */
function readKey(query, opts, deps) {
  const [, name, rest] = KEY.exec(query) || [];
  if (!name) return null;
  if (!hostOrder(deps).includes(name))
    throw new Failure(
      `no host ${name} here, which the key ${query} names; hosts are ${hostOrder(deps).join(', ')}`,
      'not-found',
    );
  const [account] = rest.split('/');
  const picked = pickHost(opts, deps);
  if ((picked && picked !== name) || (opts.account && opts.account !== account))
    throw usage(
      `the key names the ${account} account on ${name}; leave out --host and --account, or give the ones it names`,
    );
  return { host: name, query: rest };
}

/**
 * The host and session a key, name or id means. A key says which host. With a host given, only there. Otherwise an id
 * found here is taken at once; a name is looked for on every host at the same time, and the
 * best kind of match wins (an id over an exact name over part of a name). More than one is
 * refused with the matches, so the caller picks with --host, --account or the id.
 */
async function findTarget(query, opts, deps) {
  if (!query) throw usage('a session name or id is needed');
  const key = readKey(String(query), opts, deps);
  const req = { op: 'find', query: key ? key.query : query, account: opts.account };
  const chosen = key ? key.host : pickHost(opts, deps);
  let found;
  if (chosen) {
    found = [{ host: chosen, ...(await run(chosen, req, deps)) }];
  } else {
    const local = { host: deps.here, ...(await run(deps.here, req, deps)) };
    if (local.ok && local.result.by === 'id' && local.result.matches.length === 1) found = [local];
    else found = [local, ...(await fanOut(hostOrder(deps).slice(1), req, deps))];
  }
  const ranks = ['id', 'name', 'part'];
  const ok = found.filter((r) => r.ok && r.result.matches.length);
  const best = Math.min(...ok.map((r) => ranks.indexOf(r.result.by)));
  const hits = ok
    .filter((r) => ranks.indexOf(r.result.by) === best)
    .flatMap((r) =>
      r.result.matches.map((m) => ({ host: r.host, session: m.session, root: m.root, program: r.result.program })),
    );
  if (hits.length === 1 && hits[0].session.reported)
    throw new Failure(`refused: ${onlyReports(hits[0].host, hits[0].session)}`, 'refused');
  if (hits.length === 1) return hits[0];
  const down = found.filter((r) => !r.ok && r.code === 'unreachable').map((r) => r.host);
  const downNote = down.length ? ` (not reachable: ${down.join(', ')})` : '';
  if (hits.length > 1) {
    const lines = hits.map(
      (t) =>
        `  ${t.host}  ${t.root.account}  ${t.session.name || '(unnamed)'}  ${sid(t.session)}  ${originText(t.session)}${t.session.running ? '' : ', stopped'}`,
    );
    throw new Failure(
      `"${query}" matches ${hits.length} sessions; pick one with --host or --account, or give the id${downNote}:\n${lines.join('\n')}`,
      'ambiguous',
    );
  }
  const failed = found.find((r) => !r.ok && r.code !== 'unreachable');
  if (failed) throw fail(failed, failed.host === deps.here ? null : failed.host);
  if (chosen && down.length) throw fail(found[0], chosen);
  const looked = found.filter((r) => r.ok).map((r) => r.host);
  throw new Failure(
    `no session "${query}"${opts.account ? ` on the ${opts.account} account` : ''} on ${looked.join(', ') || 'any host'}${downNote}`,
    'not-found',
  );
}

/** Run an operation on the host a session is on, naming the session exactly; throws what it answers with when it fails. */
async function onTarget(t, req, deps) {
  const res = await run(
    t.host,
    { query: t.session.key || t.session.id || t.session.sessionId, account: t.root.account, ...req },
    deps,
  );
  if (!res.ok) throw fail(res, t.host === deps.here ? null : t.host);
  return { host: t.host, hostFlag: hostFlag(t.host, deps), ...res.result };
}

/** Where a new session or a trust question goes: the host, and the folder as that host should read it. */
function placeRequest(opts, deps) {
  if (opts.project !== undefined && opts.path !== undefined) throw usage('give --project or --path, not both');
  const target = pickHost(opts, deps) || deps.here;
  const req = { account: opts.account };
  if (opts.project !== undefined) req.project = String(opts.project);
  if (opts.path !== undefined) {
    req.path = String(opts.path);
    // The caller's shell turned ~ into this machine's home; on another host it means that host's.
    const home = (deps.hostDeps && deps.hostDeps.home) || os.homedir();
    if (target !== deps.here && (req.path === home || req.path.startsWith(`${home}${path.sep}`)))
      req.path = `~${req.path.slice(home.length).split(path.sep).join('/')}`;
  }
  if (target === deps.here) req.cwd = deps.cwd;
  return { target, req };
}

function wholeNumber(v, flag) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw usage(`${flag} takes a whole number`);
  return n;
}

module.exports = { fail, findTarget, onTarget, placeRequest, wholeNumber };
