/**
 * Codex as a harness. Its `app-server` keeps the conversations, and one that a person's programs share does
 * what Claude Code's supervisor does: sessions live in it, and any program of the same user may join one,
 * speak in it and answer its questions. All that is known of it is in this folder.
 */

import path from 'node:path';

import { Failure, usage } from '../../util/errors.ts';
import { isDir, readJson, writeJsonAtomic } from '../../util/files.ts';
import { errorText, fields, items, text, tryJson, type Fields } from '../../util/unknown.ts';
import type { Harness, Machine, Memory, Sessions } from '../contract.ts';
import type { Found, Message, Root, Said, Scan, Start, Started, Turn } from '../types.ts';
import { answerable, answerTo, askId, askOf } from './asks.ts';
import { connect, type Client } from './client.ts';
import {
  account,
  argvOf,
  envOf,
  FOLDER_VAR,
  MIN_CODEX,
  NAME,
  NETWORK_NAME,
  PREVIEW,
  requireProgram,
  run,
  signIn,
  usualDir,
  version,
} from './program.ts';
import { foundOf, openThreads, type Place } from './threads.ts';
import { trusted } from './trust.ts';
import { createTurns } from './turns.ts';
import { overProgram, overSocket } from './wire.ts';

const PAGE = 100; // threads or turns in one answer
const MOST = 2000; // conversations that --ended looks through
const KINDS = ['cli', 'vscode', 'exec', 'appServer', 'unknown']; // of threads that are sessions, and no subagents of one
const REPLAY_MS = 300; // after joining a session, what it asks is asked again
const SELF_VAR = 'CODEX_THREAD_ID';

/** What a person has to know before Codex sets up its shared server for the first time. */
const SETTING_UP = `refused, once: a Codex session that outlives this command needs the server that all Codex programs share, and it is not set up yet. Setting it up copies Codex into its folder, about 420 MB. The server then keeps running, at about 100 MB of memory, and may update itself. A plain "codex" in a terminal does the same. To agree, add --yes to agents new, or run: codex app-server daemon start`;

/** Whether the shared server was set up on an account, by us or by Codex itself. */
function isSetUp(root: Root): boolean {
  return isDir(path.join(root.dir, 'packages', 'app-server-daemon')) || isDir(path.join(root.dir, 'app-server-daemon'));
}

