# Decurion

One command, `agents`, for all your Claude Code sessions: on every machine, on every account, and
however they were started.

```
$ agents ls
HOST    ACCOUNT  NAME            ID        STATUS                      KIND        FOLDER
devbox  default  payments        1c9e04ab  asleep 3h, waiting for you  background  ~/code/shop
devbox  default  nightly-import  77b0d2f1  asleep 9h, interrupted      background  ~/code/import
laptop  default  docs-rewrite    e2a4c610  busy, working               background  ~/code/docs
laptop  default  try-things      5d20b7aa  idle                        terminal    ~/code/shop
devbox  work     api-review      91c0de55  waiting: permission prompt  background  ~/client/api
devbox  work     new-invoices    0b7714fe  busy                        desktop     ~/client/billing
```

Claude Code runs many sessions well, on one machine and one account at a time. Decurion adds what is
missing around that:

- **One list** over all machines and accounts, with sessions of terminals, editors and the Claude
  Desktop app in it.
- **Why a session sleeps:** finished, waiting for you, or cut off in the middle of a step.
- **Any session from anywhere:** start, read, search, message, stop or wake one on another machine,
  with nothing installed there but Claude Code and Node.
- **Back after a reboot:** the sessions it interrupted start again by themselves.
- **JSON for everything,** so that other programs can build on it.

## Its role beside the harness

A coding agent's *harness* is the program that talks to the model, runs the tools, asks for
permission and keeps the conversation. Claude Code is one, Codex is another. Decurion is not a
harness, and replaces none. It is the layer above: it knows where your sessions are and reaches them.

```mermaid
flowchart TB
    you["You, or a program of yours"] -->|"agents ls, new, send, ..."| here
    subgraph laptop["Your laptop"]
        here["Decurion"] --> lc["Claude Code<br/>default account"]
    end
    here -->|"ssh: its own code and one request"| there
    subgraph devbox["Another machine"]
        there["Decurion, while the request runs"] --> dc["Claude Code<br/>default account"]
        there --> dw["Claude Code<br/>work account"]
    end
```

| The harness | Decurion |
|---|---|
| thinks, runs tools, asks for permission | does none of that |
| owns the sessions, conversations and sign-ins | reads them, and writes nothing into the harness's folder |
| knows one account on one machine | finds, starts, reaches and brings back sessions on all of them |
| decides what a message or a prompt may do | passes a message on as what it is: another session's words, never yours |

**Today the harness is Claude Code.** Codex comes next and does not work yet. All that is known of
Claude Code sits in one folder, [`lib/harness/claude`](lib/harness/claude), and Codex gets a folder
beside it.

## How it works

1. You type a command. Decurion works out which machine and session you mean.
2. On this machine it answers directly. For another one it sends its own code over ssh together with
   the request, and that machine's Node runs it. So nothing of it has to be installed or updated there.
3. There it asks Claude Code for its sessions, with the commands Claude Code documents, and adds what
   Claude Code's own files say: why one sleeps, where it was started, what was said.
4. The answers of all machines come back as one list, for you as text and for programs as JSON.

There is no server, no database and no account. Between two commands nothing runs, unless you
install the small service that brings sessions back after a reboot. What Decurion remembers is a
few files in `~/.local/state/decurion`, such as "parked, with this handoff".

### What can be done with a session

You can do more with a session that Claude Code keeps in the background than with one that is open
in somebody's window. So every session says what can be done with it from here:

```json
{"key":"devbox/work/0b7714fe-3c1d-4c55-9d0e-6a4be2f1c077","name":"new-invoices","origin":"desktop","activity":"working",
 "can":{"read":true,"message":true,"prompt":false,"answer":false,"attach":false,"stop":false,"wake":false},
 "elsewhere":[{"where":"remote-control","link":"https://claude.ai/code/session_01example"}]}
```

