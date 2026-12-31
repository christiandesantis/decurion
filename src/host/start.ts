/** Starting a session. */

import { harnessOf } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { samePath } from '../util/files.ts';
import { refuseHome, rootFor, startFolder, untrusted } from './folders.ts';
import type { Host } from './context.ts';
import { rowsOf, withSessions } from './list.ts';
import type { Answers, Asked } from './protocol.ts';

/**
 * Start a background session in a folder, on the folder's account, with Remote Control when
 * asked for or set in the config. Refuses a folder that is not trusted with the command that
 * trusts it.
 */
export async function start(h: Host, req: Asked['start']): Promise<Answers['start']> {
  const dir = startFolder(h, req);
  const root = rootFor(h, dir, req.account);
  const harness = harnessOf(root);
  harness.require(h);
  refuseHome(
    h,
    dir,
    harness,
    ', so a session there would wait at the trust prompt. Run it in a project folder, or give --project or --path.',
  );
  if (harness.signedIn(h, root) === false)
    throw new Failure(
      `${harness.name} is not signed in on the ${root.account} account. Sign in with: ${harness.signIn(h, root)}`,
      'claude-login',
    );
  if (harness.trusted(root, dir) === false) throw untrusted(h, root, dir);
  const { name, worktree, model, effort, prompt, waitMs } = req;
  const remoteControl = req.remoteControl ?? h.config.remoteControl;
  const asked = { name, worktree, model, effort, prompt, waitMs, remoteControl };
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
