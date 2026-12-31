/** Which folder and which account a new session goes to. */

import fs from 'node:fs';
import path from 'node:path';

import { harnessOf, USUAL } from '../harness/index.ts';
import type { Harness, Root, RootRef } from '../harness/index.ts';
import { Failure } from '../util/errors.ts';
import { isDir, namesIn, realOrSelf, samePath } from '../util/files.ts';
import { quote } from '../util/text.ts';
import { underHome } from './config.ts';
import type { Host } from './context.ts';
import type { Answers, Asked } from './protocol.ts';

/**
 * The accounts on this host whose config folder exists: the default one and the configured
 * ones. Each has its own background supervisor and its own sessions. All that is answered about sessions
 * starts here, so an account that is left out here is not known to whoever asks.
 */
export function roots(h: Host): Root[] {
  return allRoots(h).filter((r) => (h.only?.includes(r.account) ?? true) && isDir(r.dir));
}

/** The same with those whose folder is not there yet. */
function allRoots(h: Host): Root[] {
  const usual = harnessOf({ harness: USUAL });
  return [
    usual.account(h, h.config.defaultAccount, usual.usualDir(h)),
    ...h.config.accounts.map((a) => harnessOf(a).account(h, a.name, a.configDir)),
  ];
}

/** An account as it is told to another machine, without what only this one needs. */
export function rootRef({ account, dir }: RootRef): RootRef {
  return { account, dir };
}

/** The account on this host that a session was found on. */
export function accountOf(h: Host, { root }: { root: Pick<RootRef, 'account'> }): Root {
  const account = roots(h).find((r) => r.account === root.account);
  if (!account) throw new Failure(`no account ${root.account} on this host`, 'refused');
  return account;
}

export function expandHome(h: Host, p: string): string {
  return underHome(p) ? path.join(h.home, p.slice(2)) : p;
}

function looksLikePath(q: string): boolean {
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
 * @returns an existing folder
 */
export function resolveProject(h: Host, query: string): string {
  const q = query.split(path.sep).join('/').replace(/\/+$/, '');
  const base = h.config.projectsRoot;
  if (looksLikePath(q)) throw new Failure(`--project takes a project name; for a folder use --path ${query}`, 'usage');
  if (!q || q.split('/').includes('..')) throw new Failure('--project takes a project name', 'usage');
  if (q.includes('/')) {
    const dir = path.join(base, q);
    if (!isDir(dir)) throw new Failure(`no project ${q} under ${base}`, 'not-found');
    return dir;
  }
  const groups = namesIn(base)
    .filter((a) => !a.startsWith('.'))
    .sort();
  const hits = groups.map((group) => path.join(base, group, q)).filter(isDir);
  const flat = path.join(base, q);
  if (fs.existsSync(path.join(flat, '.git'))) hits.push(flat);
  const [hit] = hits;
  if (!hit)
    throw new Failure(
      `no project "${q}" under ${base} (looked for ${q} and <folder>/${q}); set "projectsRoot" in the config file, or give --path`,
      'not-found',
    );
  if (hits.length > 1)
    throw new Failure(
      `"${q}" matches ${hits.length} folders: ${hits.join(', ')}. Give <folder>/${q} or a --path.`,
      'ambiguous',
    );
  return hit;
}

/** A folder given as a path (`~`, absolute, or relative to the caller's folder); it must exist. */
export function resolvePath(h: Host, p: string, cwd?: string): string {
  const dir = path.resolve(cwd || h.home, expandHome(h, p));
  if (!isDir(dir)) throw new Failure(`no folder ${dir}`, 'not-found');
  return dir;
}

export function isHome(h: Host, dir: string): boolean {
  return samePath(dir, h.home) || (process.platform === 'win32' && samePath(realOrSelf(dir), realOrSelf(h.home)));
}

/**
 * The folder `agents new` starts in: `--project` (a name), `--path` (any folder), else the
 * caller's own folder. A request from another host has none, and the home folder can hold no
 * session, so there it is the config's `defaultFolder`.
 */
export function startFolder(h: Host, req: Asked['trustPlan']): string {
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

function within(dir: string, p: string): boolean {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The account a folder's session runs on: the one named, else the configured account whose
 * `folders` hold it (the deepest one wins), else the default account. An account whose config
 * folder is missing is refused, so its work never lands on another account.
 */
export function rootFor(h: Host, dir: string, wanted?: string): Root {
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
  const missing = allRoots(h).find((r) => r.account === name);
  if (missing)
    throw new Failure(
      `the ${name} account has no config folder yet (${missing.dir}). Create it by signing in: ${harnessOf(missing).signIn(h, missing)}`,
      `${missing.harness}-login`,
    );
  throw new Failure(
    `no account ${name} on this host (accounts: ${rs.map((r) => r.account).join(', ') || 'none'})`,
    'refused',
  );
}

export function untrusted(h: Host, root: Root, dir: string): Failure {
  return new Failure(
    `refused: ${dir} is not trusted on the ${root.account} account yet. Only a person can trust it: run agents trust --path ${quote(dir, h.platform)}${root.account === h.config.defaultAccount ? '' : ` --account ${root.account}`} in a terminal, answer ${harnessOf(root).name}'s question, then try again.`,
    'untrusted',
  );
}

/** Refuse the home folder, for which trust is never kept. */
export function refuseHome(h: Host, dir: string, harness: Harness, why: string): void {
  if (isHome(h, dir))
    throw new Failure(`refused: ${harness.name} never keeps trust for the home folder${why}`, 'refused');
}

/**
 * What `agents trust` needs: the folder, its account, whether it is trusted there, and what asks a person.
 * Read only. Trust is a person's answer to the harness's own question, never written here.
 */
export function trustPlan(h: Host, req: Asked['trustPlan']): Answers['trustPlan'] {
  const dir = startFolder(h, req);
  const root = rootFor(h, dir, req.account);
  const harness = harnessOf(root);
  harness.require(h);
  refuseHome(h, dir, harness, '');
  return {
    dir,
    account: root.account,
    harness: harness.name,
    trusted: harness.trusted(root, dir) === true,
    argv: harness.askTrust(h, root),
  };
}

/**
 * Where the harness's own view opens on an account: the caller's folder when that account trusts it, else
 * a folder the config gives the account, or the default folder, when it trusts that, so it does not stop at a trust prompt;
 * else the caller's folder, or the home folder for a caller on another host.
 */
export function viewPlan(h: Host, req: Asked['viewPlan']): Answers['viewPlan'] {
  const root = rootFor(h, req.cwd || h.home, req.account);
  const harness = harnessOf(root);
  harness.require(h);
  const argv = harness.view?.(h, root, { remoteControl: h.config.remoteControl });
  if (!argv) throw new Failure(`refused: ${harness.name} has no view of its own; use agents ls`, 'refused');
  const account = h.config.accounts.find((a) => a.name === root.account);
  const dir =
    [req.cwd, ...(account ? account.folders : []), h.config.defaultFolder]
      .filter((d) => typeof d === 'string')
      .find((d) => isDir(d) && harness.trusted(root, d) === true) ||
    req.cwd ||
    h.home;
  return { dir, argv };
}