`can` is a promise. The tests do to each kind of session what it says, also against the real Claude
Code. A program shows what is true there and never has to know the kinds. (Shortened: see
[all keys](docs/json.md#a-session).)

## Install

You need Node 20 or later and Claude Code 2.1.299 or later, on Linux, macOS or
[Windows](docs/windows.md).

```bash
npm install -g decurion
agents check               # is Claude Code here, new enough and signed in?
```

Had you installed it as session-herd? Then [two lines more](docs/configuration.md#coming-from-session-herd).

<details>
<summary>Straight from GitHub, or where npm's global folder belongs to root</summary>

```bash
curl -fsSL https://raw.githubusercontent.com/christiandesantis/decurion/main/install.sh | sh
```

In PowerShell on Windows:

```powershell
irm https://raw.githubusercontent.com/christiandesantis/decurion/main/install.ps1 | iex
```

The first installs into `~/.local` when it has to. Run either again to update.
</details>

To let Claude Code use the command itself, copy the skill that comes with it:

```bash
mkdir -p ~/.claude/skills
cp -r "$(npm root -g)/decurion/skills/background-sessions" ~/.claude/skills/
```

## Every day

```bash
cd ~/code/shop
agents new "Find out why the checkout test is flaky and fix it" --name flaky
agents ls                        # what every session is doing
agents wait flaky                # until it is done or needs you
agents summary flaky             # what it did, needs, and last said
agents send flaky "the staging database is back" --wake
agents open flaky                # carry on yourself; Ctrl+Z leaves it running
agents done flaky                # stop it and take it off the list
```

After a night with a reboot in it:

```
$ agents summary nightly-import
nightly-import  77b0d2f1  on devbox, default account
status   asleep 9h, interrupted
asked    Import the March invoices and tell me what does not add up
cut off  in Bash: npm run import -- --month 2026-03 (it may or may not have finished)
folder   /home/ada/code/import
turns    4; agents read --host devbox 77b0d2f1 --turns 3-4

last message (turn 4, 2026-12-30 03:00 UTC):
  February is in. Two invoices have no customer; I put them aside. Starting on March.
```

| To | Commands |
|---|---|
| look | `ls`, `watch`, `summary`, `search`, `read`, `peek` |
| start and carry on | `new`, `open`, `wake`, `send`, `wait` |
| put aside | `park` (with a handoff for later), `done`, `stop` |
| set up | `check`, `trust`, `service install` |

All of them, with their flags: [docs/commands.md](docs/commands.md), or `agents help`.

## Other machines and accounts

Nothing has to be configured for one machine and one account. For more, write
`~/.config/decurion/config.json`:

```json
{
  "accounts": [{ "name": "work", "configDir": "~/.claude-work", "folders": ["~/client"] }],
  "hosts": [{ "name": "devbox", "ssh": "ada@devbox.example" }]
}
```

An account is a config folder of Claude Code with a sign-in of its own; sessions in its `folders`
start on it. A host is anything ssh reaches without asking for a password. Then `agents check`. All
settings: [docs/configuration.md](docs/configuration.md).

## For programs

Every command takes `--json`. `agents watch` prints a line for each change, and `agents open --json`
gives what to run in a terminal of yours. The form is versioned: within a version keys are only added.
See [docs/json.md](docs/json.md).

## What it relies on, and its limits

- Claude Code's background sessions are a research preview. Most of what Decurion does uses commands
  that are documented; some details come from files that are not. [DESIGN.md](DESIGN.md) lists each.
  When one changes, that detail goes missing, not the command.
- It never answers a permission prompt, a trust question or a sign-in for you, and has no way to pass a
  message off as yours.
- Sessions that are not in the background can be read and messaged, but not opened, answered or
  stopped from outside. Claude Code has no way to do that.
- It was developed on Linux. On macOS and Windows it is tested in CI, there also with the real Claude
  Code and a stand-in for its API, but nobody uses it there every day yet.
- Not tried yet: a message to a session the Desktop app started, sessions the app runs on its own
  computer, and a real VS Code session.
- Several accounts are for keeping things apart, such as work and private. Decurion does not move work
  to another account when one reaches its limit, and will not.

## What comes next

None of this works yet, and there are no dates.

- **Codex** as a second harness.
- **Running one task to its end:** a time limit, a log with secrets masked, and waiting until a usage
  limit has reset.
- **Notifications** through named channels, with as many Telegram bots as you like.
- **Automations:** a task that starts by the clock or by an event, written in one readable file.

## About

In the Roman army, a decurion led a small troop, at first of ten.

This project is not connected with [decurion-dev/decurion](https://github.com/decurion-dev/decurion),
another tool for coding agents that has the same name. It is not affiliated with, endorsed by or
supported by Anthropic either: Claude and Claude Code are Anthropic's, and this uses the `claude` you
installed, with your own sign-in.

[How it is built](DESIGN.md) · [Contributing](CONTRIBUTING.md) · [Changes](CHANGELOG.md) · MIT licence
