'use strict';

/**
 * All that is known of Claude Code: its commands and flags, the files it keeps and what is in them,
 * and how a session takes a message. DESIGN.md says which parts of that Claude Code documents.
 * Nothing outside this folder names a file or a flag of it.
 */

module.exports = {
  ...require('./program'),
  ...require('./accounts'),
  ...require('./sessions'),
  ...require('./control'),
  ...require('./transcripts'),
  ...require('./turns'),
  ...require('./supervisor'),
  ...require('./inbox'),
};
