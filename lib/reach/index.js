'use strict';

/**
 * The hosts, and one request to one or all of them: this host in-process, another over ssh, and
 * one that only reports from its file.
 */

const os = require('node:os');

const { usage } = require('../util/errors');
const { handle } = require('../host');
const { bundle } = require('./bundle');
const { fromReport } = require('./report');
const { ssh, remoteCommand, sshAlias } = require('./ssh');

const LIST_TIMEOUT_MS = 25000;
// The operations that take longer than a list; a long transcript is a few hundred MB to scan.
const TIMEOUTS_MS = { summary: 60000, search: 60000, read: 60000, send: 60000, start: 120000, wake: 120000 };

/**
 * This host's name: AGENTS_HOST, else the configured host whose name or `hostnames` has this
 * machine's short hostname, else that hostname.
 * @param {object[]} hosts those of the config
 */
function thisHost(hosts, { env = process.env, hostname = os.hostname() } = {}) {
  if (env.AGENTS_HOST) return env.AGENTS_HOST;
  const short = hostname.split('.')[0].toLowerCase() || 'localhost';
  const hit = hosts.find((h) => h.name === short || h.hostnames.some((n) => n.toLowerCase() === short));
  return hit ? hit.name : short;
}

/** This host first, then the configured ones in order. */
function hostOrder({ hosts, here }) {
  return [here, ...hosts.map((h) => h.name).filter((n) => n !== here)];
}

/**
 * The host a command line picks: `--host` (a name, or a prefix of one from three letters) or a
 * host's one-letter flag; null when it picks none.
 * @param {Record<string, string|boolean>} opts
 * @param {{ hosts: object[], here: string }} fleet
 */
function pickHost(opts, fleet) {
  const picked = fleet.hosts.filter((h) => h.flag && opts[h.flag]);
  if (picked.length > 1) throw usage(`use ${picked.map((h) => `-${h.flag}`).join(' or ')}, not both`);
  if (opts.host !== undefined && picked.length) throw usage(`use --host or -${picked[0].flag}, not both`);
  if (picked.length) return picked[0].name;
  if (opts.host === undefined) return null;
  const names = hostOrder(fleet);
  const v = String(opts.host).toLowerCase();
  if (names.includes(v)) return v;
  const near = v.length >= 3 ? names.filter((n) => n.startsWith(v)) : [];
  if (near.length === 1) return near[0];
  throw usage(`unknown host "${opts.host}"; hosts are ${names.join(', ')}. Add one under "hosts" in the config file`);
}

/** How to name a host on the command line, for the hints the output gives; empty for this host. */
function hostFlag(name, { hosts, here }) {
  if (name === here) return '';
  const h = hosts.find((x) => x.name === name);
  return h && h.flag ? `-${h.flag}` : `--host ${name}`;
}

/**
 * Run one host operation on a host and return `{ ok, result }` or `{ ok: false, error, code }`;
 * `code: 'unreachable'` when ssh or node on that host did not answer. A host that reports is
 * never connected to: its report answers what can be looked at, and the rest is refused.
 * @param {string} name
 * @param {object} req
 * @param {{ hosts: object[], here: string, ssh?: Function, hostDeps?: object }} deps
 */
async function run(name, req, deps) {
  if (name === deps.here) {
    try {
      return { ok: true, result: await handle(req, deps.hostDeps) };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code || 'failed' };
    }
  }
  const known = deps.hosts.find((h) => h.name === name);
  if (known && known.reports) return fromReport(known, req);
  const b64 = Buffer.from(JSON.stringify(req)).toString('base64');
  const r = await (deps.ssh || ssh)(
    sshAlias(deps.hosts, name),
    remoteCommand(b64),
    bundle(),
    TIMEOUTS_MS[req.op] || LIST_TIMEOUT_MS,
  );
  try {
    const res = JSON.parse(r.stdout.trim().split('\n').pop());
    if (res && typeof res.ok === 'boolean') return res;
  } catch {}
  const why = r.stderr.trim().split('\n').filter(Boolean).pop() || `ssh exit ${r.code}`;
  return { ok: false, error: why, code: 'unreachable' };
}

/** Run the same request on several hosts at once; results in host order, each with whether that host is often away. */
async function fanOut(names, req, deps) {
  const results = await Promise.all(names.map((n) => run(n, req, deps)));
  const away = (n) => n !== deps.here && deps.hosts.some((h) => h.name === n && h.away);
  return names.map((n, i) => ({ host: n, away: away(n), ...results[i] }));
}

module.exports = { thisHost, hostOrder, pickHost, hostFlag, run, fanOut };
