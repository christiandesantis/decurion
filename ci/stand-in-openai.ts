/**
 * A stand-in for the OpenAI API, so that CI can run the real Codex with no account: every prompt gets the same
 * short answer, but for `DO <tool> <json>` on a line of its own, which gets that tool call, once. The form of
 * the events follows what Codex's own tests send it (codex-rs/core/tests/common/responses.rs, Apache 2.0).
 */

import http from 'node:http';

import { fields, items, parseJson, text, type Fields } from '../src/util/unknown.ts';

export const ANSWER = 'Hello from the stand-in.';

/** What was said to the model from outside: a person's message, or a message of another session. */
function saidIn(input: readonly Fields[]): string[] {
  return input.flatMap((item) => {
    if (item.type === 'message' && item.role === 'user')
      return items(item.content).map((c) => text(fields(c).text) ?? '');
    return item.type === 'function_call_output' && typeof item.output === 'string' ? [item.output] : [];
  });
}

export interface StandIn {
  port: number;
  keys: () => string[]; // what anybody has sent to be let in
  slow: (ms: number) => void; // how long it thinks from now on
}

/** Listen on a free port of this machine. */
export async function start(): Promise<StandIn> {
  const keys: string[] = [];
  const state = { ms: 0, count: 0 };
  const server = http.createServer((req, res) => {
    let sent = '';
    req.setEncoding('utf8').on('data', (d: string) => {
      sent += d;
    });
    req.on('end', () => {
      if (req.headers.authorization) keys.push(req.headers.authorization);
      if (!req.url?.endsWith('/responses')) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      const input = items(fields(parseJson(sent)).input).map(fields);
      const asked = saidIn(input).flatMap((words) => [...words.matchAll(/^DO (\w+) (\{.*\})\s*$/gm)]);
      const made = input.filter((item) => item.type === 'function_call').length;
      const [, name, args] = asked[made] ?? [];
      const id = `resp-${++state.count}`;
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const event = (type: string, data: object) =>
          res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        event('response.created', { response: { id } });
        const item = name
          ? { type: 'function_call', call_id: `call-${state.count}`, name, arguments: args }
          : { type: 'message', role: 'assistant', id: `msg-${id}`, content: [{ type: 'output_text', text: ANSWER }] };
        event('response.output_item.done', { item });
        const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
        event('response.completed', {
          response: { id, usage: { ...usage, input_tokens_details: null, output_tokens_details: null } },
        });
        res.end();
      }, state.ms);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    port: address !== null && typeof address === 'object' ? address.port : 0,
    keys: () => keys,
    slow: (ms) => {
      state.ms = ms;
    },
  };
}
