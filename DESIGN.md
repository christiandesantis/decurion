# Design

What the command is built on, and which parts of that are Claude Code's documented interface. The
behaviour below was measured on Linux with Claude Code 2.1.332 to 2.1.358, and on Windows with
2.1.358.

## Shape

- `agents.js` parses the command line, picks hosts and prints.
- `lib/claude.js` holds all that is known of Claude Code: its commands and flags, the files it keeps
  and what is in them, and how a session takes a message. A change in Claude Code is a change
  there. It is also where a second harness would find what it has to answer; there is no interface
  for one before there is one.
- `lib/host.js` does everything on one host with it: accounts, folders, the list, marks, what to
  bring back after a reboot. `lib/base.js` is what both use for files, programs and paths.
- These three use Node's own modules and no other file, so `lib/fleet.js` runs them on another host
  by piping them to `node -` over ssh as one script, with the request as one base64 argument. The
  other host needs Node and Claude Code, not this package, and reads its own config file.
- `lib/json.js` picks every key of the JSON output by name. `lib/view.js` is the text output.
- `lib/run.js` starts `claude` on an account in the terminal it is given, on Windows only.
- `lib/watch.js` compares one list with the next. `lib/send.js` builds messages.
  `lib/service.js` writes the systemd units and the launch agents.

## What it relies on

| What | Used for | Documented |
|---|---|---|
| `claude --bg`, `attach`, `logs`, `stop`, `respawn` | everything that acts | yes |
| `claude agents --json --all` | the list, each session's state | yes |
| the values of `entrypoint` | the origin of a session | the values are, for telemetry, but not where they are read here |
| `claude --version`, `claude auth status` | the checks before anything else | yes |
| `CLAUDE_CONFIG_DIR` | extra accounts, each with its own sessions | yes |
| `CLAUDE_CODE_SESSION_ID` | `park --self` and `done --self` | yes |
| the inbox socket and its `CLAUDE_CODE_MESSAGING_SOCKET` | `send` | the socket is, the line written to it is not |
| `sessions/<pid>.<hash>.key` | `send` on Windows | that there is a key is, the file is not |
| `sessions/<pid>.json` | the socket path, Remote Control link, job, `entrypoint` and `hostSessionId` of a running session | that there is a file is, its keys are not |
| `jobs/<id>/state.json` | detail, needs, suggested reply, and whether it is a shell command (`template`) | the file is, its keys are not a stable interface |
| `daemon.log` | why a session went to sleep | the file is, its lines are not |
| `projects/**/<session>.jsonl` and `subagents/` | summary, search, read, last message, subagents, `ls --ended` | the place is, the format is not |
| `projects[...].hasTrustDialogAccepted` in `.claude.json` | a clear refusal before starting in an untrusted folder; only ever read | no |

An undocumented part that is missing or changed costs the detail it gives, not the command: a
session with no log line shows as asleep with `no record`, for example.

## One model for every kind

A session has a `key`, an `origin` and `can` (README, "A session"). What can be done
with one is never worked out from its origin, which is there for a person to read.

**Key.** The conversation's id is unique, but one conversation can be on two accounts or hosts, when
its transcript was copied, and open twice, which Claude Code allows. The background session has the
plain key, or else the process that came first; another process on the same conversation has its pid
added. So a program can hold sessions by key without losing one, and a command reaches the one
meant.

**Origin.** `claude agents --json` tells `background` from `interactive` and nothing more. A process
says how it was started in the `entrypoint` of its registry file, with the values that Claude Code
documents for the `app.entrypoint` of its telemetry:

| `entrypoint` | Origin | |
|---|---|---|
| any, of a background session | `background` | seen |
| `cli` | `terminal` | seen |
| `claude-desktop` with a `hostSessionId` | `desktop` | seen, over SSH |
| `claude-desktop` without | `unknown` | seen |
| `claude-desktop-3p`, `local-agent` | the same two | only documented |
| `claude-vscode` | `editor` | only documented |
| `sdk-cli` | `script` | seen |
| `sdk-ts`, `sdk-py` | `script` | only documented |
| `remote`, `remote_desktop`, `remote_mobile` | `cloud` | only documented |

The name is passed on in `CLAUDE_CODE_ENTRYPOINT`. A `claude -p` that a session of the Desktop app
runs in its shell therefore calls itself `claude-desktop`. Such runs can be most of what carries that
name on a disk. The app's own sessions also have a
`hostSessionId`, and in their transcripts messages with `clientPlatform` or an `origin` of `human`;
without those the origin is `unknown`. An editor passes its name on too, and there no second sign is
known. Claude Code itself turns an inherited `cli` into `sdk-cli`.

**Can.** It is worked out where the session is, from the same checks its commands make, and
`test/model.test.js` does to each kind what `can` says and what it does not. `ci/real-claude.js
origins` does the same with the real Claude Code. What it is based on:

- An inbox is there when the registry file names a socket and `peerProtocol` 1. Claude Code
  documents that sessions of every kind have one, but for `--bare`. Whether a session's settings
  hold or refuse a message cannot be seen from outside.
- `claude attach` and `claude respawn` work on background sessions (documented). Both refuse one
  whose conversation another process has open (seen).
