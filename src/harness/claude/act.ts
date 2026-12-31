/** Starting, stopping, waking and messaging a session. */

import { setTimeout } from 'node:timers/promises';

import { Failure } from '../../util/errors.ts';
import { errorText } from '../../util/unknown.ts';
import { abilities, elsewhere } from '../can.ts';
import type { Machine, Memory, Stopped } from '../contract.ts';
import type { Delivered, Found, Message, Root, Start, Started, Taken, Woken } from '../types.ts';
import { rootEnv } from './accounts.ts';
import {
  RC_LINK_WAIT_MS,
  removeBackground,
  respawnArgv,
  SESSION_ID_WAIT_MS,
  startBackground,
  stopBackground,
} from './control.ts';
import { deliver, frameOf, inboxProblem, NotRead, selfSocket } from './inbox.ts';
import { listRoot, newRow, takesMessages } from './list.ts';
import { lastLine, requireLogin } from './program.ts';
import { renameHint } from './revive.ts';
import { jobIds, jobState, registry } from './sessions.ts';
import { hasMessage, lastPermissionMode, transcriptFile } from './transcripts.ts';

const VERIFY_WAIT_MS = 10000; // how long to look for a message in the receiver's transcript

/** Start a background session, and wait a moment for it to say more of itself. */
export function start(h: Machine, root: Root, memory: Memory, dir: string, asked: Start): Started {
  const made = startBackground(h, root, dir, asked);
  if (made.untrusted) return made;
  const { id, idle } = made;
  const notes: string[] = [];
  if (idle) notes.push('no first prompt, so it waits idle; open it to give it one');
  const { session, connected } = begun(h, root, memory, dir, id, asked);
  if (!connected) notes.push(NOT_CONNECTED);
  // The list can lag a moment behind the start.
  if (!session.name || session.name === id) session.name = made.name || asked.name || id;
  return { session, notes };
}

const NOT_CONNECTED =
  'no Remote Control link yet; `agents ls` shows it once it connects. Remote Control needs a claude.ai subscription login';

/** A background session that began a moment ago, once it has said which conversation it is, or connected when that is asked for. */
function begun(
  h: Machine,
  root: Root,
  memory: Memory,
  dir: string,
  id: string,
  { remoteControl = false, waitMs }: Pick<Start, 'remoteControl' | 'waitMs'>,
): { session: Found; connected: boolean } {
  let sessionId: string | null = null;
  let link: string | null = null;
  const until = h.now() + (waitMs ?? (remoteControl ? RC_LINK_WAIT_MS : SESSION_ID_WAIT_MS));
  for (;;) {
    sessionId = jobState(root, id)?.sessionId ?? sessionId;
    const reg = registry(root).find((e) => e.id === id || (sessionId && e.sessionId === sessionId));
    sessionId = reg?.sessionId ?? sessionId;
    link = reg?.link ?? link;
    if ((remoteControl ? link : sessionId) || h.now() >= until) break;
    h.sleep(300);
  }
  const session = { ...(listedNow(h, root, memory, id) ?? newRow(root, id, dir)), ...(link ? { link } : {}) };
  session.sessionId ??= sessionId;
  return { session, connected: link !== null || !remoteControl };
}

/**
 * Go on with a conversation that ended as a background session, under the same id. It is resumed without a
 * prompt: when something else has it open after all, Claude Code starts an empty copy instead and only says
 * so in a note. The copy is taken back then, and nothing was written or sent.
 */
export function take(
  h: Machine,
  root: Root,
  memory: Memory,
  s: Found,
  { remoteControl }: { remoteControl: boolean },
): Taken {
  const { sessionId, cwd } = s;
  if (sessionId === null || cwd === null) throw new Failure('it has no conversation or no folder', 'refused');
  const open = () => registry(root).find((e) => e.sessionId === sessionId && h.isLiveNow(e.pid));
  const elsewhere = 'refused: its conversation is open in another process, and may be in only one';
  if (open()) throw new Failure(elsewhere, 'refused');
  const before = new Set(jobIds(root));
  const made = startBackground(h, root, cwd, { name: s.name ?? undefined, remoteControl }, sessionId);
  if (made.untrusted) throw new Failure(`refused: ${cwd} is not trusted`, 'untrusted');
  const { session, connected } = begun(h, root, memory, cwd, made.id, { remoteControl });
  if (session.sessionId === null)
    throw new Failure(
      `it was started in the background as ${made.id}, which has not said yet whether it goes on with that conversation or with an empty copy; agents ls shows it. Do not take it again before that`,
    );
  if (session.sessionId !== sessionId) {
    // Only what was made just now, and is another conversation, is taken away again.
    if (!before.has(made.id)) removeBackground(h, root, made.id);
    throw new Failure(elsewhere, 'refused');
  }
  return { session, notes: connected ? [] : [NOT_CONNECTED] };
}

function listedNow(h: Machine, root: Root, memory: Memory, id: string): Found | null {
  try {
    return listRoot(h, root, memory).find((s) => s.id === id) ?? null;
  } catch {
    return null;
  }
}

/** The short id of a background session; what is asked of any other is refused before it comes here. */
export function idOf(s: Found): string {
  if (s.id === null) throw new Failure(`${s.name ?? s.sessionId} is not a background session`, 'refused');
  return s.id;
}

