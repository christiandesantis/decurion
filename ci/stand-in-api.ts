/**
 * A stand-in for the Anthropic API, so that CI can run the real Claude Code with no account: every
 * message gets the same short answer, but for a prompt `DO <tool> <json>`, which gets that tool
 * call. The JSON has to be as JSON.stringify writes it.
 */

import http from 'node:http';

import { fields, items, parseJson, text } from '../src/util/unknown.ts';

export const ANSWER = 'Hello from the stand-in.';

type Block = { type: 'tool_use'; id: string; name: string; input: string } | { type: 'text'; text: string };

function answerTo(messages: unknown): Block {
  const parts = items(messages)
    .map((m) => fields(m).content)
    .flatMap((content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : items(content)))
    .map(fields);
  const asked = parts
    .filter((p) => p.type === 'text')
    .flatMap((p) => [...(text(p.text) ?? '').matchAll(/^DO (\w+) (\{.*\})\s*$/gm)])
    .map(([, name = '', input = '']) => ({ name, input }));
  // Each call is made once, however often the prompt for it comes by.
  const made = new Set(
    parts.filter((p) => p.type === 'tool_use').map((p) => `${text(p.name)} ${JSON.stringify(p.input)}`),
  );
  const call = asked.find(({ name, input }) => !made.has(`${name} ${input}`));
  return call ? { type: 'tool_use', id: `toolu_${Date.now()}`, ...call } : { type: 'text', text: ANSWER };
}

/** Listen on a free port of this machine; resolves with the server. */
export function start(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    let sent = '';
    req.setEncoding('utf8').on('data', (d: string) => {
      sent += d;
    });
    req.on('end', () => {
      if (!/\/v1\/messages(\?|$)/.test(req.url ?? '')) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      const body = fields(parseJson(sent));
      const block: Block = items(body.tools).length ? answerTo(body.messages) : { type: 'text', text: ANSWER };
      const stop = block.type === 'text' ? 'end_turn' : 'tool_use';
      const message = {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      };
      if (!body.stream) {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const event = (type: string, data: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event('message_start', { message });
      event('content_block_start', {
        index: 0,
        content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} },
      });
      event('content_block_delta', {
        index: 0,
        delta:
          block.type === 'text'
            ? { type: 'text_delta', text: block.text }
            : { type: 'input_json_delta', partial_json: block.input },
      });
      event('content_block_stop', { index: 0 });
      event('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
      event('message_stop', {});
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
