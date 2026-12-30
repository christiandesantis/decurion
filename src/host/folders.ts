'use strict';

/** Which folder and which account a new session goes to. */

const fs = require('node:fs');
const path = require('node:path');

const harness = require('../harness');
const { Failure } = require('../util/errors');
const { isDir, realOrSelf, samePath } = require('../util/files');
const { quote } = require('../util/text');
const { underHome } = require('./config');

/**
 * The accounts on this host whose config folder exists: the default one and the configured
 * ones. Each has its own background supervisor and its own sessions.
 * @returns {{ account: string, dir: string, plain: boolean, configFile: string }[]}
 */
function roots(h) {
  return [
    harness.makeRoot(h, h.config.defaultAccount, harness.defaultDir(h)),
    ...h.config.accounts.map((a) => harness.makeRoot(h, a.name, a.configDir)),
  ].filter((r) => isDir(r.dir));
}

function expandHome(h, p) {
  return underHome(p) ? path.join(h.home, p.slice(2)) : p;
}

function looksLikePath(q) {
  return (
    q.startsWith('/') ||
    q.startsWith('~') ||
    q === '.' ||
    q === '..' ||
    q.startsWith('./') ||
    q.startsWith('../') ||
    /^[A-Za-z]:/.test(q)
  );
}

/**
 * The folder a project name means on this host: `<projects root>/<name>` when that is a git
 * checkout, or a folder of that name one level further down. `group/name` is taken as it is.
 * The projects root is the config's `projectsRoot`, by default the home folder.
 * @returns {string} an existing folder
 */
function resolveProject(h, query) {
  const q = String(query).split(path.sep).join('/').replace(/\/+$/, '');
  const base = h.config.projectsRoot;
  if (looksLikePath(q)) throw new Failure(`--project takes a project name; for a folder use --path ${query}`, 'usage');
  if (!q || q.split('/').includes('..')) throw new Failure('--project takes a project name', 'usage');
  if (q.includes('/')) {
    const dir = path.join(base, q);
    if (!isDir(dir)) throw new Failure(`no project ${q} under ${base}`, 'not-found');
    return dir;
  }
  const hits = [];
  let groups = [];
  try {
    groups = fs
      .readdirSync(base)
      .filter((a) => !a.startsWith('.'))
      .sort();
  } catch {}
  for (const group of groups) {
    const p = path.join(base, group, q);
    if (isDir(p)) hits.push(p);
  }
  const flat = path.join(base, q);
  if (fs.existsSync(path.join(flat, '.git'))) hits.push(flat);
  if (!hits.length)
    throw new Failure(
      `no project "${q}" under ${base} (looked for ${q} and <folder>/${q}); set "projectsRoot" in the config file, or give --path`,
      'not-found',
    );
  if (hits.length > 1)
    throw new Failure(
      `"${q}" matches ${hits.length} folders: ${hits.join(', ')}. Give <folder>/${q} or a --path.`,
      'ambiguous',
    );
  return hits[0];
}

/** A folder given as a path (`~`, absolute, or relative to the caller's folder); it must exist. */
function resolvePath(h, p, cwd) {
  const dir = path.resolve(cwd || h.home, expandHome(h, String(p)));
  if (!isDir(dir)) throw new Failure(`no folder ${dir}`, 'not-found');
  return dir;
}

function isHome(h, dir) {
  return samePath(dir, h.home) || (process.platform === 'win32' && samePath(realOrSelf(dir), realOrSelf(h.home)));
}

/**
 * The folder `agents new` starts in: `--project` (a name), `--path` (any folder), else the
 * caller's own folder. A request from another host has none, and the home folder can hold no
 * session, so there it is the config's `defaultFolder`.
 * @param {{ project?: string, path?: string, cwd?: string }} req
 */
