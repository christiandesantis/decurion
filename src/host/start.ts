/** Starting a session. */

import { harnessOf, type Root } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { samePath } from '../util/files.ts';
import { notOurs, resolve } from './find.ts';
import { accountOf, refuseHome, rootFor, startFolder, untrusted } from './folders.ts';
import type { Host } from './context.ts';
import { rowsOf, withSessions } from './list.ts';
import type { Answers, Asked } from './protocol.ts';

/** Refuse a folder and an account in which no session can start, before anything is started. */
async function requireReady(h: Host, root: Root, dir: string): Promise<void> {
  const harness = harnessOf(root);
  harness.require(h);
  refuseHome(
    h,
    dir,
    harness,
    ', so a session there would wait at the trust prompt. Run it in a project folder, or give --project or --path.',
  );
  if ((await harness.signedIn(h, root)) === false)
    throw new Failure(
      `${harness.name} is not signed in on the ${root.account} account. Sign in with: ${harness.signIn(h, root)}`,
      `${harness.id}-login`,
    );
  if (harness.trusted(root, dir) === false) throw untrusted(h, root, dir);
}

/**
 * Go on with a conversation that ended as a background session: one of the Desktop app, a terminal, an
 * editor or a script. It keeps its key. Refused while anything has it open.
 */
export async function take(h: Host, req: Asked['take']): Promise<Answers['take']> {
  const t = await resolve(h, req.query, { ...req, ended: true });
  const s = t.session;
  const who = s.name ?? s.sessionId;
  if (!s.can.take || s.cwd === null) {
    if (s.kind === 'background' && !s.found)
      throw new Failure(`refused: ${who} is a background session already; agents wake starts it again`, 'refused');
    if (s.running)
      throw new Failure(
        `refused: ${notOurs(s) ?? `${who} is running`}; end it where it is open, then try again`,
        'refused',
      );
    throw new Failure(`refused: the folder of ${who} is gone (${s.cwd ?? 'none on record'})`, 'refused');
  }
  const root = accountOf(h, t);
  await requireReady(h, root, s.cwd);
  const remoteControl = req.remoteControl ?? h.config.remoteControl;
  const taken = await withSessions(h, root, (all) => all.take?.(s, { remoteControl }));
  const [session] = taken ? rowsOf(h, root, [taken.session]) : [];
  if (!taken || !session) throw new Failure('its harness cannot do that', 'refused');
  return { ...t, session, notes: taken.notes };
}

/**
 * Start a background session in a folder, on the folder's account, with Remote Control when
 * asked for or set in the config. Refuses a folder that is not trusted with the command that
 * trusts it.
 */
export async function start(h: Host, req: Asked['start']): Promise<Answers['start']> {
  const dir = startFolder(h, req);
  const root = rootFor(h, dir, req.account);
  await requireReady(h, root, dir);
  const { name, worktree, model, effort, prompt, waitMs, agreed } = req;
  const remoteControl = req.remoteControl ?? h.config.remoteControl;
  const asked = { name, worktree, model, effort, prompt, waitMs, agreed, remoteControl };
  const made = await withSessions(h, root, (all) => all.start(dir, asked));
  if (made.untrusted) throw untrusted(h, root, dir);
  const [session] = rowsOf(h, root, [made.session]);
  if (!session) throw new Failure('the new session is not there');
  const notes = [...made.notes];
  if (!req.project && !req.path && !(req.cwd && samePath(req.cwd, dir)))
    notes.unshift(`no folder was given, so it started in the default one, ${dir}`);
  const { id, sessionId, link } = session;
  return { id, name: session.name, sessionId, dir, account: root.account, link, session, remoteControl, notes };
}
