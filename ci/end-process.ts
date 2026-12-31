import { errorCode, isNumber } from '../src/util/unknown.ts';

/**
 * Ends one process, whose number was read from a file. A wrong number ends far more than one: 0 is
 * the group of the caller, a negative one a whole group, and -1 all that the user runs.
 * @throws {TypeError} for anything but the number of one other process
 */
export function endProcess(
  pid: unknown,
  kill: (pid: number, signal: NodeJS.Signals) => unknown = (p, signal) => process.kill(p, signal),
): void {
  if (!isNumber(pid) || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)
    throw new TypeError(`not the number of a process to end: ${String(pid)}`);
  try {
    kill(pid, 'SIGKILL');
  } catch (e) {
    if (errorCode(e) !== 'ESRCH') throw e;
  }
}