function sessionsOf(h: Machine, root: Root, memory: Memory): Sessions {
  const usualSocket = path.join(root.dir, 'app-server-control', 'app-server-control.sock');
  const state: { shared: Client | null; own: Client | null } = { shared: null, own: null };
  const connectTo = (socket: string) => connect((ear) => overSocket(socket, ear));

  /** The shared server when it runs. Never starts it. */
  async function running(): Promise<Client | null> {
    try {
      return (state.shared ??= await connectTo(usualSocket));
    } catch {
      return null;
    }
  }

  /** Somebody to look things up with: the shared server, or one of our own that ends with this command. */
  async function looking(): Promise<Client> {
    const shared = await running();
    if (shared) return shared;
    return (state.own ??= await connect((ear) => overProgram(h.programs.codex, ['app-server'], envOf(h, root), ear)));
  }

  /** The shared server, started when it does not run. Only for what a person asked to be done. */
  async function acting(agreed = false): Promise<Client> {
    const shared = await running();
    if (shared) return shared;
    if (!agreed && !isSetUp(root)) throw new Failure(SETTING_UP, 'refused');
    const said = fields(
      tryJson(run(h, root, ['app-server', 'daemon', 'start'], { timeout: 120000 }).trim().split('\n')[0] ?? ''),
    );
    return (state.shared = await connectTo(text(said.socketPath) ?? usualSocket));
  }

  const startedFile = h.recordFile('codex-started', root.account);
  const startedIds = () => items(fields(readJson(startedFile)).threads).flatMap((id) => text(id) ?? []);
  /** Remember a conversation as one of ours, so that a list has it while it sleeps. */
  function remember(id: string): void {
    writeJsonAtomic(startedFile, { threads: [id, ...startedIds().filter((x) => x !== id)].slice(0, PAGE) });
  }

  /** The threads of a page or of all pages, as Codex tells of them. */
  async function threads(client: Client, which: object, most = PAGE): Promise<Fields[]> {
    const all: Fields[] = [];
    let cursor: string | null = null;
    do {
      const asked = { limit: PAGE, sourceKinds: KINDS, modelProviders: [], sortKey: 'updated_at', cursor, ...which };
      const page = await client.ask('thread/list', asked);
      all.push(...items(page.data).map(fields));
      cursor = text(page.nextCursor);
    } while (cursor && all.length < most);
    return all;
  }

  /** The last turns of a conversation, the latest first. */
  async function lastTurns(client: Client, id: string, limit = 1): Promise<Fields[]> {
    const asked = { threadId: id, limit, sortDirection: 'desc', itemsView: 'full' };
    return items((await client.ask('thread/turns/list', asked)).data).map(fields);
  }

  async function join(client: Client, id: string): Promise<void> {
    await client.ask('thread/resume', { threadId: id, excludeTurns: true });
  }

  async function sessionOf(
    client: Client,
    thread: Fields,
    shared: boolean,
    open: ReadonlySet<string>,
    listed: boolean,
  ): Promise<Found> {
    const id = text(thread.id) ?? '';
    const status = fields(thread.status);
    const loaded = shared && status.type !== 'notLoaded';
    const place: Place = loaded ? 'server' : open.has(id) ? 'elsewhere' : 'nowhere';
    if (loaded && items(status.activeFlags).length) {
      await join(client, id);
      await new Promise((resolve) => setTimeout(resolve, REPLAY_MS));
    }
    const [pending] = loaded ? client.pending(id) : [];
    const [last] = place === 'nowhere' ? await lastTurns(client, id) : [];
    return foundOf(root, thread, {
      place,
      listed,
      lastTurn: text(last?.status),
      ask: pending ? askOf(pending) : null,
      answers: pending !== undefined && answerable(pending),
      mark: memory.mark(id),
    });
  }

  const idOf = (s: Found): string => {
    if (s.sessionId === null) throw new Failure('it has no conversation', 'refused');
    return s.sessionId;
  };

  /** Say something in a session, which starts a turn or joins the one under way. A sleeping one wakes for it. */
  async function say(s: Found, what: object): Promise<void> {
    const client = await acting();
    const id = idOf(s);
    await join(client, id);
    await client.ask('turn/start', { threadId: id, ...what });
    remember(id);
  }

  async function interrupt(s: Found): Promise<void> {
    const client = await acting();
    const [turn] = await lastTurns(client, idOf(s));
    if (turn?.status !== 'inProgress') return;
    await join(client, idOf(s));
    await client.ask('turn/interrupt', { threadId: idOf(s), turnId: turn.id });
  }

  return {
    list: async ({ ended = false, lastMessage: withLast = false, subagents = false }) => {
      const shared = await running();
      const open = openThreads(root, h.platform);
      const loaded = shared ? items((await shared.ask('thread/loaded/list')).data).flatMap((id) => text(id) ?? []) : [];
      const ids = [...new Set([...loaded, ...open, ...startedIds()])];
      const isListed = new Set(ids);
      // Nothing to look up means no server has to be started for it either.
      if (!ids.length && !ended) return [];
      const client = await looking();
      const found: Fields[] = [];
      if (ended) found.push(...(await threads(client, {}, MOST)));
      else
        for (let i = 0; i < ids.length; i += PAGE)
          found.push(...(await threads(client, { includedThreadIds: ids.slice(i, i + PAGE) })));
      const rows: Found[] = [];
      for (const thread of found) {
        const row = await sessionOf(client, thread, shared !== null, open, isListed.has(text(thread.id) ?? ''));
        if (withLast) row.lastMessage = await lastMessage(client, row);
        if (subagents) row.subagents = [];
        rows.push(row);
      }
      return rows;
    },
    ended: async (conversation) => {
      const client = await looking();
      const [thread] = await threads(client, { includedThreadIds: [conversation] });
      if (!thread) return null;
      return sessionOf(client, thread, (await running()) !== null, openThreads(root, h.platform), false);
    },
    read: async (s, asked, onTurn) => read(await looking(), s, asked, onTurn),
    lastMessage: async (s) => lastMessage(await looking(), s),
    subagents: () => [],

    start: async (dir, asked) => begin(await acting(checkStart(asked)), dir, asked),
    message: async (s, m) => {
      await say(s, {
        input: [],
        toolOutput: { name: 'message', namespace: null, output: wordsOf(m), kind: 'delegation' },
      });
      return { seen: true, notes: [] }; // Codex takes it into the conversation before it answers
    },
    prompt: (s, words) => say(s, { input: [{ type: 'text', text: words }] }),
    answer: async (s, ask, given) => {
      const client = await acting();
      await join(client, idOf(s));
      await new Promise((resolve) => setTimeout(resolve, REPLAY_MS));
      const pending = client.pending(idOf(s)).find((p) => askId(p) === ask);
      if (!pending) throw new Failure('that question is not open any more', 'refused');
      if (!answerable(pending)) throw new Failure('that can only be answered in its terminal', 'refused');
      client.answer(pending, answerTo(pending, given));
      // The connection has to stand until the server has it.
      await client.ask('thread/loaded/list');
    },
    interrupt,
    attach: (s) => argvOf(h, root, ['resume', idOf(s)]),
    // Nothing of it keeps running: the server lets go of a session that nobody follows after a minute.
    stop: async (s) => {
      try {
        await interrupt(s);
        return null;
      } catch (e) {
        return errorText(e);
      }
    },
    wake: async (s) => {
      const client = await acting();
      const id = idOf(s);
      await join(client, id);
      remember(id);
      const [thread] = await threads(client, { includedThreadIds: [id] });
      const session = thread ? await sessionOf(client, thread, true, new Set(), true) : s;
      const note = 'Codex lets go of a session again after a minute in which nobody says anything';
      return { session, link: null, oldLink: null, notes: [note] };
    },
    running: async () => {
      const shared = await running();
      const ids = shared ? items((await shared.ask('thread/loaded/list')).data).flatMap((id) => text(id) ?? []) : [];
      return ids.map((sessionId) => ({ id: null, sessionId, name: null }));
    },
    close: () => {
      state.shared?.close();
      state.own?.close();
    },
  };

  /** Refuse what Codex has no way to do, and give whether the person agreed to its server. */
  function checkStart({ prompt, worktree, agreed }: Start): boolean {
    if (!prompt) throw usage('Codex keeps no session in which nothing was said; give it a first prompt');
    if (worktree)
      throw usage('a Codex session cannot be started in a new worktree from here; make one, and give --path');
    return agreed ?? false;
  }

  async function begin(client: Client, cwd: string, { prompt, name, model, effort }: Start): Promise<Started> {
    const { thread } = await client.ask('thread/start', { cwd, ...(model ? { model } : {}) });
    const id = text(fields(thread).id);
    if (id === null) throw new Failure('Codex started a session and did not say which');
    if (name) await client.ask('thread/name/set', { threadId: id, name });
    await client.ask('turn/start', {
      threadId: id,
      input: [{ type: 'text', text: prompt }],
      ...(effort ? { effort } : {}),
    });
    const first = !startedIds().length;
    remember(id);
    const [listed] = await threads(client, { includedThreadIds: [id] });
    const session = await sessionOf(client, listed ?? fields(thread), true, new Set(), true);
    return {
      session: { ...session, name: session.name ?? name ?? null },
      notes: first ? [`Codex is a ${PREVIEW}`] : [],
    };
  }

  async function read(
    client: Client,
    s: Found,
    asked: { tools: boolean },
    onTurn: (turn: Turn) => void,
  ): Promise<Scan> {
    const threadId = idOf(s);
    const [thread] = await threads(client, { includedThreadIds: [threadId] });
    const turns = createTurns(asked, onTurn);
    let cursor: string | null = null;
    do {
      const page = await client.ask('thread/turns/list', {
        threadId,
        cursor,
        limit: PAGE,
        sortDirection: 'asc',
        itemsView: 'full',
      });
      for (const turn of items(page.data).map(fields)) turns.add(turn);
      cursor = text(page.nextCursor);
    } while (cursor);
    return { ...turns.end(), customTitle: text(thread?.name), aiTitle: null, file: text(thread?.path) };
  }

  async function lastMessage(client: Client, s: Found): Promise<Said | null> {
    const last: { said: Said | null } = { said: null };
    const turns = createTurns({ tools: false }, ({ at, items: said }) => {
      const words = said.findLast((i) => i.type === 'text');
      if (words) last.said = { at: words.at ?? at, text: words.text };
    });
    // The turn under way may have said nothing yet.
    for (const turn of (await lastTurns(client, idOf(s), 5)).reverse()) turns.add(turn);
    turns.end();
    return last.said;
  }
}

