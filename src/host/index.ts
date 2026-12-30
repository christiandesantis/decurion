'use strict';

/**
 * One request to this host, answered. Here it is a function call; on another host the same files
 * arrive over ssh and `cli` answers (see lib/reach/bundle.js).
 */

const { Failure } = require('../util/errors');
const { check } = require('./check');
const { context } = require('./context');
const { find, resolve } = require('./find');
const { trustPlan, viewPlan } = require('./folders');
const { list } = require('./list');
const { peek, read, search, summary } = require('./read');
const { boot, snapshotAll } = require('./reboot');
const { start } = require('./start');
const { markWoken } = require('./state');
const { markAndStop, send, stop, stopWhenIdle, wake } = require('./steer');

/**
 * Run one request on this host.
 * @param {{ op: string } & object} req
 * @param {Parameters<typeof context>[0]} [deps]
 */
function handle(req, deps) {
  const h = context(deps);
  switch (req.op) {
    case 'check':
      return check(h);
    case 'list':
      return list(h, req);
    case 'start':
      return start(h, req);
    case 'find':
      return find(h, req.query, req);
    case 'resolve':
      return resolve(h, req.query, req);
    case 'stop':
      return stop(h, req.query, req);
    case 'peek':
      return peek(h, req.query, req);
    case 'viewPlan':
      return viewPlan(h, req);
    case 'trustPlan':
      return trustPlan(h, req);
    case 'summary':
      return summary(h, req);
    case 'search':
      return search(h, req);
    case 'read':
      return read(h, req);
    case 'snapshot':
      return snapshotAll(h);
    case 'boot':
      return boot(h, req);
    case 'mark':
      return markAndStop(h, req);
    case 'stopWhenIdle':
      return stopWhenIdle(h, req);
    case 'wake':
      return wake(h, req);
    case 'markWoken':
      return { mark: markWoken(h, req.account, req.id) };
    case 'send':
      return send(h, req);
    default:
      throw new Failure(`unknown operation ${req.op}`, 'usage');
  }
}

/**
 * `node - <base64 request>` on a remote host: prints one JSON line with the result or the error.
 * An operation that waits on a socket (send) answers with a promise, which is awaited.
 */
function cli(argv) {
  const print = (res) => process.stdout.write(`\n${JSON.stringify(res)}\n`);
  const failed = (e) => print({ ok: false, error: e.message, code: e.code || 'failed' });
  let result;
  try {
    const req = JSON.parse(Buffer.from(argv[0] || '', 'base64').toString('utf8'));
    result = handle(req);
  } catch (e) {
    return failed(e);
  }
  return Promise.resolve(result).then((r) => print({ ok: true, result: r }), failed);
}

module.exports = { handle, cli };
