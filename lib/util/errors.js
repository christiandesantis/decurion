'use strict';

/** A refusal or failure that says of which kind it is: the command line prints `code` and turns it into an exit status. */
class Failure extends Error {
  constructor(message, code = 'failed') {
    super(message);
    this.code = code;
  }
}

/** The command line itself is wrong. */
function usage(message) {
  return new Failure(message, 'usage');
}

module.exports = { Failure, usage };
