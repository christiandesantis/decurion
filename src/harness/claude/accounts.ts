/** Its accounts: a config folder each, and the folders a person has trusted on it. */

import path from 'node:path';

import { readJson, realOrSelf, samePath } from '../../util/files.ts';
import { partOf } from '../../util/parts.ts';
import type { Env } from '../../util/programs.ts';
import { shq } from '../../util/text.ts';
import { fields, isFields } from '../../util/unknown.ts';
import type { Machine } from '../contract.ts';
import type { Root } from '../types.ts';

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
  return { harness: 'claude', account, dir, usual: samePath(dir, path.join(h.home, '.claude')) };
}

/** The file with its trusted folders. */
function configFile(root: Root): string {
  return path.join(root.usual ? path.dirname(root.dir) : root.dir, '.claude.json');
}

/** The environment that puts `claude` on an account; for `~/.claude` that is no CLAUDE_CONFIG_DIR at all. */
export function rootEnv(h: Machine, root: Root): Env {
  // Windows takes any case of the name for the same variable, a copy of the environment does not.
  const names = (k: string) => (h.platform === 'win32' ? k.toUpperCase() : k) === FOLDER_VAR;
  const env = Object.fromEntries(Object.entries(h.env).filter(([k]) => !names(k)));
  return root.usual ? env : { ...env, [FOLDER_VAR]: root.dir };
}

/** The same as a shell prefix for a command a person runs: empty for `~/.claude`. */
export function rootPrefix(root: Root, platform: NodeJS.Platform): string {
  if (root.usual) return '';
  return platform === 'win32'
    ? `$env:CLAUDE_CONFIG_DIR = '${root.dir.replace(/'/g, "''")}'; `
    : `CLAUDE_CONFIG_DIR=${shq(root.dir)} `;
}

/**
 * Whether Claude Code has the folder trusted on that account. Trust is kept per folder in
 * `.claude.json` and covers the folders below it. Null when that file cannot be read.
 */
export function trusted(root: Root, dir: string): boolean | null {
  const cfg = readJson(configFile(root));
  if (!isFields(cfg)) return null;
  // On Windows it writes them with /, and the case of a path means nothing.
  const key = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p);
  const accepted = new Set(
    Object.entries(fields(cfg.projects))
      .filter(([, v]) => Boolean(fields(v).hasTrustDialogAccepted))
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
  root: Root,
  platform: NodeJS.Platform,
  line: readonly [string, ...string[]],
): [string, ...string[]] {
  if (platform === 'win32') return [process.execPath, partOf('on-account.js'), root.usual ? '-' : root.dir, ...line];
  return ['env', ...(root.usual ? ['-u', FOLDER_VAR] : [`${FOLDER_VAR}=${root.dir}`]), ...line];
}