/** A message in words. Codex keeps it apart from what a person says, whatever is in it. */
function wordsOf({ text: words, note, from }: Message): string {
  return `Message from ${from.name}:\n\n${words}${note ? `\n\n${note}` : ''}`;
}

export const codex: Harness = {
  id: 'codex',
  name: NAME,
  preview: PREVIEW,
  minimum: MIN_CODEX,
  site: NETWORK_NAME,
  folderVar: FOLDER_VAR,
  version,
  require: requireProgram,
  usualDir,
  account,
  signedIn: async (h, root) => {
    const client = await connect((ear) => overProgram(h.programs.codex, ['app-server'], envOf(h, root), ear));
    try {
      const { account: who, requiresOpenaiAuth } = await client.ask('account/read');
      return (who !== null && who !== undefined) || requiresOpenaiAuth === false;
    } finally {
      client.close();
    }
  },
  signIn,
  trusted,
  askTrust: (h, root) => argvOf(h, root, []),
  view: (h, root) => argvOf(h, root, ['agents']),
  selfId: (env) => env[SELF_VAR] || null,
  self: (h, own) => {
    const id = h.env[SELF_VAR];
    const dir = h.env[FOLDER_VAR] ? path.resolve(h.env[FOLDER_VAR]) : usualDir(h);
    const root = own.find((r) => r.dir === dir);
    if (!id || !root) return null;
    return {
      harness: 'codex',
      account: root.account,
      name: `Codex ${id.slice(-12)}`,
      ref: id,
      address: null,
      mode: null,
    };
  },
  open: (h, root, memory) => sessionsOf(h, root, memory),
};
