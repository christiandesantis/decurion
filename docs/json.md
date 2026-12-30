# JSON output

With `--json` a command prints one object on one line. This is an interface you can build on:
`schema` is 1, and within a schema keys are only added. Ignore keys you do not know. A key that is
removed, renamed or given another meaning raises the number.

```json
{ "schema": 1, "ok": true }
{ "schema": 1, "ok": false, "error": "refused: ...", "code": "untrusted", "exit": 4 }
```

| Exit | `code` | Meaning |
|---|---|---|
| 0 | | it worked |
| 1 | `failed`, `timeout` | it did not; `timeout` is `wait` giving up |
| 2 | `usage`, `ambiguous`, `config` | the command line, a name that means several sessions, or the config file |
| 3 | `unreachable` | the host did not answer |
| 4 | `refused`, `untrusted` | not allowed; `untrusted` is a folder a person has to trust first, with `agents trust` |
| 5 | `not-found` | no such session, folder or project |
| 6 | `claude-missing`, `claude-old`, `claude-login`, `codex-missing`, `codex-old`, `codex-login` | Claude Code or Codex is not installed, too old, or not signed in |

## A session

| Key | |
|---|---|
| `host`, `account` | where it is |
| `key` | what names this session and no other: host, account and conversation, as `devbox/work/1c9e04ab-...`. Every command takes it. When a conversation is open twice, the second has its pid at the end, after a `+`. Rows of one host and account with the same `sessionId` are one conversation. Null for the moment a new session has no conversation yet. The host is the name this machine has for it. Sleeping, waking and stopping do not change it |
| `origin` | [where it comes from](commands.md#where-a-session-comes-from): `background`, `terminal`, `desktop`, `editor`, `script`, `cloud` or `unknown` |
| `can` | what can be done with it from here: see [below](#what-can-be-done-with-it) |
| `direct` | which of `prompt` and `answer` work as a command, without a terminal. Empty for every session of Claude Code |
| `ask` | what it asks and takes an answer to through `answer`: `id`, `kind` (`permission` or `question`), `text` and `choices`, which is empty when any words will do or when it can be answered only in its terminal. Null when it asks nothing, and always for Claude Code, where `needs` has the words |
| `elsewhere` | where else it can be reached: a list of `where` (`remote-control`) and `link`, empty while there is none |
| `found` | true for a conversation `--ended` found, which Claude Code does not list; it has no `id` |
| `id` | the short id commands take; null for any but a background session. Two accounts or hosts can have the same |
| `sessionId`, `name` | the conversation's id, and its name |
| `kind` | `background`, or `interactive` for every other, as Claude Code reports it. `origin` tells more |
| `activity` | `working`, `waiting` (it needs a person), `idle` or `asleep` (no process) |
| `needs` | what it needs from a person, in words, or null |
| `running`, `pid` | whether it has a process, and which |
| `status`, `state`, `waitingFor` | as `claude agents --json` reports them |
| `cwd`, `startedAt` | its folder, and when it started, in Unix milliseconds |
| `rc`, `link` | whether Remote Control is connected, and its claude.ai address, also the one it had before it went to sleep |
| `job` | null, or `state`, `tempo`, `detail` (its one-line status), `needs`, `suggestedReply`, `intent` (what it was asked), `updatedAt`, `result` |
| `class` | `running`, `parked`, `done`, `asleep-says-finished`, `asleep-waiting-for-you`, `asleep-stuck`, `interrupted`, `stopped-by-hand` or `asleep-other`; null for an interactive one |
| `sleep` | null unless asleep: `claim` (the class in words, or `ended`), `since`, `cause`, `state`, `needs`, and `mark`: null, or `mark` (`parked` or `done`), `at`, `handoff`, `note`, `wokenAt`, `auto`. The mark stays there to be read after the session ran again; it counts only while `class` says the same as it |
| `harness` | the program that keeps it: `claude`, `codex`, which is [a preview](codex.md), or `unknown`, on a machine whose version knows one more. `id`, `job`, `state` and most of `class` are Claude Code's own and empty for others |
| `rest` | null while something runs for it, or `state` (`asleep`: its harness brings it back; `ended`: only the conversation is left), `why` and `since`: see [Why nothing runs](#why-nothing-runs) |
| `since` | since when it does what `activity` says, or null when that is not known |
| `formerKey` | the key it had when it began, when its conversation is another now: `/clear` in its terminal starts one. Null for most, and always for one that is not in the background: what Claude Code writes down of it there comes late and is documented nowhere. A background session keeps its `id` all its life, so host, account and `id` together find it again too |
| `heldElsewhere` | its background process has ended, but the conversation is open in a terminal |
| `lastMessage` | null unless asked for: `at`, `text` (at most 1000 characters), `truncated` |
| `subagents` | null unless asked for: a list of `id`, `parent`, `parentKind` (`session` or `subagent`), `type`, `description`, `model`, `state` (`running` or `finished`), `startedAt`, `updatedAt` |

Times are ISO 8601 except `startedAt` of a session.

## What can be done with it

`can` is the part to build on. Show what is true in it, offer `elsewhere` for the rest, and do not
decide by `origin` or `kind`. A command is never refused for what a session is when `can` says true.
It can still fail for another reason: an account that is not signed in, a host that went away.

| Key | True when | Command |
|---|---|---|
| `read` | its conversation is on that host's disk | `summary`, `search`, `read` |
| `message` | it has an inbox that takes messages. They arrive as another session's words, and its own settings may hold them for a person or drop them | `send` |
| `attach` | it can be opened in a terminal | `open` |
| `prompt` | a person can speak in it: through the command when `direct` names it, else only in the terminal that `open` gives | `prompt`, or typing there |
| `answer` | a question or permission prompt can be answered, in the same way | `answer`, or typing there |
| `interrupt` | it is in a turn that can be ended while the session stays | `interrupt` |
| `stop` | it has a process that `agents` may end | `stop`, `park`, `done` |
| `done` | it can be marked done or parked, also while it sleeps | `done`, `park` |
| `wake` | it sleeps and can be started again | `wake` |
| `take` | it has ended, and its conversation can go on as a background session. Only sessions that `--ended` finds | `take` |

```json
{"key":"devbox/default/1c9e04ab-7d2f-4b7e-9a55-0d3f6c1b2a48","origin":"desktop","activity":"waiting",
 "can":{"read":true,"message":true,"prompt":false,"answer":false,"attach":false,"stop":false,"done":false,"wake":false,"take":false,"interrupt":false},
 "elsewhere":[{"where":"remote-control","link":"https://claude.ai/code/session_01example"}],"found":false}
```

Three kinds of background session cannot be opened or woken: one whose conversation is open in
another process, which Claude Code refuses; a shell command (`claude --bg --exec`), which would run
again; and one whose transcript is gone, which would get its first prompt again.

## Why nothing runs

`class` and `sleep` are what Claude Code's background sessions tell. `rest` is there for every kind of
session, with fewer words:

| `why` | |
|---|---|
| `finished` | its last work came to its end, as far as its harness says, or you marked it done |
| `idle` | its last turn was complete, and it waited for the next prompt. Nothing says whether the work is finished |
| `asked` | it had a question for a person: `needs` or `sleep.needs` says which, where that is known |
| `interrupted` | it was in the middle of a turn |
| `stopped` | a person stopped it, or its last turn |
| `failed` | its harness says that it failed |
| `restart` | it ran shortly before the machine restarted. Known only where `agents service install` was run |
| `unknown` | nothing says it. That is the usual answer for a session of the Desktop app, a terminal or an editor whose last turn was complete: they leave no reason |

## What each command prints

After `schema` and `ok`. "About" is `host`, `hostFlag` (what to add to a command to reach that
host) and `session`.

| Command | Keys |
|---|---|
| `ls` | `at`, `here`, `hosts` (`host`, `reachable`, `error`, `roots`, `errors`, `away`, and `reportedAt`, the time of the report for a host that `reports` and is not `reachable`, and `way`, how it was asked: `here`, `link`, `ssh` or `report`), `sessions`, `unfinished`, `hiddenDone`. `--last-message` and `--subagents` fill those keys of each session, subagents only for running ones |
| `check` | `hosts`: `host`, `ok` (ready to run sessions), `error`, `harness` (Claude Code: `name`, `program`, `version`, `minimum`), `accounts` (`account`, `dir`, `signedIn`, null when it was not said, `harness`), `config` (null without a file), `state`, `harnesses` (all of them: `id`, `name`, `program`, `version`, `minimum`, `preview`, null or what nobody has proven yet, `problem`, null or why it cannot be used), `link` (the public key by which other machines know it over [the link](link.md), or null), `way` |
| `new` | about, `id`, `name`, `sessionId`, `dir`, `account`, `link`, `from` (null, or `id`, `name`, `handoff`), `notes` |
| `summary` | about, `name`, `title`, `job`, `intent`, `intentFrom`, `turns`, `prompts` (`turn`, `at`, `text`), `lastMessage` (`turn`, `at`, `text`, whole), `subagents`, `transcript`, `cutOff` (null, or the `tool` and `input` of the step it was in when its process ended) |
| `wait` | about |
| `read` | about, `from`, `to`, `total`, `turns` (`turn`, `from`, `at`, `prompt`, `items`). `from` is `user`, `peer`, `notification`, `command` or, from a later version, `unknown`. An item has a `type`: `text` (with `at`), `output`, `meta` or `result` (with `error`), each with `text`; or `tool` with `name` and `input` |
| `search` | about, `words`, `total`, `offset`, `limit`, `next`, `turns`, `matches` (`turn`, `from`, `at`, `part`, `snippet`) |
| `peek` | about, `detail`, `result`, `lastMessage` (text), `screen`, `where` |
| `send` | about, `account`, `msgId`, `fromName`, `from`, `fromMode`, `replyHint`, `seen` (true or false with `--verify`, else null), `notes` |
| `stop` | about, `stopped`, `note` |
| `park`, `done` | about, `self`, `mark`, `stopped`, `stopsLater`, `note` |
| `wake` | about, `woken`, `note`, `link`, `oldLink`, `sameLink`, `sessionId`, `sameSession`, `notes` |
| `take` | about, `was` (the `origin` it had), `notes`. The session has the `key` it had, and is of origin `background` now |
| `prompt`, `answer` | about. `answer` without an answer gives the same, with the question in `ask` of the session |
| `interrupt` | about, `interrupted` (false when it was in no turn) |
| `open` | `host`, `session`, `argv` |
| `trust` | `host`, `dir`, `account`, `trusted`, `argv` (null when it is trusted already) |
| `link` | `running`, `key` (this machine's public key), `relay` (the one in use), `problem` (why there is none), `version` (of what runs, which after an update can be the one before), `peers` (who may ask this machine: `name`, `key`, `rights`, `accounts`, null for all, `added`, `seen`, `unused` after 30 days without a call, and `last`: `at`, `op`, `about`, `outcome`), `machines` (whom this one may ask: `name`, `key`, `rights`, `host`, the host of the config that is the same machine, `added`), `codeTwiceAt` (when a second machine last came with a text that was used) |
| `unpair` | `name`, `peer` (it could ask this machine), `machine` (this one could ask it), `told` (whether the other machine took this one off its list; null when there was nothing to tell) |
| `pair` | one object on each line: `event`, and with it `text`, `until`, `name`, `key`, `number`, `rights`, `way`. See [Pairing from a program](#pairing-from-a-program) |
| `version` | `version`, `minimumClaudeCode` |

`stop`, `park`, `done`, `wake` and `take` give the session as it is afterwards. `service`, `snapshot`,
`boot` and `--dry-run` also print JSON, but their keys are not part of the interface.

## Following changes

`agents watch` keeps running and prints one object per line:

```json
{"schema":1,"at":"2026-11-30T20:00:00.000Z","event":"added","session":{}}
{"schema":1,"at":"2026-11-30T20:00:00.100Z","event":"ready"}
{"schema":1,"at":"2026-11-30T20:00:04.100Z","event":"changed","session":{}}
{"schema":1,"at":"2026-11-30T20:01:10.100Z","event":"removed","session":{}}
{"schema":1,"at":"2026-11-30T20:02:00.100Z","event":"host","host":"devbox","reachable":false,"error":"..."}
```

Every session comes first as `added`, then `ready` once each host has answered, then only what
changes. `session` is the whole session, as above. A host that stops answering keeps its sessions
and gives one `host` line. `--last-message` and `--subagents` add those, and count as changes. It
looks every 2 seconds here and every 10 on other hosts, or every `--interval` seconds. It sees
states, not every step in between: a turn shorter than the interval can pass unseen.

A paired machine tells of its changes itself, so for one `--interval` does not count.

## Pairing from a program

`agents pair --allow list,read,message --json` prints a line for each step, and reads one:

```json
{"schema":1,"ok":true,"event":"invitation","text":"agents-pair-1.xxxx","until":"2026-12-30T20:05:00.000Z"}
{"schema":1,"ok":true,"event":"asking","name":"laptop","key":"xxxx","number":"418 203"}
{"schema":1,"ok":true,"event":"paired","name":"laptop","rights":["list","read","message"],"way":"in"}
```

After `asking`, show the person the number and write `yes` and a new line only when they say that the other
machine shows it too. Anything else is a no. Ending the program takes the invitation back. On the other
machine `agents pair TEXT --json` prints `number`, with `name` and `number`, and then `paired` with `way`
`out`. A session cannot use either.

## Attaching from another program

A background session is attached to by running a program in a terminal you provide, such as a
pseudo-terminal behind xterm.js. `agents open NAME --json` gives it as `argv`, on this host or over
ssh; run it with those arguments as they are. Attaching wakes a sleeping session. Closing the
terminal, or Ctrl+Z in it, leaves the session running. `agents trust --json` gives `argv` in the
same way; run it in `dir`. On Windows it starts with Node and a small script of this
package, which sets the account and runs `claude.exe`; it is all full paths, so no shell is needed.
