# Contributing

Issues and pull requests are welcome.

## Working on it

It is TypeScript, for Node 22.18 or later, which runs it as it is. What is released runs on Node 22.0 and
uses Node's own modules only, and that should stay so: every dependency here is a tool for development. The one
exception is the package in `link/`, which only the server of the link loads.

```bash
npm ci --ignore-scripts
npm ci --prefix link --ignore-scripts    # the second package, which holds iroh
node src/agents.ts help       # run it from the checkout
npm test                      # build, then the whole suite: a few seconds
node --test test/json.test.ts
npm run check                 # all that a pull request is checked for: format, types, lint, tests
npm run format
```

The tests replace `claude`, `ssh`, `systemctl` and the home folder, so they never touch your own
sessions. Keep it that way: build on `test/helpers.ts`, which makes a temporary home for each
test. `test/program-*.test.ts` run the program itself against `test/fake-claude.ts`. One test reads
the installed Claude Code binary, to check that the message format `agents send` writes is still the
one it parses, and is skipped where there is none.

CI runs the suite on Linux, macOS and Windows, and `ci/real-claude.ts` there against the real Claude
Code, with no account. You can run that one yourself; it uses a throwaway home folder:

```bash
node ci/real-claude.ts sessions
node ci/real-codex.ts sessions     # the same for Codex, when it is installed
node --test ci/link.ts             # pairs two machines on this one over the real road, which goes to the outside
node ci/networks.ts                # the same in containers behind routers, with a relay of its own; needs Docker
```

## What to keep in mind

- [DESIGN.md](DESIGN.md) has a map of the files and what each folder may use.
- What is in `src/host`, `src/harness` and `src/util` runs on other machines from stdin, so it may use
  nothing but each other and Node's own modules. `test/bundle.test.ts` checks that.
- No `any`, no `!` and no cast: the linter refuses them. What comes from outside is `unknown` until it was
  looked at, in the one place that DESIGN.md names for it.
- What is known of Claude Code or Codex, their commands, files and formats, goes into
  `src/harness/claude` or `src/harness/codex` and nowhere else. The rest goes by `src/harness/contract.ts`; what is new there is
  tried in `ci/contract.ts`.
- What a machine may see of a session that it may not read is named in `src/link/view.ts`. A new key of a row
  has to be named there, shown or not, or it does not compile.
- `can` is a promise: what it says about a session is what the commands do. A change to either comes
  with a case in `test/model.test.ts`, and in `ci/real-claude.ts` when Claude Code decides it.
- The JSON output is an interface. Adding a key is fine: add it to `src/output/schema.ts`, to
  `docs/json.md` and to `test/json.test.ts`; a test compares the first two. Removing or renaming one, or changing what it means, raises `schema`.
- `agents` never accepts a trust question, a permission prompt or a login for the person, and
  never passes a message off as the person's own words. Changes that would do so are not merged.
- Check a new use of the `claude` command against its current documentation, and raise
  `MIN_CLAUDE` in `src/harness/claude/program.ts` when it needs a newer version.
- Never end a process with a number that was not checked, nor with a program such as `kill`: a wrong number
  can end all that a person runs. `ci/end-process.ts` is the one place, and nothing in `src` does it.
- On Windows, never run anything through a shell, and give every program by its full path.
- Comments say why, not what. Exported functions have a JSDoc block.
- Never put real transcripts, session ids, host names or account names in a test.

Commit messages use the conventional prefixes (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
