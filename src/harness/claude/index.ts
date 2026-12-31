/**
 * Claude Code as a harness. All that is known of it is in this folder: its commands and flags, the files it
 * keeps and what is in them, and how a session takes a message. DESIGN.md says which parts of that
 * Claude Code documents.
 */

import { samePath } from '../../util/files.ts';
import type { Harness, Machine, Memory, Sessions } from '../contract.ts';
import type { Dormant, Found, Root, Self } from '../types.ts';
import { accountArgv, defaultDir, FOLDER_VAR, makeRoot, trusted } from './accounts.ts';
import { idOf, message, start, stopLater, take, wake } from './act.ts';
import { agentViewArgs, attachArgs, screen, stopBackground } from './control.ts';
import { addressOf, permissionClass, selfOf, selfSessionId } from './inbox.ts';
import { lifecycle, liveIds, safeLifecycle } from './lifecycle.ts';
import { endedRow, listRoot } from './list.ts';
import { loginCommand, MIN_CLAUDE, NAME, NETWORK_NAME, programVersion, requireProgram, signedIn } from './program.ts';
import { revive } from './revive.ts';
import { jobIds, jobState, registry } from './sessions.ts';
import { classify } from './supervisor.ts';
import { lastMessage, lastPermissionMode, subagents, transcriptFile } from './transcripts.ts';
import { scanTurns } from './turns.ts';

const NO_SCAN = { turns: 0, customTitle: null, aiTitle: null, openCall: null, file: null };

/** The transcript of a session, as its list entry and its job tell of it. */
function fileOf(root: Root, s: Found): string | null {
  return transcriptFile(root, s, s.kind === 'background' ? jobState(root, s.id) : null);
}

/** The sessions of an account. Nothing has to be opened for it: each call runs a command or reads a file. */
function sessionsOf(h: Machine, root: Root, memory: Memory): Sessions {
  return {
    list: (more) => listRoot(h, root, memory, more),
    ended: (conversation) => {
      const file = transcriptFile(root, { sessionId: conversation }, null);
      return file ? endedRow(root, conversation, file) : null;
    },
    read: (s, asked, onTurn) => {
      const file = fileOf(root, s);
      return file ? scanTurns(file, asked, onTurn) : NO_SCAN;
    },
    lastMessage: (s) => lastMessage(fileOf(root, s)),
    subagents: (s) => subagents(fileOf(root, s), s, registry(root).find((e) => e.pid === s.pid)?.startedAt ?? null),
    start: (dir, asked) => start(h, root, memory, dir, asked),
    message: (s, m, asked) => message(h, root, s, m, asked),
    attach: (s) => accountArgv(root, h.platform, [h.programs.claude, ...attachArgs(idOf(s))]),
    stop: (s) => stopBackground(h, root, idOf(s)),
    stopLater: (id, asked) => stopLater(h, root, id, asked),
    wake: (s, asked) => wake(h, root, memory, s, asked),
    take: (s, asked) => take(h, root, memory, s, asked),
    screen: (s, lines) => (s.id ? screen(h, root, s.id, lines) : null),
    running: () =>
      registry(root)
        .filter((e) => h.isLive(e.pid))
        .map((e) => ({ id: e.background ? e.id : null, sessionId: e.sessionId, name: e.name })),
    dormant: () => dormant(h, root, memory),
    remember: () => Object.keys(lifecycle(h, root, { save: true }).sessions).length,
    revive: (before, asked) => revive(h, root, memory, before, asked),
    close: () => {},
  };
}

/** Its sleeping sessions from the job folders and the supervisor's record, without a call of `claude`. */
function dormant(h: Machine, root: Root, memory: Memory): Dormant[] {
  const live = liveIds(h, root);
  const events = safeLifecycle(h, root).sessions;
  return jobIds(root).flatMap((id) => {
    const st = jobState(root, id);
    if (!st || live.has(id) || (st.sessionId && live.has(st.sessionId))) return [];
    const c = classify(
      { kind: 'background', running: false, state: st.state },
      { ev: events[id], st, mark: memory.mark(id) },
    );
    return [{ ...c, id, sessionId: st.resumes ?? st.sessionId, name: st.name, cwd: st.cwd }];
  });
}

/** The session a command runs in: its registry entry names it, its inbox and its permission mode. */
function self(h: Machine, own: readonly Root[]): Self | null {
  const me = selfOf(h.env, h.home);
  const root = me && own.find((r) => samePath(r.dir, me.configDir));
  const reg = root && registry(root).find((e) => e.pid === me.pid);
  if (!reg) return null;
  const ref = reg.name || reg.id || (reg.sessionId ?? '').slice(0, 8) || String(me.pid);
  return {
    harness: 'claude',
    account: root.account,
    name: reg.name || ref,
    ref,
    address: addressOf(reg.socket || me.socket),
    mode: permissionClass(lastPermissionMode(transcriptFile(root, reg, null))),
  };
}

export const claude: Harness = {
  id: 'claude',
  name: NAME,
  preview: null,
  minimum: MIN_CLAUDE,
  site: NETWORK_NAME,
  folderVar: FOLDER_VAR,
  version: programVersion,
  require: requireProgram,
  usualDir: defaultDir,
  account: makeRoot,
  signedIn,
  signIn: (h, root) => loginCommand(root, h.platform),
  trusted,
  askTrust: (h, root) => accountArgv(root, h.platform, [h.programs.claude]),
  view: (h, root, { remoteControl }) =>
    accountArgv(root, h.platform, [h.programs.claude, ...agentViewArgs(remoteControl)]),
  selfId: selfSessionId,
  self,
  ownWay: (name) => `Claude's own SendMessage tool reaches it too (to: "${name}")`,
  open: (h, root, memory) => sessionsOf(h, root, memory),
};
