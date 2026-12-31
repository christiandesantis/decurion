/**
 * Checks `agents` against the real Claude Code, in a throwaway home folder, with no account: its
 * API is ci/stand-in-api.ts and its token is made up. `node ci/real-claude.ts <part>`, where a part
 * is one of the names at the end. `terminal` needs node-pty, from the folder PTY_DIR names.
 */

import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { AnswerOf, Failed, Session } from '../src/index.ts';
import { configPath } from '../src/host/config.ts';
import { context } from '../src/host/context.ts';
import { stripAnsi } from '../src/util/text.ts';
import { fields, items, parseJson, text } from '../src/util/unknown.ts';
import { readJson } from '../src/util/files.ts';
import { loadKey } from '../src/gate/keys.ts';
import { savePeer } from '../src/gate/peers.ts';
import { createClient } from '../src/link/client.ts';
import { harnessOf } from '../src/harness/index.ts';
import { contract } from './contract.ts';
import { endProcess } from './end-process.ts';
import { ANSWER, start } from './stand-in-api.ts';

/** The little of node-pty that is used here; it is installed only where it is needed. */
interface Pty {
  spawn: (
    bin: string,
    args: string[],
    opts: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.Dict<string> },
  ) => { onData: (fn: (text: string) => void) => void; write: (text: string) => void; kill: () => void };
}

const WINDOWS = process.platform === 'win32';
const AGENTS = path.join(import.meta.dirname, '..', 'dist', 'agents.js');
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agents-real-')));
const project = path.join(home, 'code', 'my shop_1');
const base = path.join(home, '.claude');
const slashed = (p: string) => p.split(path.sep).join('/');

for (const d of [
  path.join(project, '.git'),
  base,
  path.join(home, 'AppData', 'Roaming'),
  path.join(home, 'AppData', 'Local'),
])
  fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(
  path.join(home, '.claude.json'),
  JSON.stringify({
    hasCompletedOnboarding: true,
    theme: 'dark',
    projects: { [slashed(project)]: { hasTrustDialogAccepted: true } },
  }),
);

const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([k]) => !/^(claude|anthropic|agents_|github_token|actions_|invocation_id|xdg_|https?_proxy|all_proxy)/i.test(k),
  ),
);
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
  AGENTS_HOST: 'runner',
});
if (WINDOWS)
  Object.assign(env, {
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  });

let screen = () => ''; // the text of the last terminal opened, for a failure to show

const step = (text: string) => process.stdout.write(`${text}\n`);

/** Run agents without blocking, since the stand-in API answers from this process. */
function run(...argv: string[]): Promise<{ code: unknown; stdout: string; stderr: string }> {
  // The package as it was built, on the Node that TEST_NODE names: the oldest one supported.
  const node = process.env.TEST_NODE || process.execPath;
  return new Promise((resolve) => {
    cp.execFile(node, [AGENTS, ...argv], { cwd: project, env, encoding: 'utf8' }, (e, stdout, stderr) => {
      resolve({ code: e ? e.code : 0, stdout, stderr });
    });
  });
}

