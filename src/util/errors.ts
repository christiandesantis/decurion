/** The exit status of each kind of failure (docs/json.md). */
const EXIT = {
  failed: 1,
  timeout: 1,
  usage: 2,
  ambiguous: 2,
  config: 2,
  unreachable: 3,
  refused: 4,
  untrusted: 4,
  'not-found': 5,
  'claude-missing': 6,
  'claude-old': 6,
  'claude-login': 6,
  'codex-missing': 6,
  'codex-old': 6,
  'codex-login': 6,
} as const;

/** What kind of failure it is, as `code` in the JSON. */
export type Code = keyof typeof EXIT;

export type Exit = (typeof EXIT)[Code];

export function isCode(v: unknown): v is Code {
  return typeof v === 'string' && Object.hasOwn(EXIT, v);
}

/** A refusal or failure that says of which kind it is: the command line prints `code` and ends with `exit`. */
export class Failure extends Error {
  readonly code: Code;

  constructor(message: string, code: Code = 'failed', options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }

  get exit(): Exit {
    return EXIT[this.code];
  }

  /** Anything that was thrown, as a failure. */
  static from(e: unknown): Failure {
    if (e instanceof Failure) return e;
    return new Failure(e instanceof Error ? e.message : String(e), 'failed', { cause: e });
  }
}

/** The command line itself is wrong. */
export function usage(message: string): Failure {
  return new Failure(message, 'usage');
}
