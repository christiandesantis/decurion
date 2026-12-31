import test from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import { NODE } from './helpers.ts';
import { AGENTS, machine } from './program.ts';

test('a command that has its answer ends, also while the program that gave it holds the pipe open', async (t) => {
  const { project, env } = machine(t);
  const child = cp.spawn(NODE, [AGENTS, 'pair', '-'], { cwd: project, env, stdio: ['pipe', 'ignore', 'pipe'] });
  let said = '';
  child.stderr.on('data', (d: Buffer) => (said += d.toString()));
  const ended = new Promise((resolve) => child.once('close', resolve));
  child.stdin.write('no such text\n');
  assert.strictEqual(await ended, 2);
  assert.match(said, /that is no text of agents pair/);
});
