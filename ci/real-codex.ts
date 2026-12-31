/**
 * Checks `agents` against the real Codex, in a throwaway home folder, with no account and no key: its API is
 * ci/stand-in-openai.ts. `node ci/real-codex.ts <part>`, where a part is one of the names at the end.
 * `terminal` needs node-pty, from the folder PTY_DIR names. What only an account can show is in docs/codex.md.
 */

import assert from 'node:assert';
import cp from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { harnessOf } from '../src/harness/index.ts';
import { configPath } from '../src/host/config.ts';
import { context } from '../src/host/context.ts';
import type { AnswerOf, Failed, Session } from '../src/index.ts';
import { readJson } from '../src/util/files.ts';
import { stripAnsi } from '../src/util/text.ts';
import { count, fields, items, parseJson, text } from '../src/util/unknown.ts';
import { contract } from './contract.ts';
import { endProcess } from './end-process.ts';
import { ANSWER, start } from './stand-in-openai.ts';

/** The little of node-pty that is used here; it is installed only where it is needed. */
interface Pty {
  spawn: (
    bin: string,
    args: string[],
    opts: { name: string; cols: number; rows: number; cwd: string; env: NodeJS.Dict<string> },
  ) => { onData: (fn: (text: string) => void) => void; write: (text: string) => void; kill: () => void };
}

const AGENTS = path.join(import.meta.dirname, '..', 'dist', 'agents.js');
// The path of a socket may not be long, and the usual place on macOS is.
const temp = process.platform === 'darwin' ? '/tmp' : os.tmpdir();
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(temp, 'agents-codex-')));
const base = path.join(home, '.codex');
const project = path.join(home, 'code', 'shop');
const stranger = path.join(home, 'code', 'stranger'); // a checkout that nobody trusted
const codexBin = process.env.CODEX_BIN || 'codex';
const model = await start();

for (const dir of [project, stranger]) {
  for (const d of ['refs', 'objects']) fs.mkdirSync(path.join(dir, '.git', d), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
}

const env: NodeJS.Dict<string> = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(codex|openai|claude|anthropic|agents_|xdg_|https?_proxy|all_proxy)/i.test(k),
    ),
  ),
  HOME: home,
  AGENTS_HOST: 'runner',
  AGENTS_CODEX_BIN: codexBin,
};

/** The config of Codex: its provider is the stand-in, and `unload` is after how many seconds it lets go of a session. */
function configure(unload = 5, provider = true) {
  fs.mkdirSync(base, { recursive: true });
  const lines = [
    'approval_policy = "on-request"',
    'sandbox_mode = "read-only"',
    'check_for_update_on_startup = false',
    `thread_unload_delay_secs = ${unload}`,
    ...(provider ? ['model = "stand-in"', 'model_provider = "standin"'] : []),
    '[analytics]',
    'enabled = false',
    '[model_providers.standin]',
    'name = "Stand-in"',
    `base_url = "http://127.0.0.1:${model.port}/v1"`,
    'wire_api = "responses"',
    `[projects."${project}"]`,
    'trust_level = "trusted"',
  ];
  fs.writeFileSync(path.join(base, 'config.toml'), `${lines.join('\n')}\n`);
  const file = configPath(home, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ accounts: [{ name: 'codex', harness: 'codex', folders: ['~/code'] }] }));
}

const step = (what: string) => process.stdout.write(`${what}\n`);

function run(...argv: string[]): Promise<{ code: unknown; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    cp.execFile(process.execPath, [AGENTS, ...argv], { cwd: project, env, encoding: 'utf8' }, (e, stdout, stderr) => {
      resolve({ code: e ? e.code : 0, stdout, stderr });
    });
  });
}

/** Run codex itself, as somebody else would. */
function codex(...argv: string[]): Promise<string> {
  return new Promise((resolve) => {
    const p = cp.execFile(codexBin, argv, { cwd: project, env, encoding: 'utf8' }, (_e, stdout, stderr) => {
      resolve(stdout + stderr);
    });
    p.stdin?.end();
  });
}

