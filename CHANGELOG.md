# Changelog

Versions follow semantic versioning. The JSON output has its own number, `schema`: see
[docs/json.md](docs/json.md) for what may change without raising it.

## 0.4.0

New:

- Every session says why nothing runs for it, in words that fit any kind: `rest`, with `unknown` where
  nothing tells. A session of the Desktop app, a terminal or an editor that a restart of the machine ended
  says so, once `agents service install` was run.
- `since`, and `agents ls` shows for how long a session has been idle, from an hour on.
- `agents take` goes on in the background with a session of the Desktop app, a terminal, an editor or a script
  that has ended, such as one that a restart of the machine cut off. It keeps its conversation and its key.
  `can.take` says when it works.
- **Codex, as a preview:** its sessions in the same list, once the config names an account with
  `"harness": "codex"`. It was tested with a stand-in for its API and never with an account:
  [docs/codex.md](docs/codex.md).
- `agents prompt`, `agents answer` and `agents interrupt`: speaking in a session as yourself, answering what it
  asks, and ending its turn, without opening it. Only Codex takes that from a program. A session cannot use the
  first two. `direct` and `ask` in the JSON say where they work and what is asked.
- `can.done` says that a session can be marked done or parked, also while it sleeps.
- `agents check --json` lists every harness, with `preview` and `problem`.
- `harness` names the program that keeps a session.
- `formerKey` names the conversation a session began with, when `/clear` has given it another.

- **The link:** two machines of yours reach each other by key, without ssh, an account or a password.
  `agents link on` switches it on and says before what that means, `agents pair` lets a machine in with a text that
  works once and a number to compare, and `agents unpair` takes it back at once. A paired machine may list, read
  and message, as you choose. It needs a second package, because the way between the machines is
  [iroh](https://github.com/n0-computer/iroh), and that is not our code: [docs/link.md](docs/link.md).
- `way` in `ls --json` and `check --json` says how a host was asked, and `--ssh` chooses ssh for one command.

Put right:

- Control characters in a name, a message or a folder reached the terminal. Another machine could have moved
  the cursor with them, or changed what a line seemed to say.
- A background session that was cleared with `/clear` showed its old conversation, under the old key, while
  it slept.
- A session marked done or parked that was opened in Claude Code itself counted as marked again once it slept.
- In the first seconds after `agents new` or `wake` a session could be called cut off.
- The README said that Claude Code has no way to answer a session that is not in the background. A hook can.

## 0.3.0

**The tool is called Decurion now.** The command stays `agents`, and the JSON stays as it was. The npm
package is `decurion`; remove `session-herd` first. Config file, marks and snapshots are used where
they are, and `agents service install` replaces the systemd units of the old name. Update all your
machines that have it installed.

New:

- Every session has a `key` (host, account and conversation), which names it and no other, and which
  every command takes; an `origin`, which tells sessions of a terminal, the Claude Desktop app, an
  editor and scripts apart; `can`, which says what works with it from here; `elsewhere`, such as a
  Remote Control link; and `found`. The JSON is still `schema: 1`: nothing was taken away.
- `agents check` says whether every machine and account is ready.
- `agents wait` returns when a session is done or needs you.
- `agents send --wake` wakes a sleeping session first.
- `agents summary` names the step a session was cut off in, when its process ended in the middle.
- `agents ls --ended` finds the conversations of sessions that Claude Code no longer lists, and
  `--origin` keeps one kind. The KIND column says `terminal`, `desktop` and so on for `interactive`.
- `agents service install` works on macOS, with launch agents.
- Config: `claude`, `defaultFolder`, `defaultAccount`, and for hosts `away` and `reports`.

Changed:

- `agents open` and `agents wake` refuse a session whose conversation is open elsewhere, a shell
  command, and a session whose transcript is gone, which Claude Code would send its first prompt
  again. `agents boot` leaves shell commands alone.
- It needs Node 22 or later, on other machines too: Node 20 gets no more fixes since April 2026.
- Decurion is written in TypeScript, and the package holds what is built from it: the command is
  `dist/agents.js`, which matters only to a program that runs it by its path. `import type` from `decurion`
  gives the types of the JSON.
- `install.sh` and `install.ps1` install the package of a release, once its checksum fits. They take
  `AGENTS_VERSION` and `AGENTS_FROM`.
- What Claude Code, another machine or a report file says is looked at before it is used.

Fixed:

- A session listed right after `agents stop` could be called interrupted instead of stopped by hand.
- A letter such as é could arrive broken from another machine.
- `agents search --offset` past the last hit ended in an error of the program.
- `code` in the JSON is always one of those in docs/json.md, never an error code of the system.
- A background session that has no id yet is refused with a reason.

## 0.2.0

- Windows: every command works but `service install`, which is refused. It is tested in CI only,
  there also with the real Claude Code but no account; the README says what has never been tried.
- `install.ps1` installs it from PowerShell.
- `agents wake` waits until a session has its conversation back before it says whether it is the
  same one.

## 0.1.0

First public version.

- List, start, open, read, search, message, stop, park, finish and wake Claude Code background
  sessions, on Linux and macOS.
- `agents watch` prints one JSON line for each change to a session.
- `agents trust` opens Claude Code's own trust question in your terminal.
- JSON output with `schema: 1` on every command.
- Optional extra Claude accounts, and other machines over ssh, in one config file.
- `agents service install` for systemd, to bring sessions back after a reboot.
