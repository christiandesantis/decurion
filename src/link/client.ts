/** Asking another machine over the link. It does not know the road: it gets one, writes a line and reads lines. */

import type { OwnKey } from '../gate/keys.ts';
import { LEAVE, MAY, RIGHTS, timeFor, type Right } from '../gate/calls.ts';
import { answers, type Answers, type Asked, type Refused, type Reply } from '../host/protocol.ts';
import { MAX_ANSWER } from '../gate/worker.ts';
import { Failure, isCode } from '../util/errors.ts';
import { errorText, listOf, needed, oneOf, shape, text, type Fields, type Form } from '../util/unknown.ts';
import {
  createFollowed,
  isDelivered,
  isUpdate,
  type Delivered,
  type Message,
  type Plain,
  type Watch,
} from './calls.ts';
import { NO_ANSWER, openTalk, type Machine, type Talking } from './talk.ts';

const SILENT_MS = 15000; // the gate gives a sign of life every five seconds

export interface Client {
  call: <O extends Plain>(machine: Machine, op: O, ask: Asked[O]) => Promise<Reply<Answers[O]>>;
  message: (machine: Machine, message: Message) => Promise<Reply<Delivered>>;
  /** Have a machine take this one off its list. */
  leave: (machine: Machine) => Promise<Reply<{ rights: Right[] }>>;
  /** What a machine allows this one. */
  may: (machine: Machine) => Promise<Reply<{ rights: Right[] }>>;
  /** The list of a machine, again each time that it changes. It ends with why it is over, and starts whole when asked again. */
  watch: (machine: Machine, ask: Watch) => AsyncGenerator<Reply<Answers['list']>, void>;
}

const isAllowed = shape({ rights: needed(listOf(oneOf(RIGHTS))) });

export const lost = (error: string): Refused => ({ ok: false, error, code: 'unreachable' });

export function refusedIn({ error, code }: Fields): Refused {
  return { ok: false, error: text(error) ?? 'it did not say why', code: isCode(code) ? code : 'failed' };
}

/** How this machine talks to others: with its key, and what it learns of their gates on the way. */
export function talking(
  own: OwnKey,
  { now = Date.now, silent = SILENT_MS }: Partial<Pick<Talking, 'now' | 'silent'>> = {},
): Talking {
  return { own, gates: new Map(), now, silent };
}

export function createClient(
  own: OwnKey,
  { time = timeFor, ...options }: Parameters<typeof talking>[1] & { time?: (op: string) => number } = {},
): Client {
  const how = talking(own, options);

  /** One call: what the machine says to it, until it is done. */
  async function* ask(machine: Machine, op: string, what: object): AsyncGenerator<Fields, void> {
    const talk = await openTalk(machine, how, time(op));
    try {
      await talk.send(op, what);
      for (let said = await talk.next(); said; said = await talk.next()) {
        if (op === 'watch') talk.goesOn();
        yield said;
      }
    } finally {
      talk.close();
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
      return e instanceof Failure ? { ok: false, error: e.message, code: e.code } : lost(errorText(e));
    }
  }

  async function* watch(machine: Machine, what: Watch): AsyncGenerator<Reply<Answers['list']>, void> {
    const followed = createFollowed(MAX_ANSWER);
    try {
      for await (const said of ask(machine, 'watch', what)) {
        if (said.ok !== true) {
          yield refusedIn(said);
          return;
        }
        const update = isUpdate.read(said.result);
        const list = update ? followed(update) : null;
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
    leave: (machine) => one(machine, LEAVE, {}, isAllowed),
    may: (machine) => one(machine, MAY, {}, isAllowed),
    watch,
  };
}
