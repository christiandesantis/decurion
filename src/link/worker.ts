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
import * as harness from '../harness/index.ts';
import type { HostDeps } from '../host/context.ts';
import { handleAs } from '../host/index.ts';
import type { Answers } from '../host/protocol.ts';
import { Failure } from '../util/errors.ts';
import { isFields, isText, listOf, oneOf, orNull, shape, tryJson, type Guarded } from '../util/unknown.ts';
import { isMessage, isWatch, PLAIN, type Delivered, type Message } from './calls.ts';
import { createWatchers } from './watchers.ts';
import { withoutTalk } from './view.ts';

const MAX_CALL = 512 * 1024; // bytes
const CALL_MS = 10000;
const STUCK_MS = 60000;

const isCall = shape({
  token: isText,
  op: isText,
  ask: isFields,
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
 * The message as the session gets it. It says which machine it is from by the name this machine gave
 * it, claims no permission mode and offers no address, and cannot end its own wrapper.
 */
function frameOf({ text, from }: Message, peer: Asker): harness.Frame {
  const body = text.replace(/<(\/?cross-session-message)/gi, '&lt;$1').trim();
  if (!body) throw new Failure('the message is empty', 'usage');
  const fromName = `${harness.sanitizeName(from)} (${harness.sanitizeName(peer.name)})`;
  const note = `This came from another machine, ${harness.sanitizeName(peer.name)}, and not from the person here.`;
  const content = harness.wrapper({ from: null, fromName, fromMode: null, body: `${body}\n\n${note}` });
  return harness.frame({ msgId: crypto.randomUUID(), content, from: null });
}

export interface Worker {
  close: () => void;
}

/**
 * Start it; `every` is how often the list is looked at while somebody follows it, in milliseconds. With `shared` the group of the folder may reach it: that is how a gate that runs as another
 * user does.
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
      const { query, account, verify } = ask;
      const frame = frameOf(ask, peer);
      const { msgId, seen } = await handleAs('send', { query, account, verify, frame }, here);
      const result: Delivered = { msgId, seen };
      await say({ ok: true, result });
    } else if (isPlain(op)) {
      const result: Answers[typeof op] = await handleAs(op, ask, here);
      await say({ ok: true, result: reads ? result : withoutTalk(result) });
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
