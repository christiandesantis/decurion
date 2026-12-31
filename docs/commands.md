# Commands

A session is named by its name, part of its name, or its id. A name that means two sessions is
refused with both listed. Part of a name is refused too while an account cannot be listed. Programs use its `key`, which only ever means one: see
[A session](json.md#a-session).

| Command | What it does |
|---|---|
| `agents` | Opens Claude Code's own agent view |
| `agents ls` | Every session, on every account and host. Sleeping ones that may have work left come first; ones marked done show with `--all`. `--unfinished` lists only the first kind, `--origin desktop` only one [origin](#where-a-session-comes-from), `--ended` also sessions that [have ended](#where-a-session-comes-from) |
| `agents check` | Whether every host is ready: Claude Code there and new enough, and each account signed in. Fails when one is not |
| `agents watch` | One JSON line for each change, until you stop it. See [Following changes](json.md#following-changes) |
| `agents new [prompt]` | Starts a background session in this folder, or in `defaultFolder` of the config when this is the home folder. `--path DIR` or `--project NAME` starts it elsewhere; also `--name`, `--worktree`, `--model`, `--effort`, `--remote-control`. A prompt that starts with a dash goes after `--`. `--yes` agrees to what [Codex sets up](codex.md#what-happens-on-your-computer) for its first session |
| `agents new --from NAME [prompt]` | A fresh session in the folder of a parked one, told to read its handoff first |
| `agents trust` | Opens Claude Code in a folder it does not trust yet, so you can answer its question. Takes `--path` or `--project`. It never answers for you |
| `agents open [name]` | Attaches in this terminal, waking a sleeping session. Without a name you pick from a list. `--print` prints the command instead |
| `agents summary NAME` | State, what it needs, what it was asked, your last prompts (`--prompts N`), running subagents, last message, and the step it was cut off in when its process ended in the middle of one. `--full` cuts nothing |
| `agents search NAME words...` | The turns that hold every word, newest first. `--limit`, `--offset`, `--tools` to search tool calls too |
| `agents read NAME --turns A-B` | Those turns, as text. `12`, `10-14` or `40-`. `--tools` adds tool calls and results |
| `agents peek NAME` | State, last message and the tail of its screen. `--lines N`, `--full` |
| `agents wait NAME` | Returns once the session works no more: it is idle, waits for you, or sleeps. `--timeout SECONDS` gives up with the code `timeout` |
| `agents send NAME message...` | Messages a session, `--wake` waking it first when it sleeps. `-` reads the message from stdin; `--verify` waits up to 10 seconds for it to show up in the conversation |
| `agents prompt NAME words...` | Says something in a session as yourself. `-` reads it from stdin. Only [Codex](codex.md) takes that from a program; for Claude Code use `open`. Refused inside a session |
| `agents answer NAME [answer]` | Without an answer, what the session asks. With one, your answer: one of its choices, or your words for a question. Codex only, and refused inside a session |
| `agents interrupt NAME` | Ends the turn it is in. The session stays. Codex only |
| `agents stop NAME` | Stops a session. Its conversation is kept |
| `agents park NAME` | Marks it as having work left for later, and stops it. `--note TEXT`, `--handoff FILE` |
| `agents done NAME` | Marks it done and stops it. The mark counts until the session runs again, wherever it was opened |
| `agents wake NAME` | Restarts a sleeping session without attaching |
| `agents take NAME` | Goes on in the background with a session of the Desktop app, a terminal, an editor or a script that has ended: [below](#taking-a-session-on). `--remote-control` as for `new` |
| `agents pair` | Lets another machine ask this one over [the link](link.md): prints a text to paste there, shows a number to compare, and asks what it may. `--allow list,read,message` answers that question. Refused inside a session |
| `agents pair TEXT` | Has this machine let in by the one that made the text. `-` reads it from stdin |
| `agents unpair NAME` | Takes it back at once, whichever of the two may ask the other |
| `agents link` | Whether the link runs, who may ask this machine and what they did last, and whom this one may ask. `on` and `off` switch it, `run` runs it in an open window, `allow NAME RIGHTS` changes what a paired machine may, with `--account A,B` only on these accounts, or on `all` |
| `agents service install` | Brings sessions back after a reboot (Linux with systemd, macOS). Also `uninstall` and `status` |
| `agents snapshot`, `agents boot` | What that service runs |
| `agents version`, `agents help` | |

Every command takes `--json`, `--account NAME` and `--host NAME`. `park`, `done` and
`service install` take `--dry-run`. Inside a session, `park` and `done` take `--self`: the session
stops itself once its reply has finished.

A **turn** is a message that came into the conversation from outside (your prompt, another
session's message, a notification, a slash command) and everything up to the next one. Turns count
from 1.

## Where a session comes from

| Origin | What it is | What `agents` can do with it |
|---|---|---|
| `background` | `agents new`, `claude --bg`, agent view | everything |
| `terminal` | `claude` in a terminal | read, message |
| `desktop` | the Code tab of the Claude Desktop app, also over SSH from another computer | read, message |
| `editor` | the VS Code extension | read, message |
| `script` | `claude -p`, or a program built on the Agent SDK | read, message |
| `cloud` | Claude Code on the web, when `agents` runs in there | read, message |
| `unknown` | Claude Code said nothing, or something new. Also what a session of the Desktop app runs in its shell | read, message |

Only a background session can be answered, opened, stopped or woken from outside. The others belong
to the program they run in: go there, or use their Remote Control link when they have one. Once they have
ended, `agents take` goes on with them. Cloud
sessions are not listed from your own machine, because Claude Code has no list of them for programs.

Claude Code lists a session of these other kinds only while it runs. `agents ls --ended` also looks
through the transcripts on the disk for conversations that no session has any more. Those are marked
as found, and can be read by their key or whole id. A name finds them only for `take`.

## Taking a session on

A session of the Desktop app does not sleep, and when the machine restarts it is gone from the list. Its
conversation is still there:

```bash
agents ls --ended --origin desktop
agents take new-invoices
```

It goes on as a background session with its whole conversation, under the same key, and waits idle until you
say something. From then on it can be opened, stopped, woken and brought back after a reboot like any other.
The step it was cut off in is not repeated by itself; `agents summary` names it.

A conversation must never be open twice, so `take` refuses while anything has it open. The other way round
Claude Code watches over it: while the session runs in the background, the app is refused when it tries to open
it. Once it is stopped or sleeps, the app can go on with it, and then the background session cannot be opened.
What the app shows in such a case has not been tried with the real app yet.

## Why sessions sleep

Claude Code ends the process of a background session that has been idle for an hour or more. The
conversation is kept, but the list does not say whether the work was finished. `agents ls` does,
as far as Claude Code's own log tells: `says finished`, `waiting for you`, `stuck`, `interrupted`,
`stopped by hand`. Such a session stays at the top until you wake it, park it or mark it done.

## Messages

`agents send` arrives marked as coming from another session, never as your own words, and the
receiving session decides what to do with it. It may hold the message for approval, for one when it
runs with permission prompts bypassed. To speak as yourself, `agents open` the session.

## After a reboot

```bash
agents service install
```

writes what records every 5 minutes which sessions run, and what restarts, after the next boot, the
ones the reboot stopped. On Linux these are systemd user units. Sessions you stopped, parked
or marked done stay as they are. Without `loginctl enable-linger` your user services start when you
log in rather than at boot; the command tells you. On macOS they are two launch agents in
`~/Library/LaunchAgents`, which start when you sign in on the Mac's own screen; signed in only over
ssh, you get an error that says so. Run it again after moving Node or this package.

On Windows `agents service install` is refused. Have your own scheduler run `agents boot`
at login and `agents snapshot` every 5 minutes.
