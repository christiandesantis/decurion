/**
 * One stream to another machine, from the side that asks. Every line is signed with the key of this machine,
 * and an answer counts only when that machine has signed it.
 */

import type { Duplex } from 'node:stream';

import { callBody } from '../gate/calls.ts';
import { openAnswer, signRequest } from '../gate/envelope.ts';
import type { OwnKey } from '../gate/keys.ts';
import { linesOf, MAX_REQUEST, writeLine } from '../gate/lines.ts';
import { createJoiner, MAX_PIECE_LINE } from '../gate/pieces.ts';
import { MAX_ANSWER } from '../gate/worker.ts';
import { Failure } from '../util/errors.ts';
import { errorCode, fields, isFields, isNumber, isText, tryJson, type Fields } from '../util/unknown.ts';

const WRITE_MS = 10000;

export const NO_ANSWER = 'it hung up without an answer. It may not know this machine, or not any more';

/** A machine that can be asked: its key, and a way to get a new road to it. */
export interface Machine {
  key: string;
  open: () => Promise<Duplex>;
}

/** What is known of the gates, by key: their run, and how far their clocks are ahead. */
export type Gates = Map<string, { epoch: string; ahead: number }>;

export interface Talking {
  own: OwnKey;
  gates: Gates;
  now: () => number;
  silent: number; // milliseconds without a sign of life, after which it is given up
}

/** What is asked for. A proof has to name the request it is for, so it is made from its number. */
export type Asking = object | ((nonce: string) => object);

export interface Talk {
  send: (op: string, ask: Asking) => Promise<void>;
  /** What the machine says next; null when it is done. @throws when it is lost or is not that machine */
  next: () => Promise<Fields | null>;
  /** What was asked for goes on for as long as both want, so the time for all of it counts no more. */
  goesOn: () => void;
  close: () => void;
}

const seconds = (ms: number) => `${Math.ceil(ms / 1000)} seconds`;

/** A road to a machine, unless it takes too long. One that comes later is ended. */
async function openWithin(machine: Machine, ms: number, late: () => Error): Promise<Duplex> {
  const opening = machine.open();
  let timer: NodeJS.Timeout | undefined;
  const isLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      opening.then(
        (road) => road.destroy(),
        () => {},
      );
      reject(late());
    }, ms);
  });
  try {
    return await Promise.race([opening, isLate]);
  } finally {
    clearTimeout(timer);
  }
}

/** Start to talk. It is over after `total` milliseconds, whatever signs of life there are. */
export async function openTalk(
  machine: Machine,
  { own, gates, now, silent: silentMs }: Talking,
  total: number,
): Promise<Talk> {
  const late = () => new Error(`it did not finish its answer within ${seconds(total)}`);
  const began = performance.now();
  const road = await openWithin(machine, total, late);
  road.on('error', () => {}); // reading it says so too
  const limit = setTimeout(() => road.destroy(late()), total - (performance.now() - began));
  const silent = setTimeout(() => road.destroy(new Error('it has gone silent')), silentMs);
  const lines = linesOf(road, MAX_PIECE_LINE);
  const join = createJoiner(MAX_ANSWER);
  let asked: { op: string; ask: Asking; nonce: string; n: number; again: boolean } | null = null;
  let heard = false;

  async function send(op: string, ask: Asking, again = false): Promise<void> {
    const gate = gates.get(machine.key) ?? { epoch: '', ahead: 0 };
    const request = signRequest(own, machine.key, gate.epoch, now() + gate.ahead, (nonce) =>
      callBody(op, typeof ask === 'function' ? fields(ask(nonce)) : ask),
    );
    // What is sent later on the same stream belongs to the same call, whose answers go on counting.
    if (!asked || again) asked = { op, ask, nonce: request.nonce, n: 0, again };
    silent.refresh();
    const line = JSON.stringify(request);
    if (Buffer.byteLength(line) > MAX_REQUEST) throw new Failure('that is too long to send over the link', 'usage');
    await writeLine(road, line, WRITE_MS);
  }

  async function next(): Promise<Fields | null> {
    for (;;) {
      const { value: line } = await lines.next().catch((e: unknown) => {
        if (errorCode(e) !== 'ERR_STREAM_PREMATURE_CLOSE') throw e;
        throw new Error(heard ? 'it hung up in the middle of its answer' : NO_ANSWER, { cause: e });
      });
      if (line === undefined || !asked) return null;
      const body = openAnswer(line, machine.key, asked.nonce, asked.n++);
      if (body === null) throw new Error('what answers there is not that machine');
      silent.refresh();
      heard = true;
      const said = fields(tryJson(body));
      if (said.alive === true) continue;
      if (isFields(said.again)) {
        // It was started again, or the clocks differ.
        const { epoch, now: there } = said.again;
        if (asked.again || !isText(epoch) || !isNumber(there))
          throw new Error('its gate does not take the time of this machine');
        gates.set(machine.key, { epoch, ahead: there - now() });
        await send(asked.op, asked.ask, true);
        continue;
      }
      const whole = join(said, body);
      if (whole !== null) return whole === body ? said : fields(tryJson(whole));
    }
  }

  return {
    send,
    next,
    goesOn: () => {
      clearTimeout(limit);
    },
    close: () => {
      clearTimeout(limit);
      clearTimeout(silent);
      road.destroy();
    },
  };
}
