/**
 * What comes from outside, a file, another program, another machine, is `unknown` until it was
 * looked at. Two ways: `fields` and the readers take what is usable from a file whose form belongs to
 * somebody else, and leave the rest; the guards say whether something has exactly a form of ours.
 */

/** An object from outside, whose values were not looked at yet. */
export type Fields = Readonly<Record<string, unknown>>;

export function isFields(v: unknown): v is Fields {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The object, or one without anything for all else. */
export function fields(v: unknown): Fields {
  return isFields(v) ? v : {};
}

/** A text that is not empty, or null. */
export function text(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** A number above 0, or null: a time, a process, a size. */
export function count(v: unknown): number | null {
  return typeof v === 'number' && v > 0 ? v : null;
}

/** The list, or an empty one for all else. */
export function items(v: unknown): readonly unknown[] {
  return Array.isArray(v) ? v : [];
}

/** JSON.parse, whose answer nobody has looked at. */
export function parseJson(source: string): unknown {
  return JSON.parse(source);
}

/** The same, undefined for what is not JSON. */
export function tryJson(source: string): unknown {
  try {
    return parseJson(source);
  } catch {
    return undefined;
  }
}

/** What a caught error says. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** The `code` that Node gives an error of the system, such as ENOENT; null without one. */
export function errorCode(e: unknown): string | null {
  return text(fields(e).code);
}

/** Says whether a value has a form, and tells the compiler. */
export type Guard<T> = (v: unknown) => v is T;

/** What a guard lets through. A form is written once, as its guard, and its type comes from there. */
export type Guarded<G> = G extends Guard<infer T> ? T : never;

type Guards = Readonly<Record<string, Guard<unknown>>>;
type Needed<R extends Guards> = { [K in keyof R]: Guarded<R[K]> };
type Optional<O extends Guards> = { [K in keyof O]?: Guarded<O[K]> | undefined };

export const isText: Guard<string> = (v) => typeof v === 'string';
export const isNumber: Guard<number> = (v) => typeof v === 'number';
export const isFlag: Guard<boolean> = (v) => typeof v === 'boolean';

export function orNull<T>(guard: Guard<T>): Guard<T | null> {
  return (v): v is T | null => v === null || guard(v);
}

export function listOf<T>(guard: Guard<T>): Guard<T[]> {
  return (v): v is T[] => Array.isArray(v) && v.every(guard);
}

export function oneOf<const T extends string>(values: readonly T[]): Guard<T> {
  const known: ReadonlySet<unknown> = new Set(values);
  return (v): v is T => known.has(v);
}

export function either<A, B>(a: Guard<A>, b: Guard<B>): Guard<A | B> {
  return (v): v is A | B => a(v) || b(v);
}

/** An object with these keys, and any others: a newer version may add some. */
export function shape<R extends Guards>(required: R): Guard<Needed<R>>;
export function shape<R extends Guards, O extends Guards>(required: R, optional: O): Guard<Needed<R> & Optional<O>>;
export function shape(required: Guards, optional: Guards = {}): Guard<Fields> {
  return (v): v is Fields =>
    isFields(v) &&
    Object.entries(required).every(([key, guard]) => guard(v[key])) &&
    Object.entries(optional).every(([key, guard]) => v[key] === undefined || guard(v[key]));
}
