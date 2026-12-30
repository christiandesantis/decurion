'use strict';

/** What both kinds of service files need. */

const harness = require('../harness');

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

function keptEnv(env) {
  return KEPT_ENV.filter((k) => env[k] && !/[\n\r]/.test(env[k]));
}

module.exports = { keptEnv };
