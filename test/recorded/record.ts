/**
 * What this version answers to another machine, over the same few made-up sessions each time. Before a
 * release, `node test/recorded/record.ts > test/recorded/<version>.json` keeps it for the versions to come,
 * and test/versions.test.ts holds them against it.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { handle } from '../../src/host/index.ts';
import { fakeExec, hostDeps, socketPath, WORK, write, writeKey } from '../helpers.ts';

const NOW = Date.parse('2026-11-30T20:00:00.000Z');
const at = (hour: number) => `2026-11-30T${String(hour).padStart(2, '0')}:00:00.000Z`;
export const uuid = (n: number) => `0000000${n}-1111-4222-8333-444444444444`;

const line = (type: 'user' | 'assistant', hour: number, content: unknown, more = {}) =>
  `${JSON.stringify({ type, cwd: '/code/shop', entrypoint: 'cli', timestamp: at(hour), message: { role: type, content }, ...more })}\n`;

function conversation(n: number, more = {}): string {
  return [
    line('user', 9, 'find the flaky test', { sessionId: uuid(n), ...more }),
    line('assistant', 9, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }], more),
    line('user', 9, [{ type: 'tool_result', tool_use_id: 't1', content: '1 failed' }], more),
    line('assistant', 10, [{ type: 'text', text: 'It is the clock.' }], more),
  ].join('');
}

/** The answers, by operation. `home` is a folder that is thrown away. */
export async function answersOf(home: string) {
  const base = path.join(home, '.claude');
  const slug = path.join(base, 'projects/-code-shop');
  const session = (n: number, name: string, over: object) => ({
    id: `aaaa000${n}`,
    kind: 'background',
    cwd: '/code/shop',
    sessionId: uuid(n),
    name,
    startedAt: Date.parse(at(8)),
    ...over,
  });
  const inbox = socketPath(home);
  const agents = {
    [base]: [
      session(1, 'flaky', { pid: 21, status: 'waiting', state: 'blocked', waitingFor: 'permission prompt' }),
      session(2, 'invoices', { state: 'done' }),
      session(3, 'imports', { state: 'blocked' }),
      { ...session(4, 'docs', { pid: 24, status: 'busy' }), id: undefined, kind: 'interactive' },
    ],
  };
  for (const [pid, n] of [
    [21, 1],
    [24, 4],
  ] as const) {
    writeKey(base, pid, inbox, 'key');
    write(path.join(base, `sessions/${pid}.json`), {
      pid,
      sessionId: uuid(n),
      kind: n === 1 ? 'bg' : 'interactive',
      ...(n === 1 ? { jobId: 'aaaa0001' } : {}),
      entrypoint: 'cli',
      messagingSocketPath: inbox,
      peerProtocol: 1,
      bridgeSessionId: `session_0${n}`,
    });
  }
  for (const n of [1, 2, 3])
    write(path.join(base, `jobs/aaaa000${n}/state.json`), {
      state: n === 2 ? 'done' : 'blocked',
      tempo: 'idle',
      detail: 'looks at the clock',
      needs: 'which time zone?',
      suggestedReply: 'UTC',
      intent: 'find the flaky test',
      output: { result: 'found it' },
      updatedAt: at(11),
      sessionId: uuid(n),
    });
  for (const n of [1, 2, 3, 4]) write(path.join(slug, `${uuid(n)}.jsonl`), conversation(n));
  write(path.join(slug, `${uuid(5)}.jsonl`), conversation(5, { entrypoint: 'claude-vscode' }));
  write(path.join(slug, uuid(1), 'subagents/agent-a1.meta.json'), {
    agentType: 'Explore',
    description: 'look around',
    toolUseId: 't0',
  });
  write(path.join(slug, uuid(1), 'subagents/agent-a1.jsonl'), line('assistant', 10, [{ type: 'text', text: 'done' }]));

  const { exec } = fakeExec({ home, agents, logs: 'the screen' });
  const deps = hostDeps(home, { exec, live: [21, 24], now: () => NOW, config: { accounts: [WORK] } });
  const handoff = path.join(home, 'notes.md');
  write(handoff, 'the March invoices are left');
  await handle({ op: 'mark', query: 'aaaa0002', mark: 'parked', note: 'later', handoff }, deps);
  const query = 'aaaa0001';
  return {
    check: await handle({ op: 'check' }, deps),
    list: await handle({ op: 'list', lastMessage: true, subagents: true, ended: true }, deps),
    find: await handle({ op: 'find', query }, deps),
    resolve: await handle({ op: 'resolve', query }, deps),
    summary: await handle({ op: 'summary', query }, deps),
    search: await handle({ op: 'search', query, words: ['clock'] }, deps),
    read: await handle({ op: 'read', query, turns: '1-', tools: true }, deps),
    peek: await handle({ op: 'peek', query }, deps),
  };
}

if (process.argv[1] === import.meta.filename) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'record-')));
  const answers = await answersOf(home);
  fs.rmSync(home, { recursive: true });
  process.stdout.write(`${JSON.stringify(answers, null, 1).replaceAll(home, '/home/sam')}\n`);
}
