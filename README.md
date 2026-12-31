# Decurion

[![test](https://github.com/christiandesantis/decurion/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/christiandesantis/decurion/actions/workflows/test.yml)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

One list of all your Claude Code sessions, on every machine and account, and one command to start,
read, message and bring back any of them. The tool is Decurion, the command you type is `agents`.
[Codex](docs/codex.md) sessions join the list as a preview.

```
$ agents ls
HOST    ACCOUNT  NAME            ID        STATUS                      KIND        FOLDER
devbox  default  payments        1c9e04ab  asleep 3h, waiting for you  background  ~/code/shop
devbox  default  nightly-import  77b0d2f1  asleep 9h, interrupted      background  ~/import
laptop  default  docs-rewrite    e2a4c610  busy, working               background  ~/code/docs
laptop  default  try-things      5d20b7aa  idle                        terminal    ~/code/shop
devbox  work     api-review      91c0de55  waiting: permission prompt  background  ~/api
devbox  work     new-invoices    0b7714fe  busy                        desktop     ~/billing
```

Claude Code's own list covers one account on one machine, and the Claude apps show the sessions of one
account that have Remote Control switched on. Decurion covers all of them:

- **One list** over all machines and accounts. It also shows the sessions that are open in a terminal,
  in an editor or in the Claude Desktop app.
- **Why a session sleeps:** it finished, it waits for you, or it was cut off in the middle of a step. One
  that never sleeps says how long it has been idle.
- **Reading and messaging any session,** also on another machine: what it was asked, what it did, where
  a word came up. One that sleeps is woken for a message when you say so.
- **Starting, stopping and waking** sessions in the background, on this machine or another.
- **Back after a reboot:** the background sessions it interrupted start again by themselves, and one of the
  Desktop app can be taken on in the background.
- **JSON for everything,** so that other programs can build on it.

## Its role beside the harness

A coding agent's *harness* is the program that talks to the model, runs the tools, asks for
permission and keeps the conversation. Claude Code is one, Codex is another. Decurion is not a
harness, and replaces none. It is the layer above: it knows where your sessions are and reaches them.

```mermaid
flowchart LR
    you["You, or<br/>your program"] -->|agents| here
    subgraph laptop["Your laptop"]
        here["Decurion"] --> lc["Claude Code"]
    end
    here -->|"ssh, or the link"| there
    subgraph devbox["Another machine"]
        there["Decurion"] --> dc["Claude Code<br/>default account"]
        there --> dw["Claude Code<br/>work account"]
    end
    dc ~~~ room["#160;#160;#160;#160;#160;#160;#160;#160;#160;#160;"]:::none
    classDef none fill:none,stroke:none
```

| The harness | Decurion |
|---|---|
| thinks, runs tools, asks for permission | does none of that |
| owns the sessions, conversations and sign-ins | reads them, and writes nothing into the harness's folder |
| knows one account on one machine | finds, starts, reaches and brings back sessions on all of them |
| decides what a message may make it do | delivers the message, marked as sent by a program and not typed by you |

**The harness is Claude Code, and as a preview Codex.** Codex is off until your config names it, and nobody
has used it with an account yet: [what that means](docs/codex.md). All that is known of either sits in a folder
of its own under [`src/harness`](src/harness), and the rest of Decurion treats both the same.

## How it works

1. You type a command. Decurion works out which machine and session you mean.
2. On this machine it answers directly. For another one there are two ways:
   - **over ssh** it sends its own code together with the request, and the Node there runs it. That machine
     needs Node, Claude Code and ssh without a password prompt. It does not need Decurion.
   - **over [the link](docs/link.md)** it asks the Decurion there, by key and without ssh, once you have paired
     the two. It can look, read and message, as far as you allowed.
3. There it asks Claude Code for its sessions, with the commands Claude Code documents, and adds what
   Claude Code's own files say: why one sleeps, where it was started, what was said.
4. The answers of all machines come back as one list, for you as text and for programs as JSON.

There is no database and nothing to sign up for, and between two commands nothing runs. Two exceptions, both
only when you switch them on: `agents service install` on a machine brings its sessions back after a reboot, and
`agents link on` runs a small server on each machine that is to reach others or be reached without ssh. Both need
Decurion on that machine. What it remembers is a few files in
`~/.local/state/decurion`, such as "parked, with these notes".

### What can be done with a session

You can open a session that runs in the background in any terminal and take part in it. One that is
open in somebody's window belongs to that window. So Decurion works out for each session what is
possible from here, and tells you and your programs:

| `can` | In the background | In a terminal, an editor or the app | With |
|---|---|---|---|
| `read` it | yes | yes | `summary`, `search`, `read` |
| `message` it: Claude sees that a program sent it | yes, `--wake` when it sleeps | yes | `send` |
| `attach` to it in your terminal | yes | no | `open` |
| `prompt` it: you type, and it counts as your word | yes | no | your keyboard, after `open`; for Codex also `prompt` |
| `answer` its questions and permission prompts | yes | no | your keyboard, after `open`; for Codex also `answer` |
| `interrupt` its turn from outside | Codex only | no | `interrupt` |
| `stop` it, `wake` it | yes | no | `stop`, `wake` |
| mark it `done`, or parked | yes, asleep too | no | `done`, `park` |
| `take` it on in the background | it is there already | once it has ended | `take` |

There are exceptions, so the answer comes with every session in the JSON, here for one of the app:

```json
{"key":"devbox/work/0b7714fe-3c1d-4c55-9d0e-6a4be2f1c077","name":"new-invoices","origin":"desktop","activity":"working",
 "can":{"read":true,"message":true,"prompt":false,"answer":false,"attach":false,"stop":false,"done":false,"wake":false,"take":false,"interrupt":false},
 "elsewhere":[{"where":"remote-control","link":"https://claude.ai/code/session_01example"}]}
```

`key` names this session and no other. `elsewhere` is where else you can reach it: here you would
answer it in the Claude apps. (Shortened: see [all keys](docs/json.md#a-session).)

`can` is tested, not guessed: for each kind of session a test tries everything in the table and
compares. It runs with the real Claude Code too, where the app and the editor are played by the test.

## Install

You need Node 22 or later and Claude Code 2.1.299 or later, on Linux, macOS or
[Windows](docs/windows.md).

**It is not on npm yet.** A package of this name there would not be ours, so install it from here:

```bash
curl -fsSL https://raw.githubusercontent.com/christiandesantis/decurion/main/install.sh | sh
```

In PowerShell on Windows:

```powershell
irm https://raw.githubusercontent.com/christiandesantis/decurion/main/install.ps1 | iex
```

Then see whether all is there:

```
$ agents check
laptop  ok  Claude Code 2.1.358 at /home/ada/.local/bin/claude
        default  signed in
```

Up to 0.2.0 it was called session-herd. If you have that,
[remove it first](docs/configuration.md#coming-from-session-herd).

When npm's global folder is not yours to write to, `install.sh` installs into `~/.local`. Run either
again to update. Both take the package of the latest release, compare it with its checksum and hand it to
npm.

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

A session you start this way works with the permission mode your Claude Code settings give it. When it
has a question or needs a permission, it waits, and `agents ls` says so. You answer with `agents open`,
or in the Claude apps when it has Remote Control. `agents send` cannot answer for you: Claude treats
such a message like a colleague's, not like your word.

After a night with a reboot in it:

```
$ agents summary nightly-import
nightly-import  77b0d2f1  on devbox, default account
status   asleep 9h, interrupted
asked    Import the March invoices and tell me what does not add up
cut off  in Bash: npm run import -- --month 2026-03 (it may or may not have finished)
folder   /home/ada/import
turns    4; agents read --host devbox 77b0d2f1 --turns 3-4

last message (turn 4, 2026-12-30 03:00 UTC):
  February is in. Two invoices have no customer; I put them aside. Starting on March.
```

| To | Commands |
|---|---|
| see everything | `ls`, or `watch` to follow it |
| look into one | `summary` first; `search` and `read` for its conversation; `peek` for its screen |
| start and carry on | `new`, `open`, `send`, `wait`, `wake`, and `take` for a session of the app or a terminal that ended |
| put one aside | `stop` ends it. `park` also notes that there is work left, `done` that there is none. The conversation is always kept |
| set up | `check`, `trust` (opens Claude Code's own question about a folder), `service install`, and `link` and `pair` for another machine |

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
start on it. A host is anything ssh reaches without asking for a password; its accounts come from its
own config file. Every command works on the sessions of another host as on those here, `agents open`
too. Then `agents check`. All settings: [docs/configuration.md](docs/configuration.md).

**Without ssh:** `agents link on` on two machines, `agents pair` on the one that is to be reached, and the text
it prints on the other. Both show the same number, you say yes, and what it may: see the list, read what was
said, send messages. It works behind routers and without an account, goes one way only, and `agents unpair` takes
it back at once. The connection is [iroh](https://github.com/n0-computer/iroh) and goes through a relay, which sees
who talks to whom but not what. What that means, step by step: [docs/link.md](docs/link.md).

## For programs

Every command takes `--json`. `agents watch` prints a line for each change, and `agents open --json`
gives what to run in a terminal of yours. The form is versioned: within a version keys are only added.
See [docs/json.md](docs/json.md).

## What it relies on, and its limits

- Claude Code's background sessions are a research preview. Most of what Decurion does uses commands
  that are documented; some details come from files that are not. [DESIGN.md](DESIGN.md) lists each.
  When such a file changes, that detail is missing until Decurion is updated, and the command still works.
- It never answers a permission prompt, a trust question or a sign-in by itself. For Codex you can give your
  answer through `agents answer`; a session that tries it is refused. A message of `agents send` is never
  passed off as typed by you.
- Sessions that are not in the background can be read and messaged, but Decurion cannot open, answer or
  stop them. One thing Claude Code does allow from outside: a
  [hook](https://code.claude.com/docs/en/hooks#permissionrequest) in your own settings can answer the
  permission prompts of any session. Decurion sets up none, because every program of yours could then answer.
- Why a session of the app, a terminal or an editor ended is often not known, because they leave no
  reason. Decurion then says so.
- Codex is a preview: tested on Linux and macOS with a stand-in for its API, never with an account, and not
  there on Windows. [Ten steps](docs/codex.md#ten-steps-if-you-have-an-account) would tell us the rest.
- It was developed on Linux. On macOS and Windows it is tested in CI, there also with the real Claude
  Code and a stand-in for its API, but nobody uses it there every day yet.
- The link is new. It was tried in CI on Linux, macOS and Windows, and in containers behind routers, with sleep, a
  killed server and no UDP. Nobody has used it for days yet, on a real laptop or behind a real router at home. On
  Windows it runs only while a window is open. A machine that hangs is given up after 25 seconds, or 60 for a
  conversation, a search or a message, and the other machines are shown all the same.
- Not tried yet with the real app or editor: sending a message to a session of the Desktop app, taking one on, sessions
  that app runs on its own computer, and VS Code. Listing sessions of the app was tried.
- Several accounts are for keeping things apart, such as work and private. Decurion does not move work
  to another account when one reaches its limit, and will not.

## What comes next

None of this works yet, and there are no dates.

- **Running one task to its end:** a time limit, a log with secrets masked, and waiting until a usage
  limit has reset.
- **Notifications** through named channels, with as many Telegram bots as you like.
- **Automations:** a task that starts by the clock or by an event, written in one readable file.

## About

In the Roman army, a decurion led a small troop, at first of ten.

This project is not connected with [decurion-dev/decurion](https://github.com/decurion-dev/decurion),
another tool for coding agents that has the same name. It is not affiliated with, endorsed by or
supported by Anthropic or OpenAI either: Claude and Claude Code are Anthropic's, Codex is OpenAI's, and this
uses the `claude` and `codex` you installed, with your own sign-in.

[How it is built](DESIGN.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) · MIT licence
