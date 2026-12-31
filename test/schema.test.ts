/** The types other programs import, held against what docs/json.md promises them. */

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const ROOT = path.join(import.meta.dirname, '..');
const doc = fs.readFileSync(path.join(ROOT, 'docs', 'json.md'), 'utf8');

const program = ts.createProgram([path.join(ROOT, 'src', 'output', 'schema.ts')], {
  module: ts.ModuleKind.NodeNext,
  target: ts.ScriptTarget.ES2023,
  strict: true,
  noEmit: true,
  allowImportingTsExtensions: true,
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(path.join(ROOT, 'src', 'output', 'schema.ts'));
const symbols = new Map(
  (source ? checker.getExportsOfModule(checker.getSymbolAtLocation(source) ?? assert.fail('no module')) : []).map(
    (s) => [s.name, s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s],
  ),
);

function typeOf(name: string): ts.Type {
  return checker.getDeclaredTypeOfSymbol(symbols.get(name) ?? assert.fail(`no type ${name}`));
}

/** The keys of a type, and with `deep` those of everything in it. */
function keysOf(type: ts.Type, deep = false): string[] {
  const parts = type.isUnion() ? type.types : [type];
  return [
    ...new Set(
      parts.flatMap((part) => {
        if (checker.isArrayType(part)) {
          const item = part.getNumberIndexType();
          return deep && item ? keysOf(item, deep) : [];
        }
        if (!(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return [];
        return checker
          .getPropertiesOfType(part)
          .flatMap((p) => [p.name, ...(deep ? keysOf(checker.getTypeOfSymbol(p), deep) : [])]);
      }),
    ),
  ];
}

/** The rows of the table below a heading: what is in the first column, and the rest. */
function table(heading: string): { names: string[]; text: string }[] {
  const part = doc.split(/^## /m).find((p) => p.startsWith(`${heading}\n`)) ?? assert.fail(`no part ${heading}`);
  const rows = part.split('\n').filter((l) => l.startsWith('| `'));
  return rows.map((row) => {
    const [, first = '', ...rest] = row.split('|');
    return { names: words(first), text: rest.join('|') };
  });
}

/** What stands in backticks and could be a key. */
function words(text: string): string[] {
  return [...text.matchAll(/`([a-z][A-Za-z]*)`/g)].map((m) => m[1]);
}

const sorted = (list: string[]) => [...list].sort();

test('a session has the keys of its table, and what is in them is told there', () => {
  const rows = table('A session');
  assert.deepStrictEqual(sorted(rows.flatMap((r) => r.names)), sorted(keysOf(typeOf('Session'))));
  const told = (key: string) => words(rows.find((r) => r.names.includes(key))?.text ?? '');
  const inside = {
    job: 'JobFields',
    sleep: 'Sleep',
    lastMessage: 'LastMessage',
    subagents: 'SessionSubagent',
    elsewhere: 'Elsewhere',
  };
  for (const [key, type] of Object.entries(inside)) {
    const missing = keysOf(typeOf(type), true).filter((k) => !told(key).includes(k));
    assert.deepStrictEqual(missing, [], `${key} does not tell of all its keys`);
  }
  assert.deepStrictEqual(
    sorted(table('What can be done with it').flatMap((r) => r.names)),
    sorted(keysOf(typeOf('Abilities'))),
  );
});

test('each command prints the keys of its row, and no others', () => {
  const answers = typeOf('AnswerOf');
  const always = keysOf(typeOf('Success'));
  const about = keysOf(typeOf('About'));
  const rows = table('What each command prints');
  assert.deepStrictEqual(sorted(rows.flatMap((r) => r.names)), sorted(keysOf(answers)));
  for (const { names, text } of rows) {
    for (const command of names) {
      const symbol = checker.getPropertyOfType(answers, command) ?? assert.fail(command);
      const type = checker.getTypeOfSymbol(symbol);
      const known = /^ about\b/.test(text) ? about : always;
      const own = keysOf(type).filter((k) => !known.includes(k));
      assert.deepStrictEqual(
        own.filter((k) => !words(text).includes(k)),
        [],
        `${command} prints more than its row tells`,
      );
      const listed = words(text.replace(/\. .*$/, '').replace(/\([^)]*\)/g, ''));
      const deep = [...keysOf(type, true), 'null', 'with'];
      assert.deepStrictEqual(
        listed.filter((k) => !deep.includes(k)),
        [],
        `${command} tells of keys that it does not print`,
      );
    }
  }
});

test('a failure and a line of watch', () => {
  assert.deepStrictEqual(keysOf(typeOf('Failed')), ['schema', 'ok', 'error', 'code', 'exit']);
  const line = /^\{"schema":1.*"event":"host".*\}$/m.exec(doc)?.[0] ?? '{}';
  assert.deepStrictEqual(Object.keys(JSON.parse(line)), [
    'schema',
    'at',
    ...keysOf(typeOf('WatchEvent')).filter((k) => k !== 'session'),
  ]);
  const codes = doc
    .split('\n')
    .filter((l) => /^\| \d \|/.test(l))
    .flatMap((l) => [...(l.split('|')[2] ?? '').matchAll(/`([a-z-]+)`/g)].map((m) => m[1]));
  const code = typeOf('Code');
  assert.deepStrictEqual(
    [...codes].sort(),
    (code.isUnion() ? code.types : []).map((t) => (t.isStringLiteral() ? t.value : '')).sort(),
  );
});
