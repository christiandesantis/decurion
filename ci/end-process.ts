'use strict';

/**
 * Ends one process, whose number was read from a file. A wrong number ends far more than one: 0 is
 * the group of the caller, a negative one a whole group, and -1 all that the user runs.
 * @param {unknown} pid
 * @param {(pid: number, signal: string) => unknown} [kill]
 * @throws {TypeError} for anything but the number of one other process
 */
function endProcess(pid, kill = (p, signal) => process.kill(p, signal)) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)
    throw new TypeError(`not the number of a process to end: ${pid}`);
  try {
    kill(pid, 'SIGKILL');
  } catch (e) {
    if (e.code !== 'ESRCH') throw e;
  }
}

module.exports = { endProcess };
