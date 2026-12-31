import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/', 'coverage/']),
  js.configs.recommended,
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: [] } } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/strict-boolean-expressions': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }], // taking a key out of an object
      // An empty text means the same as none in most of what Claude Code writes, so || is often meant.
      '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignorePrimitives: { string: true, boolean: true } }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true, allowNullish: true }],
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      // A file that is not there, or that went away, is an ordinary answer here.
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/no-empty-function': ['error', { allow: ['arrowFunctions', 'methods'] }],
      'no-control-regex': 'off', // the terminal's own sequences are what some of them look for
      'no-restricted-syntax': [
        'error',
        {
          // Signal 0 ends nothing: it asks whether a process is there. ci/end-process.ts ends one.
          selector:
            "CallExpression[callee.object.name='process'][callee.property.name='kill']:not([arguments.1.value=0])",
          message:
            'A wrong number here can end all that a person runs. Use ci/end-process.ts, or let Claude Code end it.',
        },
        {
          selector: 'TSAsExpression:not([typeAnnotation.typeName.name="const"]), TSTypeAssertion',
          message: 'Look at the value instead (src/util/unknown.ts).',
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts', 'link/**/*.ts'],
    rules: {
      // On Windows a shell reads a prompt's quotes as its own, and nothing here needs one.
      'no-restricted-imports': [
        'error',
        {
          paths: [{ name: 'node:child_process', importNames: ['exec', 'execSync'], message: 'Never through a shell.' }],
        },
      ],
    },
  },
  {
    files: ['test/**/*.ts', 'ci/**/*.ts'],
    rules: {
      // What a test reads back is held against what it expects, so its type is not looked at first.
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test'] }] },
      ],
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { console: 'readonly', process: 'readonly' } },
  },
  {
    files: ['ci/end-process.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
);
