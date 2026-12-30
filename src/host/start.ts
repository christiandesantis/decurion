/** Starting a session. */

import * as harness from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { samePath } from '../util/files.ts';
import { isHome, rootFor, startFolder, untrusted } from './folders.ts';
import type { Host } from './context.ts';
import { newRow, safeRows } from './list.ts';
import type { Answers, Asked } from './protocol.ts';

/**
 * Start a background session in a folder, on the folder's account, with Remote Control when
 * asked for or set in the config. Refuses a folder that is not trusted with the command that
 * trusts it.
 */
export function start(h: Host, req: Asked['start']): Answers['start'] {
  harness.requireProgram(h);
  const dir = startFolder(h, req);
  if (isHome(h, dir)) {
    throw new Failure(
      'refused: Claude Code never keeps trust for the home folder, so a session there would wait at the trust prompt. Run it in a project folder, or give --project or --path.',
      'refused',
    );
  }
  const root = rootFor(h, dir, req.account);
  harness.requireLogin(h, root);
  if (harness.trusted(root, dir) === false) throw untrusted(h, root, dir);
  const remote = req.remoteControl ?? h.config.remoteControl;
  const made = harness.startBackground(h, root, dir, { ...req, remoteControl: remote });
  if (made.untrusted) throw untrusted(h, root, dir);
  const { id, idle } = made;
  const name = made.name || req.name || id;
  const notes: string[] = [];
  if (!req.project && !req.path && !(req.cwd && samePath(req.cwd, dir)))
    notes.push(`no folder was given, so it started in the default one, ${dir}`);
  if (idle) notes.push('no first prompt, so it waits idle; open it to give it one');
  let sessionId: string | null = null;
  let link: string | null = null;
  const until = h.now() + (req.waitMs ?? (remote ? harness.RC_LINK_WAIT_MS : harness.SESSION_ID_WAIT_MS));
  for (;;) {
    sessionId = harness.jobState(root, id)?.sessionId ?? sessionId;
    const reg = harness.registry(root).find((e) => e.id === id || (sessionId && e.sessionId === sessionId));
    sessionId = reg?.sessionId ?? sessionId;
    link = reg?.link ?? link;
    if ((remote ? link : sessionId) || h.now() >= until) break;
    h.sleep(300);
  }
  if (remote && !link)
    notes.push(
      'no Remote Control link yet; `agents ls` shows it once it connects. Remote Control needs a claude.ai subscription login',
    );
  const listed = safeRows(h, root).find((s) => s.id === id);
  const session = { ...(listed || newRow(root, id, dir)), ...(link ? { link } : {}) };
  // The list can lag a moment behind the start.
  if (!session.name || session.name === id) session.name = name;
  session.sessionId ??= sessionId;
  if (!session.key && session.sessionId) session.key = `${root.account}/${session.sessionId}`;
  return {
    id,
    name: session.name,
    sessionId: session.sessionId,
    dir,
    account: root.account,
    link: session.link,
    session,
    remoteControl: remote,
    notes,
  };
}
