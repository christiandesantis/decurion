/**
 * One request to this host, answered. Here it is a function call; on another host the same files
 * arrive over ssh and `cli` answers (see src/reach/bundle.ts).
 */

import { Failure } from '../util/errors.ts';
import { fields, parseJson } from '../util/unknown.ts';
import { check } from './check.ts';
import { context, type Host, type HostDeps } from './context.ts';
import { find, resolve } from './find.ts';
import { trustPlan, viewPlan } from './folders.ts';
import { list } from './list.ts';
import { isAsked, type Answers, type Asked, type Op, type Request } from './protocol.ts';
import { peek, read, search, summary } from './read.ts';
import { boot, snapshotAll } from './reboot.ts';
import { start, take } from './start.ts';
import { markWoken } from './state.ts';
import { answer, interrupt, markAndStop, open, prompt, send, stop, stopWhenIdle, wake } from './steer.ts';

type Operations = { [O in Op]: (h: Host, req: Asked[O]) => Answers[O] | Promise<Answers[O]> };

const OPERATIONS: Operations = {
  check,
  list,
  start,
  find: (h, req) => find(h, req.query, req),
  resolve: (h, req) => resolve(h, req.query, req),
  stop,
  open,
  prompt,
  answer,
  interrupt,
  peek,
  viewPlan,
  trustPlan,
  summary,
  search,
  read,
  snapshot: snapshotAll,
  boot,
  mark: markAndStop,
  stopWhenIdle,
  wake,
  take,
  markWoken: (h, req) => ({ mark: markWoken(h, req.account, req.id) }),
  send,
};

/** Run one request on this host. */
export async function handle<O extends Op>(req: Request<O>, deps?: HostDeps): Promise<Answers[O]> {
  return OPERATIONS[req.op](context(deps), req);
}

function isOp(v: unknown): v is Op {
  return typeof v === 'string' && Object.hasOwn(isAsked, v);
}

/** Run a request that came from outside, once its form was looked at. */
export async function handleUnknown(req: unknown, deps?: HostDeps): Promise<unknown> {
  const { op } = fields(req);
  if (!isOp(op)) throw new Failure(`unknown operation ${String(op)}`, 'usage');
  return handleAs(op, req, deps);
}

/** Run an operation with what came from outside for it, once its form was looked at. */
export async function handleAs<O extends Op>(op: O, req: unknown, deps?: HostDeps): Promise<Answers[O]> {
  const isRequest = isAsked[op];
  if (!isRequest(req)) throw new Failure(`a request for ${op} that this version cannot read`, 'usage');
  return handle({ ...req, op }, deps);
}

/** `node - <base64 request>` on a remote host: prints one JSON line with the result or the error. */
export async function cli(argv: readonly string[]): Promise<void> {
  const print = (reply: unknown) => process.stdout.write(`\n${JSON.stringify(reply)}\n`);
  try {
    print({ ok: true, result: await handleUnknown(parseJson(Buffer.from(argv[0] ?? '', 'base64').toString('utf8'))) });
  } catch (e) {
    const { message, code } = Failure.from(e);
    print({ ok: false, error: message, code });
  }
}
