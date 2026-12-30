'use strict';

/** Starting a session. */

const harness = require('../harness');
const { Failure } = require('../util/errors');
const { samePath } = require('../util/files');
const { isHome, rootFor, startFolder, untrusted } = require('./folders');
const { newRow, safeRows } = require('./list');

/**
 * Start a background session in a folder, on the folder's account, with Remote Control when
 * asked for or set in the config. Refuses a folder that is not trusted with the command that
 * trusts it.
 * @param {{ project?: string, path?: string, cwd?: string, name?: string, worktree?: string, model?: string, effort?: string, prompt?: string, account?: string, remoteControl?: boolean, waitMs?: number }} req
 */
function start(h, req) {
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
  const remote = req.remoteControl === undefined ? h.config.remoteControl : req.remoteControl;
  const made = harness.startBackground(h, root, dir, { ...req, remoteControl: remote });
  if (made.untrusted) throw untrusted(h, root, dir);
  const { id, idle } = made;
  const name = made.name || req.name || id;
  const notes = [];
  if (!req.project && !req.path && !(req.cwd && samePath(req.cwd, dir)))
    notes.push(`no folder was given, so it started in the default one, ${dir}`);
  if (idle) notes.push('no first prompt, so it waits idle; open it to give it one');
  let sessionId = null;
  let link = null;
  const until =
    h.now() + (req.waitMs === undefined ? (remote ? harness.RC_LINK_WAIT_MS : harness.SESSION_ID_WAIT_MS) : req.waitMs);
  for (;;) {
    const st = harness.jobState(root, id);
    if (st && st.sessionId) sessionId = st.sessionId;
    const reg = harness.registry(root).find((e) => e.id === id || (sessionId && e.sessionId === sessionId));
    if (reg && reg.sessionId) sessionId = reg.sessionId;
    if (reg && reg.link) link = reg.link;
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
  if (!session.sessionId) session.sessionId = sessionId;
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

module.exports = { start };