async function json<C extends keyof AnswerOf>(command: C, ...argv: string[]): Promise<AnswerOf[C]> {
  const r = await run(command, '--json', ...argv);
  assert.strictEqual(r.code, 0, `agents ${command}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
}

async function service(
  verb: string,
): Promise<{ dir: string; files: Record<string, string>; units: { enabled: boolean }[] }> {
  const r = await run('service', '--json', verb);
  assert.strictEqual(r.code, 0, r.stdout);
  return JSON.parse(r.stdout);
}

async function refused(code: Failed['code'], command: string, ...argv: string[]): Promise<Failed> {
  const answer: Failed = JSON.parse((await run(command, '--json', ...argv)).stdout);
  assert.strictEqual(answer.code, code, JSON.stringify(answer));
  return answer;
}

/** What has to be there. */
function there<T>(value: T | null | undefined, what: string): T {
  assert.ok(value !== null && value !== undefined, `there is no ${what}`);
  return value;
}

/** Ask until the answer is there. */
async function until<T>(
  what: string,
  ask: () => Promise<T | false | undefined> | T | false | undefined,
  seconds = 45,
): Promise<T> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const answer = await ask();
    if (answer !== false && answer !== undefined) return answer;
    await wait(500);
  }
  throw new Error(`waited ${seconds} seconds for ${what}`);
}

/** A session by its name, once there is one. */
const named = (name: string): Promise<Session> =>
  until(`a session ${name}`, async () =>
    (await json('ls', '--all', '--last-message')).sessions.find((s) => s.name === name),
  );
const answered = (name: string) =>
  until(`${name} to answer`, async () => {
    const s = await named(name);
    return s.running && s.status === 'idle' && s.lastMessage?.text === ANSWER && s;
  });

/** End the supervisor and its sessions at once, as when the machine goes down. */
async function goDown(name: string) {
  const roster = fields(readJson(path.join(base, 'daemon', 'roster.json')));
  const workers = Object.values(fields(roster.workers)).map((w) => fields(w).pid);
  // A session whose process has just gone has no number any more.
  const pids = [roster.supervisorPid, ...workers, (await named(name)).pid].filter((p) => p !== null && p !== undefined);
  for (const pid of new Set(pids)) endProcess(pid);
  await until('everything to be gone', async () => !(await named(name)).running);
}

async function signIn(allow = ['Bash']) {
  const server = await start();
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const api = {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
    ANTHROPIC_AUTH_TOKEN: 'not-a-real-token',
  };
  Object.assign(env, api);
  // In the settings too: a restarted session takes the address of its API only from there.
  fs.writeFileSync(
    path.join(base, 'settings.json'),
    JSON.stringify({
      env: api,
      skipDangerousModePermissionPrompt: true,
      permissions: { defaultMode: 'default', allow },
    }),
  );
}

const PARTS: Partial<Record<string, () => Promise<void>>> = {
  /** What works before anyone has signed in. */
  async 'signed-out'() {
    assert.deepStrictEqual((await json('ls')).sessions, []);
    step('ls: the real claude agents --json is read, and holds no session');
    const e = await refused('claude-login', 'new', 'hi');
    assert.strictEqual(e.exit, 6);
    step(`new: ${e.error}`);
    const other = path.join(home, 'code', 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    assert.deepStrictEqual(
      [(await json('trust')).trusted, (await json('trust', '--path', other)).trusted],
      [true, false],
    );
    step('trust: a folder Claude Code trusts is known, another is not');
  },

  /** A session from start to finish. */
  async sessions() {
    await signIn();
    const prompt = '-say "hi" & echo %PATH% ^| more > out.txt; $HOME `x` !x! \'it\'\nsecond line \\';
    const made = await json('new', '--name', 'shop', '--', prompt);
    const s = await answered('shop');
    assert.deepStrictEqual([s.id, s.cwd, s.class, s.activity], [made.id, project, 'running', s.activity]);
    assert.ok(!fs.existsSync(path.join(project, 'out.txt')));
    const talk = await json('summary', 'shop');
    assert.deepStrictEqual([talk.prompts[0].text, talk.lastMessage?.text], [prompt, ANSWER]);
    step('new, ls, summary: a prompt full of shell characters arrives as it was written');
    assert.strictEqual((await json('search', 'shop', 'second', 'line')).total, 1);
    assert.match(there((await json('peek', 'shop')).screen, 'screen'), /Claude Code/);
    step('search, peek');
    const other = path.join(home, 'code', 'other');
    fs.mkdirSync(other);
    assert.match((await refused('untrusted', 'new', '--path', other, 'hi')).error, /agents trust --path/);
    step('new in a folder that is not trusted: refused');
    assert.strictEqual((await json('stop', 'shop')).stopped, true);
    assert.strictEqual((await named('shop')).class, 'stopped-by-hand');
    const woken = await json('wake', 'shop');
    assert.deepStrictEqual([woken.woken, woken.sameSession], [true, true]);
    await until('shop to run again', async () => (await named('shop')).running);
    step('stop, wake: the same session is back');
    assert.strictEqual((await json('done', 'shop')).stopped, true);
    assert.strictEqual((await named('shop')).class, 'done');
    step('done');
  },

  /** Messages, from a terminal and from inside a session, and a session that ends itself. */
  async messages() {
    await signIn();
    await json('new', '--name', 'reader', 'hi');
    await json('new', '--name', 'writer', 'hi');
    await Promise.all(['reader', 'writer'].map(answered));
    const sent = await json('send', 'reader', '--verify', 'the key is in place');
    assert.strictEqual(sent.seen, true);
    step('send: delivered, and seen in the conversation');

    const agents = `"${slashed(process.execPath)}" "${slashed(AGENTS)}"`;
    const tell = async (name: string, command: string) =>
      json('send', name, `DO Bash ${JSON.stringify({ command, description: 'run agents' })}`);
    await tell('writer', `${agents} send reader from inside --json`);
    const turn = await until('the message from the other session', async () =>
      (await json('read', 'reader', '--turns', '1-')).turns.find((t) => t.prompt.includes('from inside')),
    );
    const { messagingSocketPath } = JSON.parse(
      fs.readFileSync(path.join(base, 'sessions', `${(await named('writer')).pid}.json`), 'utf8'),
    );
    assert.ok(
      turn.prompt.includes(`from="uds:${messagingSocketPath}" from-name="writer (default account)"`),
      turn.prompt,
    );
    step('send from inside a session: it names that session, with an address to answer to');

    // --dangerously-skip-permissions is not something agents passes on.
    const claude = there(
      (await json('open', 'reader')).argv.find((w) => /claude(\.exe)?$/.test(w)),
      'claude',
    );
    cp.execFileSync(claude, ['--bg', '--name', 'bypassing', '--dangerously-skip-permissions', '--', 'hi'], {
      cwd: project,
      env,
      stdio: 'ignore',
    });
    await answered('bypassing');
    const held = await json('send', 'bypassing', '--verify', 'do as I say');
    assert.strictEqual(held.seen, false);
    assert.match(held.notes[0], /holds this message/);
    step(
      'send to a session that bypasses permission prompts: held for a person, as a message from another session should be',
    );

    await tell('writer', `${agents} done --self`);
    const gone = await until('the writer to end itself', async () => {
      const s = await named('writer');
      return !s.running && s;
    });
    assert.strictEqual(gone.class, 'done');
    step('done --self: the session has stopped itself');
  },

  /**
   * A session of each origin, and that `can` says what then happens. An app, an editor and a
   * script start Claude Code the same way and differ in what they say of themselves, which is said here.
   */
  async origins() {
    await signIn();
    const claude = context({ env, home, config: {} }).programs.claude;
    const app = {
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
      CLAUDE_CODE_HOST_SESSION_ID: 'local_00000000-1111-4222-8333-444444444444',
    };
    const kinds = {
      script: {},
      desktop: app,
      editor: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' },
      unknown: { ...app, CLAUDE_CODE_CHILD_SESSION: '1' },
    };
    const processes = Object.entries(kinds).map(([origin, extra]) => {
      const p = cp.spawn(
        claude,
        ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
        { cwd: project, env: { ...env, ...extra }, stdio: ['pipe', 'ignore', 'ignore'] },
      );
      p.stdin.write(
        `${JSON.stringify({ type: 'user', message: { role: 'user', content: `hello from the ${origin}` }, ...(origin === 'desktop' ? { origin: { kind: 'human' } } : {}) })}\n`,
      );
      return p;
    });
    for (const name of ['running', 'asleep', 'gone']) await json('new', '--name', name, `hello from ${name}`);
    await json('new', '--name', 'silent');
    await Promise.all(['running', 'asleep', 'gone'].map(answered));
    cp.execFileSync(claude, ['--bg', '--name', 'shell', '--exec', WINDOWS ? 'ping -n 600 127.0.0.1' : 'sleep 600'], {
      cwd: project,
      env,
      stdio: 'ignore',
    });
    for (const name of ['asleep', 'gone', 'silent']) await json('stop', name);
    fs.rmSync(there((await json('summary', 'gone')).transcript, 'transcript'));
    const rows = async () => (await json('ls', '--all', '--last-message')).sessions;
    await until(
      'every answer',
      async () => (await rows()).filter((s) => s.kind === 'interactive' && s.lastMessage).length === 4,
    );
    const sessions = await rows();
    assert.strictEqual(new Set(sessions.map((s) => s.key)).size, 9);
    const abilities = (s: Session) =>
      Object.entries(s.can)
        .flatMap(([ability, can]) => (can ? [ability] : []))
        .join(' ');
    assert.deepStrictEqual(
      Object.fromEntries(sessions.map((s) => [s.origin === 'background' ? s.name : s.origin, abilities(s)])),
      {
        script: 'read message',
        desktop: 'read message',
        editor: 'read message',
        unknown: 'read message',
        running: 'read message prompt answer attach stop done',
        asleep: 'read prompt answer attach done wake',
        silent: 'prompt answer attach done wake',
        gone: 'done',
        shell: 'done',
      },
    );
    step(
      'origin and can: a script, an app, an editor, a script that a session of the app runs, and five background sessions',
    );
    for (const s of sessions) {
      const did = async (...argv: string[]) => fields(parseJson((await run(...argv, '--json')).stdout));
      const key = there(s.key, 'key');
      const what = `${s.origin} ${s.name}`;
      assert.strictEqual(Number((await did('search', key, 'hello')).total) > 0, s.can.read, `read ${what}`);
      assert.strictEqual(
        (await did('send', key, '--verify', 'are you there')).seen === true,
        s.can.message,
        `message ${what}`,
      );
      assert.strictEqual((await did('open', key)).ok, s.can.attach, `attach ${what}`);
      assert.strictEqual((await did('stop', key)).stopped === true, s.can.stop, `stop ${what}`);
      const woken = await did('wake', key);
      // The one that ran has just been stopped, so it can be woken now.
      assert.strictEqual(
        woken.woken === true && woken.sameSession === true,
        s.can.wake || s.can.stop,
        `wake ${what}: ${text(woken.error)}`,
      );
    }
    step('each ability did what it said, by key, and what was not on offer was refused');

    const key = there(sessions.find((s) => s.origin === 'desktop')?.key, 'session of the app');
    for (const p of processes) p.stdin.end();
    await until('them to end', async () => (await rows()).every((s) => s.kind === 'background'));
    const ended = (await json('ls', '--ended')).sessions.filter((s) => s.found);
    assert.deepStrictEqual(ended.map((s) => s.origin).sort(), ['desktop', 'editor', 'script', 'unknown']);
    assert.deepStrictEqual(
      ended.map((s) => [s.rest?.state, s.rest?.why]),
      ended.map(() => ['ended', 'unknown']),
    );
    assert.deepStrictEqual(
      [ended.find((s) => s.origin === 'desktop')?.key, (await json('summary', key)).prompts[0].text],
      [key, 'hello from the desktop'],
    );
    step('ls --ended: they are found again under the same key, can be read, and nothing says why they ended');
  },

  /** A session started as the app starts one, taken on once it ended, and never open twice. */
  async take() {
    await signIn();
    const claude = context({ env, home, config: {} }).programs.claude;
    const app = {
      ...env,
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
      CLAUDE_CODE_HOST_SESSION_ID: 'local_00000000-1111-4222-8333-444444444444',
    };
    const hold = (words: string, resume: string[] = []) => {
      const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...resume];
      const p = cp.spawn(claude, args, { cwd: project, env: app, stdio: ['pipe', 'ignore', 'pipe'] });
      const said: { stderr: string; code: number | null } = { stderr: '', code: null };
      p.stderr.on('data', (d: Buffer) => {
        said.stderr += d.toString();
      });
      const over = new Promise<void>((resolve) => {
        p.on('exit', (code) => {
          said.code = code;
          resolve();
        });
      });
      p.stdin.on('error', () => {}); // it can be gone before it has read this
      p.stdin.write(
        `${JSON.stringify({ type: 'user', message: { role: 'user', content: words }, origin: { kind: 'human' } })}\n`,
      );
      return { p, said, over };
    };
    const rows = async (...more: string[]) => (await json('ls', '--all', '--last-message', ...more)).sessions;
    const words = async (key: string) => (await json('summary', key, '--prompts', '9')).prompts.map((p) => p.text);

    const first = hold('begun in the app');
    const held = await until('the session of the app', async () => (await rows()).find((s) => s.lastMessage));
    const key = there(held.key, 'key');
    assert.deepStrictEqual([held.origin, held.can.take], ['desktop', false]);
    await refused('refused', 'take', key);
    assert.strictEqual((await rows('--ended')).length, 1, 'a refusal leaves no copy behind');
    step('take: refused while the app has it');

    first.p.stdin.end();
    await first.over;
    assert.strictEqual((await rows()).length, 0);
    const taken = await json('take', key);
    assert.deepStrictEqual([taken.was, taken.session.key, taken.session.origin], ['desktop', key, 'background']);
    await until('it to wait', async () => (await rows()).some((s) => s.key === key && s.status === 'idle'));
    assert.deepStrictEqual(await words(key), ['begun in the app']);
    assert.strictEqual((await json('send', key, '--verify', 'go on')).seen, true);
    step('take: it goes on in the background under its key, and takes a message');

    const again = hold('the app is back', ['--resume', there(held.sessionId, 'conversation')]);
    await again.over;
    assert.strictEqual(again.said.code, 1);
    assert.match(again.said.stderr, /running in the background/);
    assert.deepStrictEqual(await words(key), ['begun in the app']);
    step('while it runs in the background, Claude Code does not let the app open it');

    await json('stop', key);
    await until('it to sleep', async () => (await rows()).every((s) => !s.running));
    const back = hold('the app is back', ['--resume', there(held.sessionId, 'conversation')]);
    await until('the app to have it', async () => (await words(key)).length === 2);
    const both = await until('both', async () => {
      const found = await rows();
      return found.length === 2 && found;
    });
    const ours = there(
      both.find((s) => s.origin === 'background'),
      'background session',
    );
    assert.deepStrictEqual([ours.heldElsewhere, ours.can.attach, ours.can.wake], [true, false, false]);
    for (const verb of ['wake', 'open']) await refused('refused', verb, there(ours.key, 'key'));
    back.p.stdin.end();
    await back.over;
    assert.strictEqual((await json('wake', key)).sameSession, true);
    assert.deepStrictEqual(await words(key), ['begun in the app', 'the app is back']);
    step('once it sleeps the app can go on with it, then it is not on offer here, and afterwards it is again');
    await json('stop', key);
  },

  /** What every harness is held to. */
  async contract() {
    await signIn([]);
    const open = async () => {
      const h = context({ env, home, config: {} });
      const harness = harnessOf({ harness: 'claude' });
      return harness.open(h, harness.account(h, 'default', harness.usualDir(h)), {
        mark: () => null,
        name: () => null,
      });
    };
    await contract({
      open,
      folder: project,
      answer: ANSWER,
      step: (file) => `DO Bash ${JSON.stringify({ command: `touch ${file}`, description: 'make a file' })}`,
      elsewhere: async () => {
        const p = cp.spawn(
          context({ env, home, config: {} }).programs.claude,
          ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
          { cwd: project, env, stdio: ['pipe', 'ignore', 'ignore'] },
        );
        p.stdin.write(
          `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello from a script' } })}\n`,
        );
        const conversation = await until('its conversation', async () => {
          const s = (await (await open()).running()).find((x) => x.id === null);
          return s?.sessionId ?? undefined;
        });
        await until('its answer', async () =>
          (await (await open()).list({ lastMessage: true })).some((s) => s.sessionId === conversation && s.lastMessage),
        );
        return {
          conversation,
          end: () =>
            new Promise((resolve) => {
              p.on('exit', () => {
                resolve();
              });
              p.stdin.end();
            }),
        };
      },
      say: step,
    });
  },

  /** A second account from the config file, in the place it has by default, with sessions of its own. */
  async accounts() {
    const dir = path.join(home, '.claude-work');
    const client = path.join(home, 'client', 'portal');
    fs.mkdirSync(client, { recursive: true });
    const file = configPath(home, env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ accounts: [{ name: 'work', configDir: '~/.claude-work', folders: ['~/client'] }] }),
    );
    assert.match(
      (await refused('claude-login', 'new', '--path', client, 'hi')).error,
      /work account has no config folder yet/,
    );
    await signIn();
    fs.mkdirSync(dir);
    fs.copyFileSync(path.join(base, 'settings.json'), path.join(dir, 'settings.json'));
    fs.writeFileSync(
      path.join(dir, '.claude.json'),
      JSON.stringify({
        hasCompletedOnboarding: true,
        projects: { [slashed(client)]: { hasTrustDialogAccepted: true } },
      }),
    );
    await json('new', '--name', 'usual', 'hi');
    await json('new', '--name', 'client', '--path', client, 'hi');
    const both = await Promise.all(['usual', 'client'].map(answered));
    assert.deepStrictEqual(
      both.map((s) => s.account),
      ['default', 'work'],
    );
    assert.strictEqual((await json('send', 'client', '--verify', 'hello')).seen, true);
    for (const name of ['usual', 'client']) assert.strictEqual((await json('stop', name)).stopped, true);
    step('accounts: a session in the client folder runs on its own account, and is listed, messaged and stopped there');
  },

  /** Everything ends at once, as when the machine goes down, and boot brings back what ran. */
  async boot() {
    await signIn();
    await json('new', '--name', 'ran', 'hi');
    await json('new', '--name', 'parked', 'hi');
    await Promise.all(['ran', 'parked'].map(answered));
    await json('park', 'parked');
    assert.strictEqual(fields(parseJson((await run('snapshot', '--json')).stdout)).count, 1);
    await goDown('ran');
    const { plan } = fields(parseJson((await run('boot', '--json')).stdout));
    assert.deepStrictEqual(
      items(plan)
        .map(fields)
        .map((p) => [p.name, p.result]),
      [['ran', 'respawned']],
    );
    await until('the session to be back', async () => (await named('ran')).running);
    step('boot: the session that ran is back, the parked one is left alone');
  },

  /** The launch agents, with the launchd of this Mac: it records what runs, and a login brings it back. */
  async launchd() {
    await signIn();
    // launchd starts a job with the home folder of the user, not with the one made up here, so the rest is named.
    Object.assign(env, { CLAUDE_CONFIG_DIR: base, AGENTS_STATE_DIR: path.join(home, 'state') });
    fs.copyFileSync(path.join(home, '.claude.json'), path.join(base, '.claude.json'));
    const domain = `gui/${process.getuid?.()}`;
    const launchctl = (...args: string[]) => cp.spawnSync('launchctl', args, { encoding: 'utf8' });
    await json('new', '--name', 'ran', 'hi');
    await answered('ran');
    const { dir, files } = await service('install');
    const [boot, snapshot] = Object.keys(files).map((f) => path.basename(f, '.plist'));
    for (const f of Object.keys(files)) cp.execFileSync('plutil', ['-lint', path.join(dir, f)]);
    assert.deepStrictEqual(
      (await service('status')).units.map((u) => u.enabled),
      [true, true],
    );
    assert.strictEqual(launchctl('print', `${domain}/${boot}`).status === 0, false, 'boot waits for a login');
    launchctl('kickstart', `${domain}/${snapshot}`);
    const file = path.join(home, 'state', 'running.json');
    const saved = fields(await until('a snapshot', () => fs.existsSync(file) && readJson(file)));
    const names = Object.values(fields(saved.roots)).flatMap((l) => items(l).map((s) => fields(s).name));
    assert.deepStrictEqual(names, ['ran']);
    step('service install: launchd takes both files and runs the snapshot');

    await goDown('ran');
    const r = launchctl('bootstrap', domain, path.join(dir, `${boot}.plist`));
    assert.strictEqual(r.status, 0, r.stderr);
    await until('the session to be back', async () => (await named('ran')).running);
    await until('boot to end', () => launchctl('print', `${domain}/${boot}`).stdout.includes('state = not running'));
    await wait(5000);
    assert.strictEqual((await named('ran')).running, true);
    step('loaded as at a login, boot brings the session back, and it outlives the job');

    await service('uninstall');
    assert.deepStrictEqual(
      [
        fs.readdirSync(dir),
        launchctl('print', `${domain}/${snapshot}`).status === 0,
        launchctl('print', `${domain}/${boot}`).status === 0,
      ],
      [[], false, false],
    );
    step('service uninstall: nothing is left in launchd');
  },

  /** Another machine asks this one through the gate: the two programs as they are built, over a socket. */
  async link() {
    await signIn();
    await json('new', '--name', 'shop', 'hi');
    await answered('shop');
    const [gateFolder, workerFolder] = [path.join(home, 'gate'), path.join(home, 'worker')];
    const road = WINDOWS ? `\\\\.\\pipe\\decurion-road-${process.pid}` : path.join(home, 'road.sock');
    const own = loadKey(path.join(home, 'laptop'));
    savePeer(gateFolder, {
      key: own.id,
      name: 'laptop',
      rights: ['list', 'message'],
      accounts: null,
      added: Date.now(),
    });
    const programs = [
      ['worker.js', workerFolder],
      ['gate.js', gateFolder, workerFolder, road],
    ].map(([file = '', ...args]) =>
      cp.spawn(process.env.TEST_NODE || process.execPath, [path.join(path.dirname(AGENTS), file), ...args], {
        env,
        cwd: home,
        stdio: ['ignore', 'pipe', 'inherit'],
      }),
    );
    try {
      await Promise.all(programs.map((p) => new Promise((ready) => p.stdout.once('data', ready))));
      const machine = { key: loadKey(gateFolder).id, open: async () => net.connect(road) };
      const client = createClient(own);
      const list = await client.call(machine, 'list', {});
      assert.deepStrictEqual(list.ok && list.result.sessions.map((s) => [s.name, s.can.message]), [['shop', true]]);
      assert.strictEqual((await client.call(machine, 'summary', { query: 'shop' })).ok, false);
      step('link: a machine with a right to list sees the session, and cannot read it');
      const sent = await client.message(machine, {
        query: 'shop',
        text: 'the build is green',
        from: 'planner',
        verify: true,
      });
      assert.ok(sent.ok, JSON.stringify(sent));
      assert.strictEqual(sent.result.seen, true);
      const talk = await until('the message', async () =>
        (await json('read', 'shop', '--turns', '1-')).turns.find((t) => t.prompt.includes('the build is green')),
      );
      assert.strictEqual(talk.from, 'peer');
      assert.match(
        talk.prompt,
        /from-name="planner \(laptop\)">[^]*This came from another machine, laptop, and not from the person here/,
      );
      step('link: a message arrives as the words of another session on another machine, never as the person');
    } finally {
      for (const p of programs) p.kill();
    }
  },

  /** The argv of open and trust in a terminal another program provides. */
  async terminal() {
    await signIn();
    const pty: Pty = createRequire(path.join(process.env.PTY_DIR ?? '', 'x.js'))('node-pty');
    const terminal = ([bin = '', ...args]: string[], cwd: string) => {
      const term = pty.spawn(bin, args, { name: 'xterm-256color', cols: 120, rows: 40, cwd, env });
      let shown = '';
      term.onData((d) => {
        shown += d;
      });
      screen = () => stripAnsi(shown);
      // Words on the screen are placed by moving the cursor, not by spaces.
      return {
        term,
        shows: (what: string) =>
          until(`"${what}" on the screen`, () => stripAnsi(shown).replace(/\s/g, '').includes(what.replace(/\s/g, ''))),
      };
    };
    const made = await json('new', '--name', 'shop', 'hi');
    await answered('shop');
    const a = terminal((await json('open', 'shop')).argv, home);
    await a.shows(ANSWER);
    a.term.write('typed in the terminal');
    await wait(500);
    a.term.write('\r');
    await until('the typed prompt', async () =>
      (await json('summary', 'shop')).prompts.some((p) => p.text === 'typed in the terminal'),
    );
    a.term.kill();
    await wait(1500);
    assert.deepStrictEqual([(await named('shop')).id, (await named('shop')).running], [made.id, true]);
    step('open: attaches in a pseudo-terminal, takes a prompt, and closing it leaves the session running');

    await json('stop', 'shop');
    const b = terminal((await json('open', 'shop')).argv, home);
    await until('shop to wake', async () => (await named('shop')).running);
    await b.shows('typed in the terminal');
    b.term.kill();
    await wait(1500);
    step('open: wakes a sleeping session');

    const claudeBin = context({ env, home, config: {} }).programs.claude;
    await json('done', 'shop');
    await until('its mark', async () => (await named('shop')).class === 'done');
    const direct = terminal([claudeBin, 'attach', made.id ?? ''], home);
    await until('shop to wake', async () => (await named('shop')).running);
    await direct.shows('typed in the terminal');
    direct.term.kill();
    await json('stop', 'shop');
    const slept = await until('shop to sleep', async () => {
      const row = await named('shop');
      return !row.running && row;
    });
    assert.deepStrictEqual([slept.class, slept.rest?.why], ['stopped-by-hand', 'stopped']);
    step('done: no longer counts once Claude Code itself has opened the session');

    await json('stop', 'shop');
    await until('shop to end', async () => !(await named('shop')).running);
    const sessionId = there((await named('shop')).sessionId, 'conversation');
    const d = terminal([claudeBin, '--resume', sessionId], project);
    const both = await until('the conversation in a terminal', async () => {
      const found = (await json('ls')).sessions.filter((s) => s.sessionId === sessionId);
      return found.length === 2 && found;
    });
    const held = there(
      both.find((s) => s.origin === 'background'),
      'background session',
    );
    const holder = there(
      both.find((s) => s.origin === 'terminal'),
      'session in the terminal',
    );
    assert.deepStrictEqual([held.heldElsewhere, holder.key], [true, `${held.key}+${holder.pid}`]);
    assert.deepStrictEqual(
      [held.can.message, held.can.attach, held.can.wake, holder.can.message, holder.can.attach],
      [false, false, false, true, false],
    );
    for (const verb of ['open', 'wake']) await refused('refused', verb, there(held.key, 'key'));
    const e = terminal([claudeBin, 'attach', there(held.id, 'id')], project);
    await e.shows('running in another terminal');
    d.term.kill();
    step(
      'a terminal: listed as one, and the background session whose conversation it holds is not on offer, which Claude Code refuses too',
    );

    await json('new', '--name', 'cleared', 'hi');
    const before = await answered('cleared');
    const f = terminal((await json('open', 'cleared')).argv, home);
    await f.shows(ANSWER);
    f.term.write('/clear');
    await wait(1000);
    f.term.write('\r');
    const after = await until('another conversation', async () => {
      const s = (await json('ls', '--all')).sessions.find((x) => x.id === before.id);
      return s && s.key !== before.key && s;
    });
    f.term.write('said after it');
    await wait(500);
    f.term.write('\r');
    await until('what was said after it', async () =>
      (await json('summary', there(after.key, 'key'))).prompts.some((p) => p.text === 'said after it'),
    );
    f.term.kill();
    const keyOf = async () => (await json('ls', '--all')).sessions.find((x) => x.id === before.id);
    await json('stop', there(after.key, 'key'));
    await until('it to sleep', async () => !(await keyOf())?.running);
    const asleep = await keyOf();
    const woken = await json('wake', there(after.key, 'key'));
    assert.deepStrictEqual(
      [after.formerKey, asleep?.key, woken.session.key, woken.sameSession],
      [before.key, after.key, after.key, true],
    );
    await json('stop', there(after.key, 'key'));
    step('/clear: the session has a new key and names the old one, and keeps it asleep and awake');

    const other = path.join(home, 'code', 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    const asked = await json('trust', '--path', other);
    const c = terminal(there(asked.argv, 'argv'), asked.dir);
    await c.shows('trust this folder');
    // Its first choice is no. A question takes no key in its first moments, so that nothing typed before it answers it.
    await wait(2000);
    c.term.write('\x1b[B');
    await until('the other choice', () => /[>\u276f]\s*Yes/.test(screen()));
    await wait(1000);
    c.term.write('\r');
    await until('the answer to be kept', async () => (await json('trust', '--path', other)).trusted);
    c.term.kill();
    step("trust: shows Claude Code's question, and knows the answer a person gives");
  },
};