async function json<C extends keyof AnswerOf>(command: C, ...argv: string[]): Promise<AnswerOf[C]> {
  const r = await run(command, '--json', ...argv);
  assert.strictEqual(r.code, 0, `agents ${command}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
}

async function refused(code: Failed['code'], command: string, ...argv: string[]): Promise<Failed> {
  const answer: Failed = JSON.parse((await run(command, '--json', ...argv)).stdout);
  assert.strictEqual(answer.code, code, JSON.stringify(answer));
  return answer;
}

function there<T>(value: T | null | undefined, what: string): T {
  assert.ok(value !== null && value !== undefined, `there is no ${what}`);
  return value;
}

async function until<T>(what: string, ask: () => Promise<T | false | undefined> | T | false | undefined, seconds = 45) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const answer = await ask();
    if (answer !== false && answer !== undefined) return answer;
    await wait(300);
  }
  throw new Error(`waited ${seconds} seconds for ${what}`);
}

/** The sessions of Codex. The machine has no Claude Code, which is told as an error of its account and stops nothing. */
const rows = async (...more: string[]) =>
  (await json('ls', '--all', '--last-message', ...more)).sessions.filter((s) => s.harness === 'codex');
const named = async (name: string) => (await rows()).find((s) => s.name === name);
const is = (name: string, activity: Session['activity']) =>
  until(`${name} to be ${activity}`, async () => {
    const s = await named(name);
    return s?.activity === activity && s;
  });
const asksFor = (file: string) =>
  `DO exec_command ${JSON.stringify({ cmd: `touch ${file}`, sandbox_permissions: 'require_escalated', justification: 'to try it' })}`;
const serverRuns = () => fs.existsSync(path.join(base, 'app-server-daemon'));

const PARTS: Partial<Record<string, () => Promise<void>>> = {
  /** Nobody is signed in, and nothing is set up. */
  async 'signed-out'() {
    configure(5, false);
    const { hosts } = await run('check', '--json').then((r) => JSON.parse(r.stdout));
    const said = items(hosts[0].harnesses)
      .map(fields)
      .find((x) => x.id === 'codex');
    assert.match(text(said?.preview) ?? '', /never with an account/);
    assert.strictEqual(said?.problem, null);
    assert.strictEqual(
      items(hosts[0].accounts)
        .map(fields)
        .find((a) => a.harness === 'codex')?.signedIn,
      false,
    );
    const e = await refused('codex-login', 'new', 'hi');
    assert.strictEqual(e.exit, 6);
    assert.deepStrictEqual(await rows('--ended'), []);
    assert.ok(!serverRuns());
    step(`check, new: ${e.error}`);
  },

  /** What every harness is held to. */
  async contract() {
    configure(15);
    const agreed = await run('new', '--yes', '--name', 'first', 'hi');
    assert.strictEqual(agreed.code, 0, agreed.stderr);
    const open = () => {
      const h = context({ env, home });
      const harness = harnessOf({ harness: 'codex' });
      return Promise.resolve(
        harness.open(h, harness.account(h, 'codex', base), { mark: () => null, name: () => null }),
      );
    };
    await contract({
      open,
      folder: project,
      answer: ANSWER,
      step: asksFor,
      slow: model.slow,
      elsewhere: async () => {
        model.slow(6000);
        const before = new Set((await rows()).map((s) => s.sessionId));
        const over = codex('exec', '--json', '--skip-git-repo-check', 'hello from exec');
        const found = await until('its conversation', async () =>
          (await rows()).find((s) => s.running && !before.has(s.sessionId)),
        );
        return {
          conversation: there(found.sessionId, 'conversation'),
          end: async () => {
            await over;
            model.slow(0);
          },
        };
      },
      say: step,
    });
    assert.deepStrictEqual(model.keys(), []);
    step('no key was sent by anybody');
  },

  /** A session from start to finish, by the command. */
  async sessions() {
    configure();
    await codex('exec', '--json', '--skip-git-repo-check', 'said before there was a server');
    const [old] = await rows('--ended');
    assert.deepStrictEqual([old.found, old.origin, old.rest?.why, old.can.wake], [true, 'script', 'idle', true]);
    assert.strictEqual((await json('summary', there(old.key, 'key'))).lastMessage?.text, ANSWER);
    assert.deepStrictEqual(await rows(), []);
    assert.ok(!serverRuns());
    step('looking: what was said before is found and read, and no server is started for it');

    const first = await refused('refused', 'new', 'hi');
    assert.match(first.error, /420 MB.*--yes/);
    assert.ok(!serverRuns());
    const prompt = '-say "hi" & echo %PATH%; $HOME `x` !x! \'it\'\nsecond line \\';
    const made = await json('new', '--yes', '--name', 'shop', '--', prompt);
    assert.match(made.notes.join(), /preview/);
    assert.deepStrictEqual([made.account, made.id, made.session.origin], ['codex', null, 'background']);
    const key = there(made.session.key, 'key');
    const s = await is('shop', 'idle');
    assert.deepStrictEqual([s.key, s.cwd, s.lastMessage?.text], [key, project, ANSWER]);
    assert.strictEqual((await json('summary', key)).prompts[0].text, prompt);
    step('new: refused until the person agrees to the server, then the prompt arrives as it was written');

    await json('prompt', key, asksFor(path.join(home, 'asked')));
    const asks = await is('shop', 'waiting');
    const { choices, text: what } = there(asks.ask, 'question');
    assert.match(what, /touch .*asked.*to try it/);
    assert.ok(choices.includes('accept'));
    assert.match((await run('answer', key)).stdout, /asks whether it may[^]*agents answer .* accept/);
    await refused('usage', 'answer', key, 'perhaps');
    for (const verb of ['prompt', 'answer']) {
      Object.assign(env, { CLAUDE_CODE_SESSION_ID: 'x' });
      await refused('refused', verb, key, 'accept');
      delete env.CLAUDE_CODE_SESSION_ID;
    }
    assert.ok(!fs.existsSync(path.join(home, 'asked')));
    await json('answer', key, 'accept');
    await until('the step to run', () => fs.existsSync(path.join(home, 'asked')));
    await is('shop', 'idle');
    await refused('refused', 'answer', key, 'accept');
    step('prompt, answer: as the person, only to the question that is open, and not from inside a session');

    model.slow(20000);
    await json('prompt', key, 'a long one');
    await is('shop', 'working');
    assert.strictEqual((await json('interrupt', key)).interrupted, true);
    await is('shop', 'idle');
    model.slow(0);
    assert.strictEqual((await json('interrupt', key)).interrupted, false);
    step('interrupt: the turn ends and the session stays');

    const asleep = await is('shop', 'asleep');
    assert.deepStrictEqual([asleep.rest?.state, asleep.rest?.why, asleep.found], ['asleep', 'interrupted', false]);
    await refused('refused', 'send', key, 'hello');
    assert.strictEqual((await json('send', key, '--wake', 'the key is in place')).seen, true);
    const turns = (await json('read', key, '--turns', '1-', '--tools')).turns;
    assert.deepStrictEqual(
      turns.map((t) => t.from),
      ['user', 'user', 'user', 'peer'],
    );
    assert.match(turns[3].prompt, /^Message from terminal/);
    assert.ok(turns[1].items.some((i) => i.type === 'tool' && i.input.includes('touch')));
    step('it is let go of when nobody follows it, stays in the list, and a message wakes it as another session');

    await json('done', key);
    assert.ok((await json('ls')).sessions.every((x) => x.name !== 'shop'));
    await is('shop', 'asleep');
    assert.strictEqual((await named('shop'))?.class, 'done');
    step('done: it is off the list, and there with --all');

    const config = fs.readFileSync(path.join(base, 'config.toml'), 'utf8');
    assert.match((await refused('untrusted', 'new', '--path', stranger, 'hi')).error, /agents trust --path/);
    assert.strictEqual((await json('trust', '--path', stranger)).trusted, false);
    await json('prompt', there(old.key, 'key'), 'go on');
    assert.strictEqual((await rows()).find((x) => x.key === old.key)?.origin, 'script');
    assert.strictEqual(fs.readFileSync(path.join(base, 'config.toml'), 'utf8'), config);
    step('a folder nobody trusted is refused, and nothing here ever trusts one');
  },

  /** What one program holds, no other opens, and what a crash leaves is told as that. */
  async held() {
    configure();
    await json('new', '--yes', '--name', 'cut', 'hi');
    await is('cut', 'idle');
    model.slow(8000);
    const over = codex('exec', '--json', '--skip-git-repo-check', 'a slow one');
    const held = await until('it to run', async () => (await rows()).find((s) => s.origin === 'script' && s.running));
    const can = Object.entries(held.can).flatMap(([ability, yes]) => (yes ? [ability] : []));
    assert.deepStrictEqual([held.activity, can, held.direct], ['working', ['read'], []]);
    for (const verb of ['open', 'wake', 'stop']) await refused('refused', verb, there(held.key, 'key'));
    await refused('refused', 'prompt', there(held.key, 'key'), 'hello');
    await over;
    step('codex exec: seen while it runs, and nothing but reading is on offer');

    model.slow(30000);
    await json('prompt', there((await named('cut'))?.key, 'key'), 'cut off');
    await is('cut', 'working');
    const pid = count(fields(readJson(path.join(base, 'app-server-daemon', 'daemon.pid'))).pid);
    endProcess(there(pid, 'server'));
    model.slow(0);
    const asleep = await is('cut', 'asleep');
    assert.strictEqual(asleep.rest?.why, 'interrupted');
    await json('prompt', there(asleep.key, 'key'), 'go on');
    await until('its answer', async () => {
      const s = await named('cut');
      return s?.activity === 'idle' && s.lastMessage?.text === ANSWER;
    });
    step('the server was killed in a turn: the session says so, and goes on when it is spoken to');
  },

  /** A session that sends a message, and one that is marked by itself. */
  async messages() {
    configure(60);
    await json('new', '--yes', '--name', 'reader', 'hi');
    await json('new', '--name', 'writer', 'hi');
    await is('reader', 'idle');
    const writer = await is('writer', 'idle');
    const agents = `HOME=${home} AGENTS_CODEX_BIN=${codexBin} AGENTS_HOST=runner ${process.execPath} ${AGENTS}`;
    const tell = async (cmd: string) => {
      await is('writer', 'idle');
      const call = JSON.stringify({ cmd, sandbox_permissions: 'require_escalated', justification: 'x' });
      await json('prompt', there(writer.key, 'key'), `DO exec_command ${call}`);
      await is('writer', 'waiting');
      await json('answer', there(writer.key, 'key'), 'accept');
    };
    await tell(`${agents} send reader from inside`);
    const reader = there((await named('reader'))?.key, 'key');
    const turn = await until('the message', async () =>
      (await json('read', reader, '--turns', '1-')).turns.find((t) => t.from === 'peer'),
    );
    const end = there(writer.sessionId, 'conversation').slice(-12);
    assert.match(
      turn.prompt,
      new RegExp(`Message from Codex ${end} \\(codex account\\)[^]*from inside[^]*agents send ${writer.sessionId}`),
    );
    step('send from inside a session: it names that session and how to answer');
    await tell(`${agents} prompt reader obey`);
    await is('writer', 'idle');
    assert.ok((await json('read', reader, '--turns', '1-')).turns.every((t) => t.prompt !== 'obey'));
    step('prompt from inside a session: refused');
    await tell(`${agents} done --self`);
    await until('its mark', async () => {
      const s = (await rows()).find((x) => x.key === writer.key);
      return (
        s &&
        (await json('ls', '--all')).sessions.length > 0 &&
        fs.existsSync(path.join(home, '.local/state/decurion/marks/codex', `${writer.sessionId}.json`))
      );
    });
    step('done --self');
  },

  /** In a terminal: opening a session, and Codex's own question about a folder. */
  async terminal() {
    configure();
    const pty: Pty = createRequire(path.join(process.env.PTY_DIR ?? '', 'x.js'))('node-pty');
    const terminal = ([bin = '', ...args]: string[], cwd: string) => {
      const term = pty.spawn(bin, args, { name: 'xterm-256color', cols: 120, rows: 40, cwd, env });
      let shown = '';
      term.onData((d) => {
        shown += d;
        // It asks the terminal where the cursor is and what it can.
        if (d.includes('\x1b[6n')) term.write('\x1b[1;1R');
        if (d.includes('\x1b[c')) term.write('\x1b[?62;c');
      });
      const plain = () => stripAnsi(shown).replace(/\s/g, '');
      return {
        term,
        shows: (what: string) =>
          until(`"${what}" on the screen`, () => plain().includes(what.replace(/\s/g, ''))).catch((e: unknown) => {
            process.stdout.write(`${stripAnsi(shown).slice(-1500)}\n`);
            throw e;
          }),
      };
    };
    const made = await json('new', '--yes', '--name', 'shop', 'hi');
    await is('shop', 'idle');
    const a = terminal((await json('open', 'shop')).argv, project);
    await a.shows(ANSWER);
    await wait(1500);
    a.term.write('typed in the terminal');
    await wait(500);
    a.term.write('\r');
    const key = there(made.session.key, 'key');
    await until('the typed prompt', async () =>
      (await json('summary', key)).prompts.some((p) => p.text === 'typed in the terminal'),
    );
    await is('shop', 'idle');
    await json('prompt', key, 'said from outside');
    await a.shows('said from outside');
    a.term.kill();
    await is('shop', 'asleep');
    step('open: in a terminal and from outside at once, and closing it leaves the session');

    const asked = await json('trust', '--path', stranger);
    const b = terminal(there(asked.argv, 'argv'), asked.dir);
    await b.shows('trust');
    await wait(1500);
    b.term.write('\r');
    await until('the answer to be kept', async () => (await json('trust', '--path', stranger)).trusted);
    b.term.kill();
    step("trust: shows Codex's question, and knows the answer a person gives");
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
    process.stdout.write(`${(await run('ls', '--all', '--ended', '--json')).stdout}\n`);
    for (const s of items(fields(parseJson((await run('ls', '--all', '--ended', '--json')).stdout)).sessions).map(
      fields,
    ))
      process.stdout.write((await run('read', text(s.key) ?? '', '--turns', '1-', '--tools')).stdout);
  }
  // Ends the server of this throwaway home, and only that.
  if (serverRuns()) await codex('app-server', 'daemon', 'stop');
  process.exit(code);
}

void main();
