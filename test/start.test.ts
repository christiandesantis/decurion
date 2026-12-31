import test, { type TestContext } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import * as host from './parts.ts';
import type { Answers, Asked } from '../src/host/protocol.ts';
import type { Failure } from '../src/util/errors.ts';
import { WINDOWS, WORK, tmpHome, write, dirs, trust, fakeExec, hostDeps, type Call, type Fake } from './helpers.ts';

function setup(t: TestContext, { bg, config, ...fake }: Omit<Fake, 'home'> & { config?: object } = {}) {
  const home = tmpHome(t);
  dirs(home, ['.claude', '.claude-work', 'code/webapp*', 'client/portal*']);
  trust(path.join(home, '.claude.json'), [path.join(home, 'code')]);
  trust(path.join(home, '.claude-work/.claude.json'), [path.join(home, 'client')]);
  const fx = fakeExec({
    home,
    ...fake,
    bg:
      bg ??
      ((_args, _opts, root) => {
        write(path.join(root, 'jobs/abcd1234/state.json'), { sessionId: 'abcd1234-full' });
        write(path.join(root, 'sessions/999.json'), {
          pid: 999,
          kind: 'bg',
          jobId: 'abcd1234',
          sessionId: 'abcd1234-full',
          bridgeSessionId: 'session_01new',
        });
        return {
          code: 0,
          stdout: 'Starting background service…\nbackgrounded · abcd1234 · fix-it\n  claude agents  list sessions\n',
          stderr: '',
        };
      }),
  });
  return {
    home,
    h: host.context(hostDeps(home, { exec: fx.exec, config: { accounts: [WORK], ...config } })),
    calls: fx.calls,
    checks: fx.checks,
  };
}

/** The call that started a session, which has to have been made. */
function started(calls: readonly Call[]): Call {
  const bg = calls.find((c) => c.args[0] === '--bg');
  assert.ok(bg, 'claude --bg was run');
  return bg;
}

test('start: Remote Control when asked for, before the name; the prompt after --, in the project folder', async (t) => {
  const { home, h, calls } = setup(t);
  const r = await host.start(h, {
    project: 'webapp',
    name: 'fix-it',
    prompt: '-starts with a dash',
    remoteControl: true,
    waitMs: 0,
  });
  const bg = started(calls);
  assert.deepStrictEqual(bg.args, ['--bg', '--remote-control', '--name', 'fix-it', '--', '-starts with a dash']);
  assert.strictEqual(bg.cwd, path.join(home, 'code/webapp'));
  assert.strictEqual(bg.configDirSet, false);
  assert.deepStrictEqual(
    { id: r.id, name: r.name, sessionId: r.sessionId, account: r.account, link: r.link },
    {
      id: 'abcd1234',
      name: 'fix-it',
      sessionId: 'abcd1234-full',
      account: 'default',
      link: 'https://claude.ai/code/session_01new',
    },
  );
});

test('start: a folder, a worktree is passed on', async (t) => {
  const { home, h, calls } = setup(t);
  const r = await host.start(h, { project: 'portal', worktree: 'ticket-9', waitMs: 0 });
  const bg = started(calls);
  assert.deepStrictEqual(bg.args, ['--bg', '--worktree', 'ticket-9']);
  assert.strictEqual(bg.root, path.join(home, '.claude-work'));
  assert.strictEqual(r.account, 'work');
});

test("start: no project or path means the caller's folder, and there is none on another host", async (t) => {
  const { home, h, calls } = setup(t);
  await host.start(h, { cwd: path.join(home, 'code/webapp'), prompt: 'hello', waitMs: 0 });
  assert.strictEqual(started(calls).cwd, path.join(home, 'code/webapp'));
  await assert.rejects(
    async () => host.start(h, { prompt: 'hello' }),
    (e: Failure) => e.code === 'usage' && e.message.includes('give --project or --path'),
  );
});

test('start: the default folder is for a new session with no folder of its own: from the home folder, or on another host', async (t) => {
  const { home, h, calls } = setup(t, { config: { defaultFolder: '~/code' } });
  const where = async (req: Asked['start']): Promise<[Answers['start'], string | undefined]> => {
    calls.length = 0;
    return [await host.start(h, { waitMs: 0, ...req }), started(calls).cwd];
  };
  let [r, cwd] = await where({});
  assert.deepStrictEqual([r.dir, cwd], [path.join(home, 'code'), path.join(home, 'code')]);
  assert.match(r.notes.join('\n'), /no folder was given, so it started in the default one/);
  [, cwd] = await where({ cwd: home });
  assert.strictEqual(cwd, path.join(home, 'code'));
  [r, cwd] = await where({ cwd: path.join(home, 'code/webapp') });
  assert.strictEqual(cwd, path.join(home, 'code/webapp'), 'the folder you are in comes first');
  assert.doesNotMatch(r.notes.join('\n'), /default/);
  await assert.rejects(
    async () => host.start(h, { cwd: path.dirname(home) }),
    (e: Failure) => e.code === 'untrusted',
    'and is never exchanged for another because of its trust',
  );
  await assert.rejects(
    async () => host.start(h, { path: home }),
    (e: Failure) => e.code === 'refused',
    'nor is one that was asked for',
  );
  const gone = setup(t, { config: { defaultFolder: '~/none' } });
  await assert.rejects(
    async () => host.start(gone.h, {}),
    (e: Failure) => e.code === 'not-found' && e.message.includes('"defaultFolder"'),
  );
});

