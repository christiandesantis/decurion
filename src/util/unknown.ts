/**
 * What comes from outside, a file, another program, another machine, is `unknown` until it was
 * looked at. Two ways: `fields` and the readers take what is usable from a file whose form belongs to
 * somebody else, and leave the rest; the guards say whether something has exactly a form of ours, and
 * a form can also read one of another version.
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

/**
 * A guard that can also read what it does not let through. What travels between two machines may come from
 * another version, so what is missing or not known there must not make the rest unreadable. A request is held
 * to the guard, because one that is half understood could do something else; an answer is read.
 */
export interface Form<T> {
  (v: unknown): v is T;
  read: (v: unknown) => T | undefined; // as much of it as this version knows; undefined when it is of no use
  empty: T | undefined; // what stands for a missing one; undefined when nothing can
}

export function form<T>(is: Guard<T>, read: (v: unknown) => T | undefined, empty?: T): Form<T> {
  return Object.assign((v: unknown): v is T => is(v), { read, empty });
}

/** For a value that is as it should be or of no use. */
function exactly<T>(is: Guard<T>, empty?: T): Form<T> {
  return form(is, (v) => (is(v) ? v : undefined), empty);
}

/** The same form, and what it stands in has no meaning without it. */
export function needed<T>(of: Form<T>): Form<T> {
  return form(of, of.read);
}

type Forms = Readonly<Record<string, Form<unknown>>>;
type Needed<R extends Forms> = { [K in keyof R]: Guarded<R[K]> };
type Optional<O extends Forms> = { [K in keyof O]?: Guarded<O[K]> | undefined };

export const isText: Form<string> = exactly((v) => typeof v === 'string', '');
export const isNumber: Form<number> = exactly((v) => typeof v === 'number', 0);
export const isFlag: Form<boolean> = exactly((v) => typeof v === 'boolean', false);

export const isObject: Form<Fields> = exactly(isFields); // whatever is in it

/** A text that has to look like this, such as a name that stands in a command. */
export function textLike(pattern: RegExp): Form<string> {
  return exactly((v): v is string => typeof v === 'string' && pattern.test(v));
}

export function orNull<T>(of: Form<T>): Form<T | null> {
  return form(
    (v): v is T | null => v === null || of(v),
    (v) => (v === null ? null : of.read(v)),
    null,
  );
}

const MAX_ITEMS = 50000; // of a list that is read; what is missing in each gets its empty value, so little could become much

/** A list. Reading leaves out what is of no use, and takes none that is longer than anything real. */
export function listOf<T>(of: Form<T>): Form<T[]> {
  return form(
    (v): v is T[] => Array.isArray(v) && v.every(of),
    (v) =>
      Array.isArray(v) && v.length <= MAX_ITEMS
        ? v.flatMap((x) => {
            const read = of.read(x);
            return read === undefined ? [] : [read];
          })
        : undefined,
    [],
  );
}

/** A list that is of no use when one of it is not: what is picked from it could be the wrong one then. */
export function allOf<T>(of: Form<T>): Form<T[]> {
  const list = listOf(of);
  return form(list, (v) => {
    const read = list.read(v);
    return read?.length === items(v).length ? read : undefined;
  });
}

/** One of these words. `otherwise` is among them and stands for any that a later version may have. */
export function oneOf<const T extends string>(values: readonly T[], otherwise?: NoInfer<T>): Form<T> {
  const known: ReadonlySet<unknown> = new Set(values);
  const is = (v: unknown): v is T => known.has(v);
  return form(is, (v) => (is(v) ? v : otherwise), otherwise);
}

export function either<A, B>(a: Form<A>, b: Form<B>): Form<A | B> {
  return form(
    (v): v is A | B => a(v) || b(v),
    (v) => a.read(v) ?? b.read(v),
  );
}

/** An object with these keys, and any others: a newer version may add some. Reading leaves those out. */
export function shape<R extends Forms>(required: R): Form<Needed<R>>;
export function shape<R extends Forms, O extends Forms>(required: R, optional: O): Form<Needed<R> & Optional<O>>;
export function shape(required: Forms, optional: Forms = {}): Form<Fields> {
  const has = Object.entries(required);
  const mayHave = Object.entries(optional);
  const read = (v: unknown): Fields | undefined => {
    if (!isFields(v)) return undefined;
    const all: [string, unknown][] = [];
    for (const [key, of] of has) {
      const value = (v[key] === undefined ? undefined : of.read(v[key])) ?? of.empty;
      if (value === undefined) return undefined;
      all.push([key, value]);
    }
    for (const [key, of] of mayHave) {
      const value = v[key] === undefined ? undefined : of.read(v[key]);
      if (value !== undefined) all.push([key, value]);
    }
    return Object.fromEntries(all);
  };
  return form(
    (v): v is Fields =>
      isFields(v) &&
      has.every(([key, of]) => of(v[key])) &&
      mayHave.every(([key, of]) => v[key] === undefined || of(v[key])),
    read,
    read({}),
  );
}
