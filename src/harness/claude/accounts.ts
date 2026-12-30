/** Its accounts: a config folder each, and the folders a person has trusted on it. */

import path from 'node:path';

import { readJson, realOrSelf, samePath } from '../../util/files.ts';
import { partOf } from '../../util/programs.ts';
import type { Env } from '../../util/programs.ts';
import { shq } from '../../util/text.ts';
import { fields, isFields } from '../../util/unknown.ts';
import type { Machine, Root, RootRef } from '../types.ts';

export const FOLDER_VAR = 'CLAUDE_CONFIG_DIR'; // names the config folder, and with it the account

/** The default account's config folder: the caller's CLAUDE_CONFIG_DIR when no configured account has it, else `~/.claude`. */
export function defaultDir(h: Machine): string {
  const usual = path.join(h.home, '.claude');
  if (!h.env.CLAUDE_CONFIG_DIR) return usual;
  const dir = path.resolve(h.env.CLAUDE_CONFIG_DIR);
  return h.config.accounts.some((a) => samePath(a.configDir, dir)) ? usual : dir;
}

/** A config folder as an account root. Claude Code keeps `.claude.json` inside it, except for `~/.claude`, whose file is next to it. */
export function makeRoot(h: Machine, account: string, dir: string): Root {
  const plain = samePath(dir, path.join(h.home, '.claude'));
  return {
    account,
    dir,
    plain,
    configFile: plain ? path.join(h.home, '.claude.json') : path.join(dir, '.claude.json'),
  };
}

/** The environment that puts `claude` on an account; for `~/.claude` that is no CLAUDE_CONFIG_DIR at all. */
export function rootEnv(h: Machine, root: RootRef): Env {
  const env: NodeJS.Dict<string> = { ...h.env };
  // Windows takes any case of the name for the same variable, a copy of the environment does not.
  for (const k of Object.keys(env))
    if (k === 'CLAUDE_CONFIG_DIR' || (h.platform === 'win32' && k.toUpperCase() === 'CLAUDE_CONFIG_DIR')) delete env[k];
  if (!root.plain) env.CLAUDE_CONFIG_DIR = root.dir;
  return env;
}

/** The same as a shell prefix for a command a person runs: empty for `~/.claude`. */
export function rootPrefix(root: RootRef, platform: NodeJS.Platform): string {
  if (root.plain) return '';
  return platform === 'win32'
    ? `$env:CLAUDE_CONFIG_DIR = '${root.dir.replace(/'/g, "''")}'; `
    : `CLAUDE_CONFIG_DIR=${shq(root.dir)} `;
}

/**
 * Whether Claude Code has the folder trusted on that account. Trust is kept per folder in
 * `.claude.json` and covers the folders below it. Null when that file cannot be read.
 */
export function trusted(root: Root, dir: string): boolean | null {
  const cfg = readJson(root.configFile);
  if (!isFields(cfg)) return null;
  // On Windows it writes them with /, and the case of a path means nothing.
  const key = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p);
  const accepted = new Set(
    Object.entries(fields(cfg['projects']))
      .filter(([, v]) => Boolean(fields(v)['hasTrustDialogAccepted']))
      .map(([p]) => key(p)),
  );
  // Claude Code records the real path, which differs under a linked folder.
  return [...new Set([dir, realOrSelf(dir)])].some((from) => {
    for (let p = from; ; p = path.dirname(p)) {
      if (accepted.has(key(p))) return true;
      if (path.dirname(p) === p) return false;
    }
  });
}

/**
 * A command line of its own that runs `claude`, which `line` is, on an account, so that whoever
 * runs it has nothing to set. Windows has no `env`, so there it is a small program.
 */
export function accountArgv(
  root: RootRef,
  platform: NodeJS.Platform,
  line: readonly [string, ...string[]],
): [string, ...string[]] {
  if (platform === 'win32')
    return [process.execPath, partOf(import.meta.url, './on-account'), root.plain ? '-' : root.dir, ...line];
  return ['env', ...(root.plain ? ['-u', FOLDER_VAR] : [`${FOLDER_VAR}=${root.dir}`]), ...line];
}
