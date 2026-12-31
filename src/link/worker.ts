/**
 * The worker: does what the gate lets through, as the user whose sessions these are. It takes a call
 * only with the token in its folder, and does only what is listed here, whatever the gate says: looking
 * at sessions, and a message to one. What it is told of the peer decides which accounts there are for
 * it, and whether it sees what was said.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Duplex } from 'node:stream';

import { listenOn } from '../gate/listen.ts';
import { firstLine, writeLine } from '../gate/lines.ts';
import { rightFor, RIGHTS } from '../gate/calls.ts';
import { MAX_ANSWER, tokenFile, workerSocket } from '../gate/worker.ts';
import type { HostDeps } from '../host/context.ts';
import { handleAs } from '../host/index.ts';
import type { Message } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { plainName } from '../util/text.ts';
import { isObject, isText, listOf, oneOf, orNull, shape, tryJson, type Guarded } from '../util/unknown.ts';
import { isMessage, isWatch, PLAIN, type Delivered, type Plain } from './calls.ts';
import { createWatchers } from './watchers.ts';
import { UNREAD } from './view.ts';

const MAX_CALL = 512 * 1024; // bytes
const CALL_MS = 10000;
const STUCK_MS = 60000;

const isCall = shape({
  token: isText,
  op: isText,
  ask: isObject,
  peer: shape({ name: isText, rights: listOf(oneOf(RIGHTS)), accounts: orNull(listOf(isText)) }),
});

type Call = Guarded<typeof isCall>;
export type Asker = Call['peer'];

const isPlain = oneOf(PLAIN);

/** Whether two tokens are the same, without telling by the time it takes how much of one was right. */
function sameToken(a: string, b: string): boolean {
  const [x, y] = [a, b].map((t) => crypto.createHash('sha256').update(t).digest());
  return x !== undefined && y !== undefined && crypto.timingSafeEqual(x, y);
}

/**
 * A message from another machine. It says which one by the name that this machine gave it, claims nothing of
 * how its sender works, and offers no address. That its words cannot pass for ours is up to the harness.
 */
function fromAfar(text: string, from: string, machine: string): Message {
  const where = plainName(machine);
  return {
    id: crypto.randomUUID(),
    text: text.trim(),
    note: `This came from another machine, ${where}, and not from the person here.`,
    from: { name: `${plainName(from)} (${where})`, address: null, mode: null },
  };
}

/** What somebody gets who may not read. An operation that has no form for that is refused, whatever its right says. */
async function unreadAnswer(op: Plain, ask: unknown, here: HostDeps): Promise<object> {
  switch (op) {
    case 'check':
      return UNREAD.check(await handleAs(op, ask, here));
    case 'list':
      return UNREAD.list(await handleAs(op, ask, here));
    case 'find':
      return UNREAD.find(await handleAs(op, ask, here));
    case 'resolve':
      return UNREAD.resolve(await handleAs(op, ask, here));
    case 'summary':
    case 'search':
    case 'read':
    case 'peek':
      throw new Failure(`this machine does not do ${op} for that one`, 'refused');
  }
}

export interface Worker {
  close: () => void;
}

/**
 * Start it. `every` is how often the list is looked at while somebody follows it, in milliseconds. With
 * `shared` the group of the folder may reach it: that is how a gate that runs as another user does.
 */
export async function startWorker(
  folder: string,
  { shared = false, deps = {}, every }: { shared?: boolean; deps?: HostDeps; every?: number } = {},
): Promise<Worker> {
  fs.mkdirSync(folder, { recursive: true, mode: shared ? 0o750 : 0o700 });
  const token = crypto.randomBytes(32).toString('base64url');
  const watchers = createWatchers(deps, every);

  async function answer({ op, ask, peer }: Call, say: (reply: object) => Promise<void>, stream: Duplex): Promise<void> {
    const here = { ...deps, only: peer.accounts };
    // The gate has looked at this too. The worker does not rely on it.
    const right = rightFor(op, ask);
    if (!right || !peer.rights.includes(right))
      throw new Failure(`this machine does not do ${op} for that one`, 'refused');
    const reads = peer.rights.includes('read');
    if (op === 'watch') {
      if (!isWatch(ask)) throw new Failure('a watch that this version cannot read', 'usage');
      const extra = reads ? ask : {};
      await watchers.follow(
        { accounts: peer.accounts, extra, reads },
        (update) => say({ ok: true, result: update }),
        stream,
      );
    } else if (op === 'message') {
      if (!isMessage(ask)) throw new Failure('a message that this version cannot read', 'usage');
      const { query, account, verify, text, from } = ask;
      if (!text.trim()) throw new Failure('the message is empty', 'usage');
      const message = fromAfar(text, from, peer.name);
      const { msgId, seen } = await handleAs('send', { query, account, verify, message }, here);
      const result: Delivered = { msgId, seen };
      await say({ ok: true, result });
    } else if (isPlain(op)) {
      await say({ ok: true, result: await (reads ? handleAs(op, ask, here) : unreadAnswer(op, ask, here)) });
    } else throw new Failure(`this machine cannot do ${op}`, 'refused');
  }

  async function serve(stream: Duplex): Promise<void> {
    stream.on('error', () => {});
    const line = await firstLine(stream, MAX_CALL, CALL_MS);
    const call = line === null ? null : tryJson(line);
    if (!isCall(call) || !sameToken(call.token, token)) {
      stream.destroy();
      return;
    }
    const say = async (reply: object) => {
      const text = JSON.stringify(reply);
      if (Buffer.byteLength(text) >= MAX_ANSWER)
        throw new Failure('the answer is too long to send; ask for less', 'usage');
      await writeLine(stream, text, STUCK_MS);
    };
    try {
      await answer(call, say, stream);
    } catch (e) {
      const { message: why, code } = Failure.from(e);
      // That refusal names the sessions which the words could mean.
      const blind = code === 'ambiguous' && !call.peer.rights.includes('list');
      const message = blind ? 'that means several sessions there; give the id of one' : why;
      if (!stream.destroyed) await say({ ok: false, error: message, code }).catch(() => {});
    }
    stream.end();
  }

  const socket = workerSocket(folder);
  const server = await listenOn(socket, shared, (stream) => void serve(stream));
  // Written last: whoever starts second must not take it from the one that runs.
  fs.rmSync(tokenFile(folder), { force: true });
  fs.writeFileSync(tokenFile(folder), `${token}\n`, { mode: shared ? 0o640 : 0o600 });
  return {
    close: () => {
      server.close();
      watchers.close();
      fs.rmSync(tokenFile(folder), { force: true });
    },
  };
}
