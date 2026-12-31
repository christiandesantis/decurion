/** Everybody who follows the list of this machine: it is looked at once for all of them, and only while there is somebody. */

import type { Duplex } from 'node:stream';

import type { HostDeps } from '../host/context.ts';
import { handleAs } from '../host/index.ts';
import type { Answers } from '../host/protocol.ts';
import { updateFrom, type Update, type Watch } from './calls.ts';
import { withoutTalk } from './view.ts';

const EVERY_MS = 2000; // as `agents watch` looks at its own machine

type List = Answers['list'];

/** What one of them may see. */
interface Asked {
  accounts: readonly string[] | null;
  extra: Watch;
  reads: boolean;
}

interface Watcher extends Asked {
  last: List | null; // what it was told
  busy: boolean; // still taking that, so it gets the next state and not every one between
  say: (update: Update) => Promise<void>;
  fail: (why: unknown) => void;
}

function viewOf(list: List, { accounts, extra, reads }: Asked): List {
  const mine = (x: { account: string }) => accounts?.includes(x.account) ?? true;
  const sessions = list.sessions.filter(mine).map((s) => {
    const { lastMessage, subagents, ...row } = s;
    return {
      ...row,
      ...(extra.lastMessage ? { lastMessage: lastMessage ?? null } : {}),
      ...(extra.subagents ? { subagents: subagents ?? [] } : {}),
    };
  });
  const view = { ...list, roots: list.roots.filter(mine), errors: list.errors.filter(mine), sessions };
  return reads ? view : withoutTalk(view);
}

export interface Watchers {
  /** Tell one of them of every change, until its stream ends. */
  follow: (asked: Asked, say: (update: Update) => Promise<void>, stream: Duplex) => Promise<void>;
  close: () => void;
}

export function createWatchers(deps: HostDeps, every = EVERY_MS): Watchers {
  const watchers = new Set<Watcher>();
  let timer: NodeJS.Timeout | null = null;

  async function look(): Promise<void> {
    timer = null;
    if (!watchers.size) return;
    const wants = (key: keyof Watch) => [...watchers].some((w) => w.extra[key]);
    try {
      const list = await handleAs('list', { lastMessage: wants('lastMessage'), subagents: wants('subagents') }, deps);
      for (const watcher of watchers) void tell(watcher, list);
    } catch (e) {
      for (const { fail } of watchers) fail(e);
    }
    timer ??= setTimeout(() => void look(), every);
  }

  async function tell(watcher: Watcher, list: List): Promise<void> {
    if (watcher.busy) return;
    const view = viewOf(list, watcher);
    const update = updateFrom(watcher.last, view);
    if (!update) return;
    watcher.busy = true;
    watcher.last = view;
    try {
      await watcher.say(update);
    } catch (e) {
      watcher.fail(e);
    }
    watcher.busy = false;
  }

  return {
    follow: (asked, say, stream) =>
      new Promise((resolve, reject) => {
        const watcher: Watcher = { ...asked, last: null, busy: false, say, fail };
        const leave = () => {
          watchers.delete(watcher);
          resolve();
        };
        function fail(why: unknown) {
          watchers.delete(watcher);
          reject(why instanceof Error ? why : new Error(String(why)));
        }
        watchers.add(watcher);
        stream.once('close', leave);
        if (stream.destroyed) leave();
        else timer ??= setTimeout(() => void look(), 0);
      }),
    close: () => {
      if (timer) clearTimeout(timer);
      watchers.clear();
    },
  };
}
