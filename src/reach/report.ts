/** A host that cannot be connected to and only sends its list, as a file. */

import fs from 'node:fs';

import { matching } from '../host/find.ts';
import type { Answers, FarOp, Request, Row } from '../host/protocol.ts';
import { abilities, CLASSES, elsewhere, HARNESSES, MARKS, ORIGINS, REASONS } from '../harness/index.ts';
import type { Elsewhere, JobFields, Mark, Rest, Said, Sleep, Subagent } from '../harness/index.ts';
import {
  count,
  errorCode,
  errorText,
  fields,
  isFields,
  items,
  oneOf,
  text,
  tryJson,
  type Fields,
} from '../util/unknown.ts';
import { toMs } from '../util/text.ts';
import type { Reply } from './index.ts';

const isOrigin = oneOf(ORIGINS);
const isClass = oneOf(CLASSES);
const isMarkName = oneOf(MARKS);
const isHarness = oneOf(HARNESSES);
const isReason = oneOf(REASONS);

function jobIn(v: unknown): JobFields | null {
  if (!isFields(v)) return null;
  return {
    state: text(v.state),
    tempo: text(v.tempo),
    detail: text(v.detail),
    needs: text(v.needs),
    suggestedReply: text(v.suggestedReply),
    intent: text(v.intent),
    updatedAt: text(v.updatedAt),
    result: text(v.result),
  };
}

function markIn(v: unknown): Mark | null {
  const { mark, at, handoff, note, wokenAt, auto } = fields(v);
  if (!isMarkName(mark)) return null;
  return { mark, at: text(at) ?? '', handoff: text(handoff), note: text(note), wokenAt: text(wokenAt), auto: !!auto };
}

function sleepIn(v: unknown): Sleep | null {
  if (!isFields(v)) return null;
  const { claim, since, cause, state, needs, mark } = v;
  return {
    claim: text(claim) ?? '',
    since: text(since),
    cause: text(cause),
    state: text(state),
    needs: text(needs),
    mark: markIn(mark),
  };
}

function restIn(v: unknown): Rest | null {
  if (!isFields(v)) return null;
  const { state, why, since } = v;
  return { state: state === 'ended' ? state : 'asleep', why: isReason(why) ? why : 'unknown', since: text(since) };
}

function saidIn(v: unknown): Said | null {
  const { at, text: said } = fields(v);
  return typeof said === 'string' ? { at: text(at), text: said } : null;
}

function subagentsIn(v: unknown): Subagent[] | null {
  if (!Array.isArray(v)) return null;
  return v.map(fields).map((a) => ({
    id: text(a.id) ?? '',
    parent: a.parentKind === 'subagent' ? text(a.parent) : null,
    type: text(a.type),
    description: text(a.description),
    model: text(a.model),
    running: a.state === 'running',
    startedAt: text(a.startedAt),
    updatedAt: text(a.updatedAt),
  }));
}

function elsewhereIn(v: unknown): Elsewhere[] {
  return items(v)
    .map(fields)
    .flatMap((e) => elsewhere(e.where === 'remote-control' ? text(e.link) : null));
}

/**
 * A session as another machine's `agents ls --json` printed it, as a row of src/host/list.ts. That may
 * have been another version, so what is missing or unknown here is left empty. Its abilities were
 * true over there; from here it can only be looked at.
 */
function reportedRow(s: Fields, account: string, here: string): Row {
  const key = text(s.key);
  return {
    account,
    harness: isHarness(s.harness) ? s.harness : 'claude', // before 0.4.0 there was no other
    id: text(s.id),
    sessionId: text(s.sessionId),
    name: text(s.name),
    key: key?.startsWith(`${here}/${account}/`) ? `${account}/${key.slice(here.length + account.length + 2)}` : null,
    kind: s.kind === 'background' ? 'background' : 'interactive',
    origin: isOrigin(s.origin) ? s.origin : 'unknown',
    running: s.running === true,
    pid: count(s.pid),
    status: text(s.status),
    state: text(s.state),
    waitingFor: text(s.waitingFor),
    needs: text(s.needs),
    cwd: text(s.cwd),
    startedAt: count(s.startedAt),
    rc: s.rc === true,
    link: text(s.link),
    job: jobIn(s.job),
    class: isClass(s.class) ? s.class : null,
    heldElsewhere: s.heldElsewhere === true,
    sleep: sleepIn(s.sleep),
    rest: restIn(s.rest),
    since: text(s.since),
    formerKey: null,
    found: s.found === true,
    wontOpen: null,
    elsewhere: elsewhereIn(s.elsewhere),
    can: abilities(),
    direct: [],
    ask: null,
    lastMessage: saidIn(s.lastMessage),
    subagents: subagentsIn(s.subagents),
    reported: true,
  };
}

/** Why nothing can be done on a host, or with one of its sessions, that only sends its list. */
export function onlyReports(name: string, session: Pick<Row, 'elsewhere'> | null = null): string {
  const link = session?.elsewhere[0]?.link;
  return `${name} only reports its sessions, so they can be listed and nothing else${link ? `; this one also answers at ${link}` : ''}`;
}

interface Report {
  sessions: Row[];
  reportedAt: string;
}

/** The report in a file; null when it is something else than `agents ls --json` prints. */
function reportIn(source: string): Report | null {
  const { schema, ok, at, here, sessions } = fields(tryJson(source));
  const time = toMs(at);
  if (schema !== 1 || ok !== true || !Array.isArray(sessions) || !Number.isFinite(time)) return null;
  const rows = sessions.map(fields).flatMap((s) => {
    const account = text(s.account);
    return account && typeof here === 'string' && s.host === here ? [reportedRow(s, account, here)] : [];
  });
  return { sessions: rows, reportedAt: new Date(time).toISOString() };
}

/** What a report can answer; everything else is refused. */
const FROM_REPORT: { [O in FarOp]?: (report: Report, req: Request<O>) => Answers[O] } = {
  list: ({ sessions, reportedAt }) => ({ home: null, roots: [], errors: [], sessions, reportedAt }),
  check: ({ reportedAt }) => ({ reportedAt }),
  find: ({ sessions }, req) => {
    const { by, hits } = matching(sessions, req.query, req.account);
    // Nobody runs anything on that account from here, so its folder does not matter.
    return {
      by,
      matches: hits.map((session) => ({ session, root: { account: session.account, dir: '' } })),
    };
  },
};

/** Answer a request from the file a host's report is in. */
export function fromReport<O extends FarOp>(name: string, file: string, req: Request<O>): Reply<O> {
  let source: string;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { ok: false, error: `no report at ${file} (${errorCode(e) ?? errorText(e)})`, code: 'unreachable' };
  }
  const report = reportIn(source);
  if (!report) return { ok: false, error: `${file} is not what agents ls --json prints`, code: 'unreachable' };
  const answer = FROM_REPORT[req.op];
  if (!answer) return { ok: false, error: onlyReports(name), code: 'refused' };
  return { ok: true, result: answer(report, req) };
}
