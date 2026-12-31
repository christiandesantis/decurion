/** Which folders a person trusts Codex with, as its config file keeps them. Only ever read. */

import fs from 'node:fs';
import path from 'node:path';

import { realOrSelf } from '../../util/files.ts';
import type { Root } from '../types.ts';

/** The project folders in a config file and what was said of each: `[projects."/x"]` and its `trust_level`. */
export function trustIn(toml: string): Map<string, string> {
  const levels = new Map<string, string>();
  let project: string | null = null;
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      const [, quoted, literal] = /^\s*\[projects\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\]\s*(?:#.*)?$/.exec(line) ?? [];
      project = quoted === undefined ? (literal ?? null) : quoted.replace(/\\(["\\])/g, '$1');
      continue;
    }
    const [, level] = /^\s*trust_level\s*=\s*["']([a-z]+)["']/.exec(line) ?? [];
    if (project !== null && level !== undefined) levels.set(project, level);
  }
  return levels;
}

/** The checkout that a folder is in, as Codex sees it: for a worktree the checkout that it belongs to. Else the folder. */
function projectOf(dir: string): string {
  for (let p = dir; ; p = path.dirname(p)) {
    const git = path.join(p, '.git');
    const stat = fs.statSync(git, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return p;
    if (stat?.isFile()) {
      const [, main] = /^gitdir:\s*(.+)[/\\]\.git[/\\]worktrees[/\\]/m.exec(fs.readFileSync(git, 'utf8')) ?? [];
      return main === undefined ? p : path.resolve(p, main);
    }
    if (path.dirname(p) === p) return dir;
  }
}

/**
 * Whether a folder may be worked in: true when a person trusted it or its checkout, null when they said that
 * it is not to be trusted, which Codex keeps to by itself. False when nobody was asked. A session
 * must not be started then, because Codex would write down that the folder is trusted.
 */
export function trusted(root: Root, dir: string): boolean | null {
  let levels: Map<string, string>;
  try {
    levels = trustIn(fs.readFileSync(path.join(root.dir, 'config.toml'), 'utf8'));
  } catch {
    return false;
  }
  const said = [dir, realOrSelf(dir)].flatMap((d) => [levels.get(d), levels.get(projectOf(d))]).find((l) => l);
  if (said === undefined) return false;
  return said === 'trusted' ? true : null;
}
