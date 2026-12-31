/** Keeping the worker running beside the server. It ends with the server, whatever happens to that. */

import cp from 'node:child_process';

const FIRST_MS = 1000; // until it is started again, and twice as long each time that follows at once
const LAST_MS = 60000;
const WELL_MS = 60000; // it ran for so long, so what ended it is something new

/** @returns what ends it */
export function keepRunning(script: string, args: readonly string[], say: (line: string) => void): () => void {
  let child: cp.ChildProcess | null = null;
  let timer: NodeJS.Timeout | null = null;
  let pause = FIRST_MS;
  let isOver = false;

  function start(): void {
    const began = Date.now();
    // It reads its stdin only to see it end, which happens whenever this process does.
    child = cp.spawn(process.execPath, [script, ...args, '--with-parent'], {
      stdio: ['pipe', 'ignore', 'inherit'],
      windowsHide: true,
    });
    child.on('error', () => {}); // it exits too
    child.stdin?.on('error', () => {});
    child.once('close', (code) => {
      if (isOver) return;
      pause = Date.now() - began > WELL_MS ? FIRST_MS : Math.min(pause * 2, LAST_MS);
      say(`what answers for this machine ended (${code}); it starts again in ${Math.round(pause / 1000)} seconds`);
      timer = setTimeout(start, pause);
    });
  }

  start();
  return () => {
    isOver = true;
    if (timer) clearTimeout(timer);
    child?.stdin?.end();
  };
}