- When its transcript is gone, `respawn` runs its first prompt again (documented), and so did
  `attach` (seen). `respawn` runs a shell command again (seen).
- Claude Code has no command that answers a question or a permission prompt of another session, or
  stops one that is not in the background. Signals would end the process, but not cleanly, so
  `agents` sends none.

**Ended sessions.** Claude Code drops an interactive session from its list when its process ends;
the transcript stays. `ls --ended` reads both ends of each transcript that belongs to no listed
session, for its origin, folder, name and times. The rows carry `found` because they are read from a
format that is not an interface, and not reported by Claude Code. A background session removed with
`claude rm` is found the same way.

**Cloud sessions** are not listed. The documentation has a command that sends one a message
(`claude -p --cloud <id>`), and none that lists them.

The oldest version accepted is 2.1.299:

| Since | What |
|---|---|
| 2.1.169 | `claude agents --json --all` with `id` and `state` |
| 2.1.224 | sessions can message each other |
| 2.1.281 | `claude --bg` checks trust first, and fails clearly without a terminal |
| 2.1.299 | `--bg` is read as the flag only before a bare `--`, so a prompt can never be taken for it |

## Asleep, and why

Claude Code ends the process of a background session that has been idle and unattached for an
hour or more; the conversation stays. It does this whether or not the work is finished, so the
list alone does not say which sleeping sessions still matter. The supervisor's log does:

| What ended it | In `daemon.log` | Class |
|---|---|---|
| put to sleep after finishing | `bg retire <id>: settled` with state `done` | `asleep-says-finished` |
| put to sleep on a question | `bg retire <id>: idle-prompt`, or state `blocked` | `asleep-waiting-for-you` |
| put to sleep mid-work, long idle | `bg retire <id>: abandoned-stale` | `asleep-stuck` |
| the supervisor shut down (a reboot) | `shutting down (cause=...)`, then `bg settled <id> (killed)` | `interrupted` |
| the supervisor died with it | nothing after `bg claimed <id>` | `interrupted` |
| `claude stop` | `bg settled <id> (killed)` with no shutdown before it | `stopped-by-hand` |
| anything else, or a log that no longer reaches back | | `asleep-other` |

`agents snapshot` keeps each session's last event in the state folder, so the answer outlives the
log. `park` and `done` marks are files there too, one per session, under the account's name, or
`default` for the usual account whatever the config calls it; nothing is written into Claude Code's
own folder. A mark stops counting when the session starts again.

## After a reboot

`agents boot` respawns the sessions the last snapshot saw running, and any the dead supervisor still
had on its roster, except those stopped by hand, parked, done, removed or put to sleep. It decides
for all of them before the first respawn, because a respawn starts a supervisor. Under systemd each
respawn runs in a scope of its own: the supervisor it starts would otherwise be killed with the
unit. For launchd the job says `AbandonProcessGroup`, for the same reason. It waits up to 90 seconds
for the network. `snapshot` leaves the list alone until `boot` has run since the machine started.

On macOS `service install` loads only the snapshot job. The boot job runs when it is loaded, and
launchd loads what lies in `~/Library/LaunchAgents` at the next login, which is the time for it.

`claude respawn --all` is no substitute: it restarts the sessions that are running.

## Messages

`agents send` writes one JSON line to the inbox socket the receiver's registry entry names: a user
message whose text is wrapped in `<cross-session-message ...>`, as Claude's own SendMessage tool
writes it. The receiver treats it as another session's message, with less authority than its
user's words, and applies its own `crossSessionInbound` setting. Inside a session, the sender's
name, socket and permission class are that session's; from a terminal or another program there is
no reply address, and the message says so.

There is no way to make a message count as the person's own words, on purpose: any program on the
machine could use it to pose as them.

On Windows the socket is a named pipe, which any user of the machine can connect to. Claude Code
therefore drops a connection whose first line is not `{"type":"auth","token":"..."}` with a key only
its own user can read. There are two such keys. The one for other sessions is in
`sessions/<pid>.<sha256 of the pipe name in lower case>.key`, as `peerToken`, and is the one used
here: a session that bypasses permission prompts still holds the message for a person. The other is
the session's own `CLAUDE_CODE_MESSAGING_TOKEN`; a message sent with it counts as coming from the
session itself and is not held, so `agents` never uses it.

`test/send-format.test.js` looks for the parser in the installed Claude Code and fails when it is
gone.

## Windows

- A process is a live session when its pid is and `tasklist` gives its program as `claude.exe`.
- Node refuses to run a `.cmd`, and running one through `cmd.exe` would need every prompt escaped
  for it, which cannot always be done. The shim npm, pnpm and yarn write names one `.exe`; that is
  read from it and run directly.
- `tasklist`, `ssh` and `claude` are run by their full paths, because Windows looks for a bare name
  in the current folder first.
- Claude Code writes trusted folders with `/`, and the case of a path means nothing.
- Replacing a file fails while another program has it open, so that is tried again for up to two
  seconds.
- `ci/real-claude.js` runs the real Claude Code in CI, on Linux and macOS too, with
  `ci/stand-in-api.js` as the Anthropic API and a made-up token, so there is no account and no
  credential.
