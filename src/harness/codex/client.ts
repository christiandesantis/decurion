/** Asking a Codex server: its requests and answers, and what it asks of whoever is connected. */

import { Failure } from '../../util/errors.ts';
import { fields, isFields, text, tryJson, type Fields } from '../../util/unknown.ts';
import type { Ear, Wire } from './wire.ts';

const ANSWER_MS = 30000;

/** Something that a session asks of a person, and that waits for an answer. */
export interface Pending {
  request: unknown; // names it on this connection
  method: string;
  params: Fields;
}

export interface Client {
  ask: (method: string, params?: object) => Promise<Fields>;
  answer: (pending: Pending, result: object) => void;
  pending: (conversation: string) => Pending[];
  close: () => void;
}

/** Introduce ourselves to a server and give what can be asked of it. */
export async function connect(open: (ear: Ear) => Wire | Promise<Wire>): Promise<Client> {
  const waiting = new Map<number, { resolve: (r: Fields) => void; reject: (e: Error) => void }>();
  const asked = new Map<string, Pending>();
  const over: { why: string | null } = { why: null };
  let last = 0;

  const lost = (why: string) => {
    over.why ??= why;
    for (const { reject } of waiting.values()) reject(new Failure(why));
    waiting.clear();
  };
  const heard = (line: string) => {
    const said = fields(tryJson(line));
    const { id, method } = said;
    if (typeof method === 'string') {
      const params = fields(said.params);
      if (id !== undefined) asked.set(JSON.stringify(id), { request: id, method, params });
      else if (method === 'serverRequest/resolved') asked.delete(JSON.stringify(params.requestId));
      return;
    }
    const call = typeof id === 'number' ? waiting.get(id) : undefined;
    if (!call || typeof id !== 'number') return;
    waiting.delete(id);
    if (isFields(said.error)) call.reject(new Failure(`Codex: ${text(said.error.message) ?? 'it did not say why'}`));
    else call.resolve(fields(said.result));
  };

  const wire = await open({ heard, lost });
  const ask = (method: string, params: object = {}) =>
    new Promise<Fields>((resolve, reject) => {
      if (over.why !== null) {
        reject(new Failure(over.why));
        return;
      }
      const id = ++last;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Failure(`Codex did not answer ${method} within ${ANSWER_MS / 1000} seconds`));
      }, ANSWER_MS);
      waiting.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      wire.send(JSON.stringify({ id, method, params }));
    });
  try {
    await ask('initialize', {
      clientInfo: { name: 'decurion', title: 'Decurion', version: '0' },
    });
  } catch (e) {
    wire.close();
    throw e;
  }
  wire.send(JSON.stringify({ method: 'initialized' }));
  return {
    ask,
    answer: ({ request }, result) => {
      wire.send(JSON.stringify({ id: request, result }));
      asked.delete(JSON.stringify(request));
    },
    pending: (conversation) => [...asked.values()].filter((p) => p.params.threadId === conversation),
    close: () => {
      wire.close();
      lost('the connection is closed');
    },
  };
}
