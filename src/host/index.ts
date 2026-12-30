/**
 * One request to this host, answered. Here it is a function call; on another host the same files
 * arrive over ssh and `cli` answers (see lib/reach/bundle.js).
 */

import { Failure } from '../util/errors.ts';
import { check } from './check.ts';
import { context } from './context.ts';
import { find, resolve } from './find.ts';
import { trustPlan, viewPlan } from './folders.ts';
import { list } from './list.ts';
import { peek, read, search, summary } from './read.ts';
import { boot, snapshotAll } from './reboot.ts';
import { start } from './start.ts';
import { markWoken } from './state.ts';
import { markAndStop, send, stop, stopWhenIdle, wake } from './steer.ts';

/**
 * Run one request on this host.
 * @param {{ op: string } & object} req
 * @param {Parameters<typeof context>[0]} [deps]
 */
export function handle(req, deps) {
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
export function cli(argv) {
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
