'use strict';

/**
 * Checks `agents` against the real Claude Code, in a throwaway home folder, with no account: its
 * API is ci/stand-in-api.js and its token is made up. `node ci/real-claude.js <part>`, where a part
 * is one of the names at the end. `terminal` needs node-pty, from the folder PTY_DIR names.
 */

const assert = require('node:assert');
const cp = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { configPath } = require('../lib/host/config');
const { context } = require('../lib/host/context');
const { stripAnsi } = require('../lib/util/text');
const { endProcess } = require('./end-process');
const { ANSWER, start } = require('./stand-in-api');

const WINDOWS = process.platform === 'win32';
const AGENTS = path.join(__dirname, '..', 'agents.js');
const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agents-real-')));
const project = path.join(home, 'code', 'my shop_1');
const base = path.join(home, '.claude');
const slashed = (p) => p.split(path.sep).join('/');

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

const wait = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });
const step = (text) => process.stdout.write(`${text}\n`);

/** Run agents without blocking, since the stand-in API answers from this process. */
function run(...argv) {
  return new Promise((resolve) => {
    cp.execFile(process.execPath, [AGENTS, ...argv], { cwd: project, env, encoding: 'utf8' }, (e, stdout, stderr) =>
      resolve({ code: e ? e.code : 0, stdout, stderr }),
    );
  });
}

