# Contributing

Issues and pull requests are welcome.

## Working on it

There is nothing to install or build: the command uses Node's own modules only, and that should
stay so.

```bash
node agents.js help     # run it from the checkout
npm test                # the whole suite, a few seconds
node --test test/json.test.js
```

The tests replace `claude`, `ssh`, `systemctl` and the home folder, so they never touch your own
sessions. Keep it that way: build on `test/helpers.js`, which makes a temporary home for each
test. `test/program-*.test.js` run the program itself against `test/fake-claude.js`. One test reads
the installed Claude Code binary, to check that the message format `agents send` writes is still the
one it parses, and is skipped where there is none.

CI runs the suite on Linux, macOS and Windows, and `ci/real-claude.js` there against the real Claude
Code, with no account. You can run that one yourself; it uses a throwaway home folder:

```bash
node ci/real-claude.js sessions
```

## What to keep in mind

- `lib/host.js`, `lib/claude.js` and `lib/base.js` run on other machines from stdin, so they may use
  nothing but each other and Node's own modules.
- What is known of Claude Code, its commands, files and formats, goes into `lib/claude.js` and nowhere
  else.
- `can` is a promise: what it says about a session is what the commands do. A change to either comes
  with a case in `test/model.test.js`, and in `ci/real-claude.js` when Claude Code decides it.
- The JSON output is an interface. Adding a key is fine: add it to the README and to
  `test/json.test.js`. Removing or renaming one, or changing what it means, raises `schema`.
- `agents` never accepts a trust question, a permission prompt or a login for the person, and
  never passes a message off as the person's own words. Changes that would do so are not merged.
- Check a new use of the `claude` command against its current documentation, and raise
  `MIN_CLAUDE` in `lib/claude.js` when it needs a newer version.
- On Windows, never run anything through a shell, and give every program by its full path.
- Comments say why, not what. Exported functions have a JSDoc block.
- Never put real transcripts, session ids, host names or account names in a test.

Commit messages use the conventional prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