function startFolder(h, req) {
  if (req.project && req.path) throw new Failure('give --project or --path, not both', 'usage');
  if (req.project) return resolveProject(h, req.project);
  if (req.path) return resolvePath(h, req.path, req.cwd);
  if (h.config.defaultFolder && (!req.cwd || isHome(h, req.cwd))) {
    if (!isDir(h.config.defaultFolder))
      throw new Failure(
        `no folder ${h.config.defaultFolder}, which "defaultFolder" in the config file names`,
        'not-found',
      );
    return h.config.defaultFolder;
  }
  if (!req.cwd)
    throw new Failure('on another host, give --project or --path, or set "defaultFolder" in its config file', 'usage');
  return path.resolve(req.cwd);
}

function within(dir, p) {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The account a folder's session runs on: the one named, else the configured account whose
 * `folders` hold it (the deepest one wins), else the default account. An account whose config
 * folder is missing is refused, so its work never lands on another account.
 */
function rootFor(h, dir, wanted) {
  const rs = roots(h);
  let name = wanted;
  if (!name) {
    const real = realOrSelf(dir);
    const rules = h.config.accounts.flatMap((a) => a.folders.map((f) => ({ name: a.name, folder: realOrSelf(f) })));
    const best = rules.filter((r) => within(r.folder, real)).sort((a, b) => b.folder.length - a.folder.length)[0];
    name = best ? best.name : h.config.defaultAccount;
  }
  const root = rs.find((r) => r.account === name);
  if (root) return root;
  const known = h.config.accounts.find((a) => a.name === name);
  if (known || name === h.config.defaultAccount) {
    const missing = known
      ? harness.makeRoot(h, name, known.configDir)
      : harness.makeRoot(h, name, harness.defaultDir(h));
    throw new Failure(
      `the ${name} account has no config folder yet (${missing.dir}). Create it by signing in: ${harness.loginCommand(missing, h.platform)}`,
      'claude-login',
    );
  }
  throw new Failure(
    `no account ${name} on this host (accounts: ${rs.map((r) => r.account).join(', ') || 'none'})`,
    'refused',
  );
}

function untrusted(h, root, dir) {
  return new Failure(
    `refused: ${dir} is not trusted on the ${root.account} account yet. Only a person can trust it: run agents trust --path ${quote(dir, h.platform)}${root.account === h.config.defaultAccount ? '' : ` --account ${root.account}`} in a terminal, answer Claude Code's question, then try again.`,
    'untrusted',
  );
}

/**
 * What `agents trust` needs: the folder, its account, and whether Claude Code trusts it there.
 * Read only. Trust is a person's answer to Claude Code's own question, never written here.
 * @param {{ project?: string, path?: string, cwd?: string, account?: string }} req
 */
function trustPlan(h, req) {
  harness.requireProgram(h);
  const dir = startFolder(h, req);
  if (isHome(h, dir)) throw new Failure('refused: Claude Code never keeps trust for the home folder', 'refused');
  const root = rootFor(h, dir, req.account);
  return {
    dir,
    account: root.account,
    trusted: harness.trusted(root, dir) === true,
    root: { account: root.account, dir: root.dir, plain: root.plain },
    program: h.program,
  };
}

/**
 * Where agent view opens on an account: the caller's folder when that account trusts it, else
 * a folder the config gives the account, or the default folder, when it trusts that, so it does not stop at a trust prompt;
 * else the caller's folder, or the home folder for a caller on another host.
 * @param {{ account?: string, cwd?: string }} req
 */
function viewPlan(h, req) {
  harness.requireProgram(h);
  const root = rootFor(h, req.cwd || h.home, req.account);
  const account = h.config.accounts.find((a) => a.name === root.account);
  const dir =
    [req.cwd, ...(account ? account.folders : []), h.config.defaultFolder]
      .filter(Boolean)
      .find((d) => isDir(d) && harness.trusted(root, d) === true) ||
    req.cwd ||
    h.home;
  return {
    dir,
    root: { account: root.account, dir: root.dir, plain: root.plain },
    program: h.program,
    remoteControl: h.config.remoteControl,
  };
}

module.exports = {
  resolvePath,
  resolveProject,
  roots,
  expandHome,
  isHome,
  startFolder,
  rootFor,
  untrusted,
  trustPlan,
  viewPlan,
};