async function json(command, ...argv) {
  const r = await run(command, '--json', ...argv);
  assert.strictEqual(r.code, 0, `agents ${command}: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
}

async function refused(code, command, ...argv) {
  const r = await run(command, '--json', ...argv);
  assert.strictEqual(JSON.parse(r.stdout).code, code, r.stdout);
  return JSON.parse(r.stdout);
}

/** Ask until the answer is there. */
async function until(what, ask, seconds = 45) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) {
    const answer = await ask();
    if (answer) return answer;
  }
  throw new Error(`waited ${seconds} seconds for ${what}`);
}

const named = async (name) => (await json('ls', '--all', '--last-message')).sessions.find((s) => s.name === name);
const answered = (name) =>
  until(`${name} to answer`, async () => {
    const s = await named(name);
    return s && s.running && s.status === 'idle' && s.lastMessage && s.lastMessage.text === ANSWER && s;
  });

/** End the supervisor and its sessions at once, as when the machine goes down. */
async function goDown(name) {
  const roster = JSON.parse(fs.readFileSync(path.join(base, 'daemon', 'roster.json'), 'utf8'));
  // A session whose process has just gone has no number any more.
  const pids = [roster.supervisorPid, ...Object.values(roster.workers).map((w) => w.pid), (await named(name)).pid];
  for (const pid of new Set(pids.filter((p) => p !== null && p !== undefined))) endProcess(pid);
  await until('everything to be gone', async () => !(await named(name)).running);
}

async function signIn() {
  const server = await start();
  const api = {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
    ANTHROPIC_AUTH_TOKEN: 'not-a-real-token',
  };
  Object.assign(env, api);
  // In the settings too: a restarted session takes the address of its API only from there.
  fs.writeFileSync(
    path.join(base, 'settings.json'),
    JSON.stringify({
      env: api,
      skipDangerousModePermissionPrompt: true,
      permissions: { defaultMode: 'default', allow: ['Bash'] },
    }),
  );
}

const PARTS = {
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
    assert.deepStrictEqual([talk.prompts[0].text, talk.lastMessage.text], [prompt, ANSWER]);
    step('new, ls, summary: a prompt full of shell characters arrives as it was written');
    assert.strictEqual((await json('search', 'shop', 'second', 'line')).total, 1);
    assert.match((await json('peek', 'shop')).screen, /Claude Code/);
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
    const tell = async (name, command) =>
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
    const claude = (await json('open', 'reader')).argv.find((w) => /claude(\.exe)?$/.test(w));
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
    const claude = context({ env, home, config: {} }).program;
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
    fs.rmSync((await json('summary', 'gone')).transcript);
    const rows = async () => (await json('ls', '--all', '--last-message')).sessions;
    await until(
      'every answer',
      async () => (await rows()).filter((s) => s.kind === 'interactive' && s.lastMessage).length === 4,
    );
    const sessions = await rows();
    assert.strictEqual(new Set(sessions.map((s) => s.key)).size, 9);
    const abilities = (s) =>
      Object.keys(s.can)
        .filter((k) => s.can[k])
        .join(' ');
    assert.deepStrictEqual(
      Object.fromEntries(sessions.map((s) => [s.origin === 'background' ? s.name : s.origin, abilities(s)])),
      {
        script: 'read message',
        desktop: 'read message',
        editor: 'read message',
        unknown: 'read message',
        running: 'read message prompt answer attach stop',
        asleep: 'read prompt answer attach wake',
        silent: 'prompt answer attach wake',
        gone: '',
        shell: '',
      },
    );
    step(
      'origin and can: a script, an app, an editor, a script that a session of the app runs, and five background sessions',
    );
    for (const s of sessions) {
      const did = async (...argv) => JSON.parse((await run(argv[0], '--json', ...argv.slice(1))).stdout);
      const what = `${s.origin} ${s.name}`;
      assert.strictEqual((await did('search', s.key, 'hello')).total > 0, s.can.read, `read ${what}`);
      assert.strictEqual(
        (await did('send', s.key, '--verify', 'are you there')).seen === true,
        s.can.message,
        `message ${what}`,
      );
      assert.strictEqual((await did('open', s.key)).ok, s.can.attach, `attach ${what}`);
      assert.strictEqual((await did('stop', s.key)).stopped === true, s.can.stop, `stop ${what}`);
      const woken = await did('wake', s.key);
      // The one that ran has just been stopped, so it can be woken now.
      assert.strictEqual(
        woken.woken === true && woken.sameSession,
        s.can.wake || s.can.stop,
        `wake ${what}: ${woken.error}`,
      );
    }
    step('each ability did what it said, by key, and what was not on offer was refused');

    const desktop = sessions.find((s) => s.origin === 'desktop');
    for (const p of processes) p.stdin.end();
    await until('them to end', async () => (await rows()).every((s) => s.kind === 'background'));
    const ended = (await json('ls', '--ended')).sessions.filter((s) => s.found);
    assert.deepStrictEqual(ended.map((s) => s.origin).sort(), ['desktop', 'editor', 'script', 'unknown']);
    assert.deepStrictEqual(
      [ended.find((s) => s.origin === 'desktop').key, (await json('summary', desktop.key)).prompts[0].text],
      [desktop.key, 'hello from the desktop'],
    );
    step('ls --ended: they are found again under the same key, and can be read');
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
    assert.strictEqual((await json('snapshot')).count, 1);
    await goDown('ran');
    const { plan } = await json('boot');
    assert.deepStrictEqual(
      plan.map((p) => [p.name, p.result]),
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
    const domain = `gui/${process.getuid()}`;
    const launchctl = (...args) => cp.spawnSync('launchctl', args, { encoding: 'utf8' });
    await json('new', '--name', 'ran', 'hi');
    await answered('ran');
    const { dir, files } = await json('service', 'install');
    const [boot, snapshot] = Object.keys(files).map((f) => path.basename(f, '.plist'));
    for (const f of Object.keys(files)) cp.execFileSync('plutil', ['-lint', path.join(dir, f)]);
    assert.deepStrictEqual(
      (await json('service', 'status')).units.map((u) => u.enabled),
      [true, true],
    );
    assert.strictEqual(launchctl('print', `${domain}/${boot}`).status === 0, false, 'boot waits for a login');
    launchctl('kickstart', `${domain}/${snapshot}`);
    const saved = await until(
      'a snapshot',
      () =>
        fs.existsSync(path.join(home, 'state', 'running.json')) &&
        JSON.parse(fs.readFileSync(path.join(home, 'state', 'running.json'), 'utf8')),
    );
    assert.deepStrictEqual(
      Object.values(saved.roots)
        .flat()
        .map((s) => s.name),
      ['ran'],
    );
    step('service install: launchd takes both files and runs the snapshot');

    await goDown('ran');
    const r = launchctl('bootstrap', domain, path.join(dir, `${boot}.plist`));
    assert.strictEqual(r.status, 0, r.stderr);
    await until('the session to be back', async () => (await named('ran')).running);
    await until('boot to end', () => /state = not running/.test(launchctl('print', `${domain}/${boot}`).stdout));
    await wait(5000);
    assert.strictEqual((await named('ran')).running, true);
    step('loaded as at a login, boot brings the session back, and it outlives the job');

    await json('service', 'uninstall');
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

  /** The argv of open and trust in a terminal another program provides. */
  async terminal() {
    await signIn();
    const pty = createRequire(path.join(process.env.PTY_DIR, 'x.js'))('node-pty');
    const terminal = (argv, cwd) => {
      const term = pty.spawn(argv[0], argv.slice(1), { name: 'xterm-256color', cols: 120, rows: 40, cwd, env });
      let text = '';
      term.onData((d) => {
        text += d;
      });
      screen = () => stripAnsi(text);
      // Words on the screen are placed by moving the cursor, not by spaces.
      return {
        term,
        shows: (what) =>
          until(`"${what}" on the screen`, () => stripAnsi(text).replace(/\s/g, '').includes(what.replace(/\s/g, ''))),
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

    await json('stop', 'shop');
    await until('shop to end', async () => !(await named('shop')).running);
    const { sessionId } = await named('shop');
    const claude = context({ env, home, config: {} }).program;
    const d = terminal([claude, '--resume', sessionId], project);
    const both = await until('the conversation in a terminal', async () => {
      const found = (await json('ls')).sessions.filter((s) => s.sessionId === sessionId);
      return found.length === 2 && found;
    });
    const [held, holder] = ['background', 'terminal'].map((o) => both.find((s) => s.origin === o));
    assert.deepStrictEqual([held.heldElsewhere, holder.key], [true, `${held.key}+${holder.pid}`]);
    assert.deepStrictEqual(
      [held.can.message, held.can.attach, held.can.wake, holder.can.message, holder.can.attach],
      [false, false, false, true, false],
    );
    for (const verb of ['open', 'wake']) await refused('refused', verb, held.key);
    const e = terminal([claude, 'attach', held.id], project);
    await e.shows('running in another terminal');
    d.term.kill();
    step(
      'a terminal: listed as one, and the background session whose conversation it holds is not on offer, which Claude Code refuses too',
    );

    const other = path.join(home, 'code', 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    const asked = await json('trust', '--path', other);
    const c = terminal(asked.argv, asked.dir);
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
  const part = PARTS[process.argv[2]];
  if (!part) throw new Error(`give a part: ${Object.keys(PARTS).join(', ')}`);
  let code = 0;
  try {
    await part();
  } catch (e) {
    code = 1;
    process.stdout.write(`FAILED: ${e.stack}\n`);
    for (const s of JSON.parse((await run('ls', '--all', '--json')).stdout).sessions || []) {
      process.stdout.write(
        `${JSON.stringify(s)}\n${(await run('read', s.key || s.id, '--turns', '1-', '--tools')).stdout}\n`,
      );
    }
    process.stdout.write(`${screen()}\n`);
    const log = path.join(base, 'daemon.log');
    if (fs.existsSync(log)) process.stdout.write(fs.readFileSync(log, 'utf8'));
  }
  // Ends the background services of this throwaway home, and only those.
  const { program } = context({ env, home, config: {} });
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

main();
