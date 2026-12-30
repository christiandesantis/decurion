import test from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import { NODE } from './helpers.ts';
import { AGENTS, machine } from './program.ts';

test('watch says what changes, and ends when its reader goes away', async (t) => {
  const { project, env, json } = machine(t);
  json('new', '--name', 'shop', 'go');
  const child = cp.spawn(NODE, [AGENTS, 'watch', '--interval', '1'], {
    cwd: project,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  const ended = new Promise((r) => {
    child.on('exit', r);
  });
  let text = '';
  child.stdout.on('data', (d: Buffer) => {
    text += d.toString();
  });
  const seen = async (event: string) => {
    for (let n = 0; n < 200 && !text.includes(`"event":"${event}"`); n++)
      await new Promise((r) => {
        setTimeout(r, 50);
      });
    return text
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .find((l) => l.event === event);
  };
  assert.strictEqual((await seen('added')).session.name, 'shop');
  assert.ok(await seen('ready'));
  json('stop', 'shop');
  assert.strictEqual((await seen('changed')).session.activity, 'asleep');
  child.stdout.destroy();
  json('wake', 'shop');
  assert.strictEqual(await ended, 0);
});
