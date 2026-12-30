/**
 * Its sessions: the list it gives, the file each running one keeps, the job of a background one,
 * and where a session comes from.
 */

import path from 'node:path';

import { Failure } from '../../util/errors.ts';
import { namesIn, readJson } from '../../util/files.ts';
import { toMs } from '../../util/text.ts';
import { count, fields, isFields, text, tryJson } from '../../util/unknown.ts';
import type { JobFields, JobState, Listed, Machine, Origin, Registered, RootRef } from '../types.ts';
import { lastLine, onRoot } from './program.ts';

// By the `entrypoint` of a process, whose values Claude Code documents for its telemetry. What a
// session of an app or an editor runs in its shell inherits the name.
const ORIGIN_OF: ReadonlyMap<string | null, Origin> = new Map([
  ['cli', 'terminal'],
  ['claude-desktop', 'desktop'],
  ['claude-desktop-3p', 'desktop'],
  ['local-agent', 'desktop'],
  ['claude-vscode', 'editor'],
  ['sdk-cli', 'script'],
  ['sdk-ts', 'script'],
  ['sdk-py', 'script'],
  ['remote', 'cloud'],
  ['remote_desktop', 'cloud'],
  ['remote_mobile', 'cloud'],
]);

/** Where a process comes from. `byApp` is a second sign that the desktop app itself drives it, without which its name is only inherited. */
export function originOf(entrypoint: string | null, byApp: boolean): Origin {
  const origin = ORIGIN_OF.get(entrypoint) ?? 'unknown';
  return origin === 'desktop' && !byApp ? 'unknown' : origin;
}

/**
 * An account's sessions as `claude agents --json --all` gives them. `--all` always, because
 * without it Claude Code leaves out a sleeping session whose state is `done`, which is the one
 * that claims it finished.
 */
export function listed(h: Machine, root: RootRef): Listed[] {
  const r = onRoot(h, root, ['agents', '--json', '--all'], { timeout: 30000 });
  if (r.code !== 0) throw new Failure(`claude agents --json failed on the ${root.account} account: ${lastLine(r)}`);
  const entries = tryJson(r.stdout);
  if (!Array.isArray(entries))
    throw new Failure(`claude agents --json printed something that is not JSON on the ${root.account} account`);
  return entries.filter(isFields).map((e) => ({
    pid: count(e['pid']),
    id: text(e['id']),
    sessionId: text(e['sessionId']),
    name: text(e['name']),
    kind: e['kind'] === 'background' ? 'background' : 'interactive',
    cwd: text(e['cwd']),
    status: text(e['status']),
    state: text(e['state']),
    waitingFor: text(e['waitingFor']),
    startedAt: count(e['startedAt']),
  }));
}

/**
 * The sessions with a process on an account, from the file each keeps while it runs. A file left
 * by one that crashed is among them, so check the pid.
 */
export function registry(root: RootRef): Registered[] {
  const dir = path.join(root.dir, 'sessions');
  const files = namesIn(dir).filter((f) => f.endsWith('.json'));
  return files.flatMap((f) => {
    const e = fields(readJson(path.join(dir, f)));
    const pid = count(e['pid']);
    if (pid === null) return [];
    const background = e['kind'] === 'bg';
    return [
      {
        pid,
        background,
        id: text(e['jobId']),
        sessionId: text(e['sessionId']),
        name: text(e['name']),
        cwd: text(e['cwd']),
        origin: background ? 'background' : originOf(text(e['entrypoint']), Boolean(e['hostSessionId'])),
        status: text(e['status']),
        statusAt: count(e['statusUpdatedAt']),
        startedAt: count(e['startedAt']),
        link: rcLink(text(e['bridgeSessionId'])),
        socket: text(e['messagingSocketPath']),
        protocol: count(e['peerProtocol']),
      },
    ];
  });
}

/** The claude.ai address of a Remote Control session id. */
function rcLink(bridgeId: string | null): string | null {
  return bridgeId ? `https://claude.ai/code/${bridgeId.replace(/^cse_/, 'session_')}` : null;
}

const REAPED_KEYS = ['deadEpochReapedAt', 'reapedMidWorkAt', 'reapedUnsettledAt'];

/** A background session's saved state; null without one. */
export function jobState(root: RootRef, id: string | null): JobState | null {
  return id ? jobIn(readJson(path.join(root.dir, 'jobs', id, 'state.json'))) : null;
}

/** What is usable of a job's `state.json`, whose keys are Claude Code's own; null when it is no object. */
export function jobIn(st: unknown): JobState | null {
  if (!isFields(st)) return null;
  const reaped = REAPED_KEYS.map((k) => toMs(st[k])).filter(Number.isFinite);
  return {
    state: text(st['state']),
    tempo: text(st['tempo']),
    detail: text(st['detail']),
    needs: text(st['needs']),
    suggestedReply: text(st['suggestedReply']),
    intent: text(st['intent']),
    updatedAt: text(st['updatedAt']),
    result: text(fields(st['output'])['result']),
    sessionId: text(st['sessionId']),
    name: text(st['name']),
    cwd: text(st['cwd']),
    link: rcLink(text(st['bridgeSessionId'])),
    transcript: text(st['linkScanPath']),
    shell: st['template'] === 'exec',
    reapedAt: reaped.length ? Math.max(...reaped) : null,
  };
}

/** What a job's saved state says about the work, for `ls` and `summary`; null without one. */
export function jobFields(st: JobState | null): JobFields | null {
  if (!st) return null;
  const { state, tempo, detail, needs, suggestedReply, intent, updatedAt, result } = st;
  return { state, tempo, detail, needs, suggestedReply, intent, updatedAt, result };
}

/** The ids of an account's background sessions that Claude Code still keeps. */
export function jobIds(root: RootRef): string[] {
  return namesIn(path.join(root.dir, 'jobs'))
    .filter((id) => /^[0-9a-f]{6,}$/.test(id))
    .sort();
}

/** The background sessions a supervisor that has died still had running. */
export function strandedIds(h: Machine, root: RootRef): string[] {
  const roster = fields(readJson(path.join(root.dir, 'daemon', 'roster.json')));
  return h.isLive(count(roster['supervisorPid'])) ? [] : Object.keys(fields(roster['workers']));
}

/**
 * Why a background session cannot be opened or started again, in words that follow its name; null
 * when it can. `heldElsewhere` is a conversation another process has open, which Claude Code refuses. The
 * other two it would do, but not as asked: a shell command (`claude --bg --exec`) would run once
 * more, and a session whose transcript is gone would be sent its first prompt again.
 */
export function wontOpen(
  s: { running: boolean; heldElsewhere: boolean },
  st: JobState | null,
  transcript: string | null,
): string | null {
  if (st?.shell) return 'is a shell command and no session; starting it again would run it again';
  if (s.heldElsewhere) return 'has its conversation open in another process, and Claude Code opens it only once';
  if (!s.running && st?.transcript && !transcript)
    return 'has no conversation left on this disk, so starting it again would send it its first prompt again';
  return null;
}
