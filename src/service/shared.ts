/** What both kinds of service files need. */

import * as harness from '../harness/index.ts';

// What they need from the shell that installs them; systemd and launchd start with a bare environment.
const KEPT_ENV = [
  'PATH',
  harness.FOLDER_VAR,
  'XDG_CONFIG_HOME',
  'XDG_STATE_HOME',
  'AGENTS_CONFIG',
  'AGENTS_STATE_DIR',
  'AGENTS_CLAUDE_BIN',
  'AGENTS_HOST',
];

export function keptEnv(env) {
  return KEPT_ENV.filter((k) => env[k] && !/[\n\r]/.test(env[k]));
}
