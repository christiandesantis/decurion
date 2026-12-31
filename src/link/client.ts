/**
 * Asking another machine. This side signs every call with its own key and believes an answer only when
 * that machine has signed it. It does not know the road: it gets one, writes a line and reads lines.
 */

import type { Duplex } from 'node:stream';

import { callBody } from '../gate/calls.ts';
import { openAnswer, signRequest } from '../gate/envelope.ts';
import type { OwnKey } from '../gate/keys.ts';
import { linesOf, writeLine } from '../gate/lines.ts';
import { createJoiner, MAX_PIECE_LINE } from '../gate/pieces.ts';
import { MAX_ANSWER } from '../gate/worker.ts';
import { answers, type Answers, type Asked, type Refused, type Reply } from '../host/protocol.ts';
import {
  errorCode,
  errorText,
  fields,
  isFields,
  isNumber,
  isText,
  text,
  tryJson,
  type Fields,
  type Form,
} from '../util/unknown.ts';
import { isCode } from '../util/errors.ts';
import { isDelivered, isUpdate, updated, type Delivered, type Message, type Plain, type Watch } from './calls.ts';

const SILENT_MS = 15000; // the gate gives a sign of life every five seconds
const WRITE_MS = 10000;

/** A machine that can be asked: its key, and a way to get a new road to it. */
export interface Machine {
  key: string;
  open: () => Promise<Duplex>;
}

export interface Client {
  call: <O extends Plain>(machine: Machine, op: O, ask: Asked[O]) => Promise<Reply<Answers[O]>>;
  message: (machine: Machine, message: Message) => Promise<Reply<Delivered>>;
  /** The list of a machine, again each time that it changes. It ends with why it is over, and starts whole when asked again. */
  watch: (machine: Machine, ask: Watch) => AsyncGenerator<Reply<Answers['list']>, void>;
}

const NO_ANSWER = 'it hung up without an answer. It may not know this machine, or not any more';

const lost = (error: string): Refused => ({ ok: false, error, code: 'unreachable' });

function refusedIn({ error, code }: Fields): Refused {
  return { ok: false, error: text(error) ?? 'it did not say why', code: isCode(code) ? code : 'failed' };
}

export function createClient(
  own: OwnKey,
  { now = Date.now, silent: silentMs = SILENT_MS }: { now?: () => number; silent?: number } = {},
): Client {
  const gates = new Map<string, { epoch: string; ahead: number }>(); // by key: the run of that gate, and how far its clock is ahead

  /** One call on one road: what the machine says, line by line, each with its signature checked. */
  async function* exchange(machine: Machine, op: string, ask: object): AsyncGenerator<Fields, void> {
    const gate = gates.get(machine.key) ?? { epoch: '', ahead: 0 };
    const request = signRequest(own, machine.key, gate.epoch, now() + gate.ahead, callBody(op, ask));
    const road = await machine.open();
    let n = 0;
    road.on('error', () => {}); // reading it says so too
    const silent = setTimeout(() => road.destroy(new Error('it has gone silent')), silentMs);
    try {
      await writeLine(road, JSON.stringify(request), WRITE_MS);
      const join = createJoiner(MAX_ANSWER);
      for await (const line of linesOf(road, MAX_PIECE_LINE)) {
        const body = openAnswer(line, machine.key, request.nonce, n++);
        if (body === null) throw new Error('what answers there is not that machine');
        silent.refresh();
        const said = fields(tryJson(body));
        if (said.alive === true) continue;
        const whole = join(said, body);
        if (whole !== null) yield whole === body ? said : fields(tryJson(whole));
      }
    } catch (e) {
      if (errorCode(e) !== 'ERR_STREAM_PREMATURE_CLOSE') throw e;
      throw new Error(n ? 'it hung up in the middle of its answer' : NO_ANSWER, { cause: e });
    } finally {
      clearTimeout(silent);
      road.destroy();
    }
  }

  /** The same, once more when the gate says that it was started again or that the clocks differ. */
  async function* ask(machine: Machine, op: string, what: object): AsyncGenerator<Fields, void> {
    for (let tries = 0; ; tries++) {
      let again: Fields | null = null;
      for await (const said of exchange(machine, op, what)) {
        if (isFields(said.again)) again = said.again;
        else yield said;
      }
      if (!again) return;
      const { epoch, now: there } = again;
      if (tries > 0 || !isText(epoch) || !isNumber(there))
        throw new Error('its gate does not take the time of this machine');
      gates.set(machine.key, { epoch, ahead: there - now() });
    }
  }

  async function one<T>(machine: Machine, op: string, what: object, form: Form<T>): Promise<Reply<T>> {
    try {
      for await (const said of ask(machine, op, what)) {
        if (said.ok !== true) return refusedIn(said);
        const result = form.read(said.result);
        if (result !== undefined) return { ok: true, result };
        return { ok: false, error: `it answered ${op} with something that this version cannot read`, code: 'failed' };
      }
      return lost(NO_ANSWER);
    } catch (e) {
      return lost(errorText(e));
    }
  }

  async function* watch(machine: Machine, what: Watch): AsyncGenerator<Reply<Answers['list']>, void> {
    let list: Answers['list'] | null = null;
    try {
      for await (const said of ask(machine, 'watch', what)) {
        if (said.ok !== true) {
          yield refusedIn(said);
          return;
        }
        const update = isUpdate.read(said.result);
        list = update ? updated(list, update) : null;
        if (!list) {
          yield { ok: false, error: 'it sent a list that this version cannot read', code: 'failed' };
          return;
        }
        yield { ok: true, result: list };
      }
      yield lost('it hung up');
    } catch (e) {
      yield lost(errorText(e));
    }
  }

  return {
    call: (machine, op, what) => one(machine, op, what, answers[op]),
    message: (machine, message) => one(machine, 'message', message, isDelivered),
    watch,
  };
}