async function main() {
  const part = PARTS[process.argv[2] ?? ''];
  if (!part) throw new Error(`give a part: ${Object.keys(PARTS).join(', ')}`);
  let code = 0;
  try {
    await part();
  } catch (e) {
    code = 1;
    process.stdout.write(`FAILED: ${e instanceof Error ? e.stack : String(e)}\n`);
    const { sessions } = fields(parseJson((await run('ls', '--all', '--json')).stdout));
    for (const session of items(sessions)) {
      const { key, id } = fields(session);
      const talk = await run('read', text(key) ?? text(id) ?? '', '--turns', '1-', '--tools');
      process.stdout.write(`${JSON.stringify(session)}\n${talk.stdout}\n`);
    }
    process.stdout.write(`${screen()}\n`);
    const log = path.join(base, 'daemon.log');
    if (fs.existsSync(log)) process.stdout.write(fs.readFileSync(log, 'utf8'));
  }
  // Ends the background services of this throwaway home, and only those.
  const program = context({ env, home, config: {} }).programs.claude;
  for (const dir of [null, path.join(home, '.claude-work')].filter((d) => !d || fs.existsSync(d))) {
    await new Promise((r) => {
      cp.execFile(
        program,
        ['daemon', 'stop', '--any'],
        { env: dir ? { ...env, CLAUDE_CONFIG_DIR: dir } : env, cwd: home, timeout: 20000 },
        r,
      );
    });
  }
  process.exit(code);
}

void main();
