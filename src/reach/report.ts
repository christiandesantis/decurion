/** A host that cannot be connected to and only sends its list, as a file. */

import fs from 'node:fs';

import { matching } from '../host/find.ts';
import { isRow, type Answers, type FarOp, type Request, type Row } from '../host/protocol.ts';
import { errorCode, errorText, fields, text, tryJson, type Fields } from '../util/unknown.ts';
import { toMs } from '../util/text.ts';
import type { Reply } from './index.ts';

/** The subagents as the JSON tells them, which names a parent and a state where a row has neither. */
function subagentsIn(v: unknown): Fields[] | null {
  if (!Array.isArray(v)) return null;
  return v.map(fields).map((a) => ({
    ...a,
    parent: a.parentKind === 'subagent' ? a.parent : null,
    running: a.state === 'running',
  }));
}

/**
 * A session as another machine's `agents ls --json` printed it, as a row of src/host/list.ts. That may
 * have been another version. Its abilities were true over there; from here it can only be looked at.
 */
function reportedRow(s: Fields, here: string): Row[] {
  const row = isRow.read({
    ...s,
    harness: s.harness ?? 'claude', // before 0.4.0 there was no other
    key: text(s.key)?.startsWith(`${here}/`) ? text(s.key)?.slice(here.length + 1) : null,
    subagents: subagentsIn(s.subagents),
    reported: true,
    can: undefined,
    direct: undefined,
    ask: undefined,
    formerKey: undefined,
    wontOpen: undefined,
  });
  return row ? [row] : [];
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
  const rows = sessions
    .map(fields)
    .flatMap((s) => (typeof here === 'string' && s.host === here ? reportedRow(s, here) : []));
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