/**
 * Stop a session once its reply has finished: wait at least `minMs`, then until its registry entry says
 * idle with a status newer than the request, at most `maxMs`, then `claude stop`.
 */
export function stopLater(
  h: Machine,
  root: Root,
  id: string,
  { since, minMs, maxMs }: { since: number; minMs: number; maxMs: number },
): Stopped {
  const look = (): Stopped | null => {
    const now = h.now();
    const e = registry(root).find((x) => x.id === id && h.isLiveNow(x.pid));
    if (!e) return { stopped: false, why: 'it had already ended' };
    const idle = e.status === 'idle' && !(e.statusAt !== null && e.statusAt < since);
    if (!(now >= since + minMs && idle) && now < since + maxMs) return null;
    const error = stopBackground(h, root, id);
    return { stopped: !error, why: idle ? 'its reply finished' : 'it was still busy at the longest wait', error };
  };
  for (;;) {
    const result = look();
    if (result) return result;
    h.sleep(1000);
  }
}

/**
 * Wake a sleeping background session without attaching: `claude respawn <id>`, which keeps its
 * conversation and Remote Control link, then wait for the link as `start` does.
 */
export function wake(
  h: Machine,
  root: Root,
  memory: Memory,
  s: Found,
  { waitMs }: { waitMs?: number | undefined },
): Woken {
  const id = idOf(s);
  requireLogin(h, root);
  const before = jobState(root, id);
  const oldLink = before?.link ?? s.link;
  // The respawn names it from its job alone.
  const lostName = before?.name ? null : memory.name(id);
  const [bin, ...args] = respawnArgv(h, id);
  const r = h.exec(bin, args, { env: rootEnv(h, root), cwd: h.home, timeout: 90000 });
  if (r.code !== 0) throw new Failure(`claude respawn ${id} failed: ${lastLine(r)}`);
  const registered = () => registry(root).find((x) => x.id === id && h.isLiveNow(x.pid));
  let link: string | null = null;
  let sessionId: string | null = null;
  // One that never had a link only has to come back; one that had it gets time to reconnect.
  const until = h.now() + (waitMs ?? (oldLink ? RC_LINK_WAIT_MS : SESSION_ID_WAIT_MS));
  for (;;) {
    const e = registered();
    sessionId = e?.sessionId ?? sessionId;
    link = e?.link ?? link;
    // It can register under another id for a moment, before it takes up its conversation.
    const back = sessionId && (!s.sessionId || sessionId === s.sessionId);
    if ((back && (link || !oldLink)) || h.now() >= until) break;
    h.sleep(500);
  }
  const notes = !link && oldLink ? ['no Remote Control link yet; `agents ls` shows it once it connects'] : [];
  if (sessionId === null) notes.push('it has not come up yet; agents ls shows whether it runs');
  if (lostName) notes.push(renameHint(id, lostName));
  const session: Found = {
    ...s,
    running: true,
    status: 'idle',
    class: 'running',
    sleep: null,
    rest: null,
    since: new Date(h.now()).toISOString(),
    rc: link !== null,
    link: link ?? oldLink,
    sessionId: sessionId ?? s.sessionId,
    elsewhere: elsewhere(link),
    can: abilities({ ...s.can, message: takesMessages(h, root, registered() ?? null), stop: true, wake: false }),
  };
  return { session, link, oldLink, notes };
}

/**
 * Deliver a message to a live session on this host, as Claude Code's own SendMessage does: one JSON line
 * written to the socket that the session's registry entry names, then closed. With `verify`, waits a few
 * seconds for its id to show up in the session's transcript.
 */
export async function message(
  h: Machine,
  root: Root,
  s: Found,
  m: Message,
  { verify, waitMs = VERIFY_WAIT_MS }: { verify: boolean; waitMs?: number | undefined },
): Promise<Delivered> {
  const who = `${s.name ?? s.id ?? s.sessionId} (${root.account} account)`;
  const reg = registry(root).find((e) => e.pid === s.pid);
  const problem = inboxProblem(h, root, reg, selfSocket(h.env));
  if (problem || !reg) throw new Failure(`refused: ${who} ${problem}`, 'refused');
  try {
    await deliver(h, root, reg, frameOf(m));
  } catch (e) {
    if (e instanceof NotRead)
      throw new Failure(
        `${who} has the message and has not read it: its process hangs or was suspended. It may still read it, so look before you send it again`,
      );
    throw new Failure(`could not deliver to ${who} through ${reg.socket}: ${errorText(e)}`);
  }
  const transcript = () => transcriptFile(root, s, s.kind === 'background' ? jobState(root, s.id) : null);
  const held = lastPermissionMode(transcript()) === 'bypassPermissions' && m.from.mode !== 'bypass';
  return {
    seen: verify ? await seen(h, transcript, m.id, waitMs) : null,
    notes: held ? ['it runs in bypass mode, so Claude Code holds this message until someone approves it there'] : [],
  };
}

/** Whether a message shows up in a conversation before the time is over. */
async function seen(h: Machine, transcript: () => string | null, msgId: string, waitMs: number): Promise<boolean> {
  const until = h.now() + waitMs;
  for (;;) {
    if (hasMessage(transcript(), msgId)) return true;
    if (h.now() >= until) return false;
    await setTimeout(500);
  }
}
