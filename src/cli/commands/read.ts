/** Reading one session: summary, search, read, peek, and waiting for it. */

import { Failure, usage } from '../../util/errors.ts';
import { hostFlag } from '../../reach/index.ts';
import type { CommandLine } from '../args.ts';
import type { Deps } from '../deps.ts';
import { emit, pause } from '../output.ts';
import { findTarget, onTarget, wholeNumber } from '../target.ts';
import * as json from '../../output/json.ts';
import * as view from '../../output/text.ts';

export async function peek(parsed: CommandLine, deps: Deps): Promise<number> {
  const lines = wholeNumber(parsed.opts.lines, '--lines');
  if (lines === 0) throw usage('--lines takes a positive number');
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'peek', ...which, lines }), deps);
  emit(parsed.opts, view.peekView(r, { full: parsed.opts.full ?? false }), json.peekJson(r));
  return 0;
}

export async function summary(parsed: CommandLine, deps: Deps): Promise<number> {
  const prompts = wholeNumber(parsed.opts.prompts, '--prompts');
  const t = await findTarget(parsed.positional[0], parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'summary', ...which, prompts }), deps);
  emit(parsed.opts, view.summaryView(r, { full: parsed.opts.full ?? false }), json.summaryJson(r));
  return 0;
}

export async function search(parsed: CommandLine, deps: Deps): Promise<number> {
  const [name, ...words] = parsed.positional;
  const all = [...words, ...parsed.after];
  if (!name || !all.length) throw usage('agents search <name|id> <words...>');
  const limit = wholeNumber(parsed.opts.limit, '--limit');
  if (limit === 0) throw usage('--limit takes a positive number');
  const offset = wholeNumber(parsed.opts.offset, '--offset');
  const t = await findTarget(name, parsed.opts, deps);
  const r = await onTarget(
    t,
    (which) => ({ op: 'search', ...which, words: all, limit, offset, tools: parsed.opts.tools ?? false }),
    deps,
  );
  emit(parsed.opts, view.searchView(r), json.searchJson(r));
  return 0;
}

export async function read(parsed: CommandLine, deps: Deps): Promise<number> {
  const name = parsed.positional[0];
  const turns = parsed.opts.turns ?? parsed.positional[1];
  if (!name || turns === undefined) throw usage('agents read <name|id> --turns A-B (or one turn, or A- to the end)');
  const t = await findTarget(name, parsed.opts, deps);
  const r = await onTarget(t, (which) => ({ op: 'read', ...which, turns, tools: parsed.opts.tools ?? false }), deps);
  emit(parsed.opts, view.readView(r), json.readJson(r));
  return 0;
}

const HERE_MS = 2000; // between two looks at a session here
const ELSEWHERE_MS = 10000; // and on another host, where each is an ssh connection

/** `wait`: until the session works no more: it is idle, waits for a person, or sleeps. */
export async function wait(parsed: CommandLine, deps: Deps): Promise<number> {
  const { opts } = parsed;
  const seconds = opts.timeout === undefined ? Infinity : Number(opts.timeout);
  if (!(seconds > 0)) throw usage('--timeout takes a number of seconds above 0');
  const now = deps.now ?? Date.now;
  const until = now() + seconds * 1000;
  let t = await findTarget(parsed.positional[0], opts, deps);
  while (json.activityOf(t.session) === 'working') {
    if (now() >= until)
      throw new Failure(
        `${t.session.name || t.session.id} on ${t.host} still works after ${seconds} seconds`,
        'timeout',
      );
    await (deps.wait ?? pause)(Math.min(t.host === deps.here ? HERE_MS : ELSEWHERE_MS, until - now()));
    const r = await onTarget(t, (which) => ({ op: 'resolve', ...which }), deps);
    t = { ...t, session: r.session };
  }
  const r = {
    host: t.host,
    hostFlag: hostFlag(t.host, deps),
    session: t.session,
    activity: json.activityOf(t.session),
  };
  emit(opts, view.waitView(r), json.waitJson(r));
  return 0;
}
