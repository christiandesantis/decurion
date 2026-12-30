import test from 'node:test';
import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { context, snapshot } from './parts.ts';
import { machine } from './program.ts';
import { WINDOWS, tmpHome, dirs } from './helpers.ts';

test('the line open --print gives works in the shell a person pastes it into', async (t) => {
  const { home, env, run, json } = machine(t);
  json('new', '--name', 'here', 'go');
  const line = run(['open', 'here', '--print']).stdout.trim();
  const powershell = path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const [shell, ...flags] = WINDOWS ? [powershell, '-NoProfile', '-NonInteractive', '-Command'] : ['/bin/sh', '-c'];
  const r = cp.spawnSync(shell, [...flags, line], { encoding: 'utf8', cwd: home, env });
  assert.strictEqual(r.status, 0, `${line}\n${r.stdout}${r.stderr}`);
  assert.strictEqual(JSON.parse(r.stdout).attached, json('ls').sessions[0].id);
});

test('programs that save the same state at once all succeed, and leave one whole file', async (t) => {
  const home = tmpHome(t);
  dirs(home, ['.claude']);
  const script = `import * as host from ${JSON.stringify(import.meta.resolve('./parts.ts'))}; for (let n = 0; n < 40; n++) await host.snapshot(host.context({ home: ${JSON.stringify(home)}, env: {}, config: {} }));`;
  const codes = await Promise.all(
    [1, 2, 3, 4].map(
      () =>
        new Promise((r) => {
          cp.spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' }).on('exit', r);
        }),
    ),
  );
  assert.deepStrictEqual(codes, [0, 0, 0, 0]);
  const dir = path.dirname((await snapshot(context({ home, env: {}, config: {} }))).file);
  assert.deepStrictEqual(fs.readdirSync(dir), ['running.json']);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'running.json'), 'utf8')).savedAt);
});