test('start: Remote Control follows the config unless the command says otherwise', async (t) => {
  const { h, calls } = setup(t, { config: { remoteControl: true } });
  const args = () => calls.filter((c) => c.args[0] === '--bg').pop()?.args;
  await host.start(h, { project: 'webapp', waitMs: 0 });
  assert.deepStrictEqual(args(), ['--bg', '--remote-control']);
  await host.start(h, { project: 'webapp', remoteControl: false, waitMs: 0 });
  assert.deepStrictEqual(args(), ['--bg']);
});

test('start: an untrusted folder is refused with the command that asks, before claude starts', async (t) => {
  const { home, h, calls } = setup(t);
  dirs(home, ['side/library*']);
  await assert.rejects(
    async () => host.start(h, { project: 'library' }),
    (e: Failure) =>
      e.code === 'untrusted' &&
      e.message.includes(`run agents trust --path ${path.join(home, 'side/library')} in a terminal`),
  );
  assert.ok(!calls.some((c) => c.args[0] === '--bg'));
});

test("start: Claude Code's own trust refusal is reported the same way", async (t) => {
  const { home, h } = setup(t, {
    bg: () => ({
      code: 1,
      stdout: '',
      stderr: 'Workspace not trusted. Run `claude` in /x once and accept the trust prompt, then retry.\n',
    }),
  });
  write(path.join(home, '.claude.json'), 'not json');
  await assert.rejects(
    async () => host.start(h, { project: 'webapp' }),
    (e: Failure) => e.code === 'untrusted',
  );
});

test('start: the home folder is refused as a --path, and --project takes no path', async (t) => {
  const { home, h } = setup(t);
  await assert.rejects(
    async () => host.start(h, { path: home }),
    (e: Failure) => e.code === 'refused',
  );
  await assert.rejects(
    async () => host.start(h, { project: home }),
    (e: Failure) => e.code === 'usage' && e.message.includes('--path'),
  );
  await assert.rejects(
    async () => host.start(h, { project: 'webapp', path: home }),
    (e: Failure) => e.code === 'usage',
  );
});

test('start: --path takes any folder, relative to the caller', async (t) => {
  const { home, h, calls } = setup(t);
  dirs(home, ['code/scratch']);
  await host.start(h, { path: 'scratch', cwd: path.join(home, 'code'), waitMs: 0 });
  assert.strictEqual(started(calls).cwd, path.join(home, 'code/scratch'));
});

test('start: a session with no prompt is reported as waiting idle, and a missing link is noted', async (t) => {
  const { h } = setup(t, {
    bg: () => ({
      code: 0,
      stdout: 'backgrounded · 1234abcd · idle-one (idle \u2014 send a prompt to start)\n',
      stderr: '',
    }),
  });
  const r = await host.start(h, { project: 'webapp', name: 'idle-one', remoteControl: true, waitMs: 0 });
  assert.strictEqual(r.name, 'idle-one');
  assert.strictEqual(r.link, null);
  assert.ok(r.notes.some((n) => n.includes('waits idle')));
  assert.ok(r.notes.some((n) => n.includes('no Remote Control link yet')));
});

test('start: an account that is not signed in is refused with the command that signs in, before claude starts', async (t) => {
  const { home, h, calls } = setup(t, { auth: { code: 1, stdout: '{"loggedIn":false,"authMethod":"none"}' } });
  await assert.rejects(
    async () => host.start(h, { project: 'webapp' }),
    (e: Failure) =>
      e.code === 'claude-login' &&
      /not signed in on the default account. Sign in with: claude auth login$/.test(e.message),
  );
  await assert.rejects(
    async () => host.start(h, { project: 'portal' }),
    (e: Failure) =>
      e.message.endsWith(
        WINDOWS
          ? `$env:CLAUDE_CONFIG_DIR = '${home}\\.claude-work'; claude auth login`
          : `CLAUDE_CONFIG_DIR=${home}/.claude-work claude auth login`,
      ),
  );
  assert.deepStrictEqual(calls, []);
});

test('start: a sign-in answer that cannot be read is no refusal', async (t) => {
  const { h } = setup(t, { auth: { code: 1, stdout: 'unknown command auth' } });
  assert.strictEqual((await host.start(h, { project: 'webapp', waitMs: 0 })).id, 'abcd1234');
});
