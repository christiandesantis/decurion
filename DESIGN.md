# Design

How Decurion is built, what it relies on, and which parts of that are Claude Code's documented
interface. The behaviour below was measured on Linux with Claude Code 2.1.332 to 2.1.358, and on Windows with
2.1.358.

## The map

A command goes down through these folders and its answer comes back up. Each uses only what is below
it.

| Folder | Its one job | Its files |
|---|---|---|
| `src/cli` | what a person or program types: one command line from start to exit status | `main` runs it, `args` reads it, `target` finds the session it means, `commands/` has the commands by purpose, `person` asks the person and refuses a session what only they may do, `message` writes what `send` sends, `terminal` and `output` are the two ends, `help` |
| `src/output` | what they get back | `json` picks every key by name, `text` and `link-text` are for people, `watch` compares one list with the next |
| `src/service` | what brings sessions back after a reboot, and what keeps the link running | `systemd`, `launchd` |
| `src/reach` | a request to a machine: this one directly, another over the link or over ssh, or from the list it sent | `index` chooses the way, `link`, `ssh`, `bundle`, `report`, and `bind` finds out which paired machine is a host of the config |
| `src/link` | one machine asking another without ssh: see [below](#the-link) | `worker` answers, `watchers` tells of changes, `view` names what is shown to who may not read, `client` asks and `join` gets this machine let in, both through `talk`, `calls` is what both know, `machines` are those that this one may ask |
| `src/host` | answering a request on the machine it is about | `index` takes it, `context` is this machine, `config`, `folders` (which folder, which account), `list`, `find`, `start`, `steer`, `read`, `reboot`, `autodone`, `check`, and `state`, which holds what Decurion itself remembers |
| `src/harness` | all that is known of the harnesses | `contract` is what one has to answer, `types` and `can` its words, and in `claude/` are `index` (the answers), `program`, `accounts`, `sessions`, `list`, `act` (start, stop, wake, message), `control` (its commands), `transcripts`, `turns`, `supervisor` and `lifecycle` (its log, and what we keep of it), `revive` (after a reboot), `inbox`, `on-account` (Windows only). In `codex/` are `index` (the answers), `program`, `wire` and `client` (the way to its server), `threads`, `turns`, `asks` (questions and answers), `trust` |
| `src/road` | the server of the link, and the way from a command to it | `server`, `control` (the door for commands), `road` (what is asked of a road), `load` (finding the second package), `keep` (keeps the worker running) |
| `src/gate` | who may ask this machine for what; knows nothing of sessions | `gate` decides, `envelope` signs, `keys`, `peers`, `pairing` lets a machine in, with `invitation` (the text) and `compare` (the number), `calls` (which right each needs), `worker` (the way there), `lines`, `pieces` (long answers), `limits` (strangers), `listen`, `log` |
| `src/util` | files, programs, text, errors; knows nothing of all this | |
| `link/src` | a package of its own: the road by key, over iroh | `index`, `door` (who may come in), `places` (for how many there is room), and `stream`, which makes a stream of Node out of a connection |

`src/agents.ts` only starts `src/cli/main.ts`. `test/bundle.test.ts` holds the folders to this order.

### What comes from outside

What another program or machine wrote is `unknown` to the compiler until it was looked at, and each
kind is looked at in one place, with the tools of `src/util/unknown.ts`:

| What | Where |
|---|---|
| Claude Code's lists, files and transcripts | `src/harness/claude`: what is usable is taken, the rest is left out |
| what a Codex server says, and its config file | `src/harness/codex`, in the same way |
| the config file | `src/host/config.ts`: refused with the name of the key that is wrong |
| what Decurion saved itself, perhaps in another version | `src/host/state.ts` |
| a request | `src/host/protocol.ts`: exactly that form, or it is refused. The types come from there |
| what another machine answers | the same forms, but read: see [Two versions](#two-versions) |
| the list a machine reports | `src/reach/report.ts` |

The types of the JSON are in `src/output/schema.ts` and go out with the package.

### What is built

`npm run build` makes `dist`, which is all that the package holds besides the documentation: `agents.js`,
the whole command in one file; `remote.cjs`, what is sent to another machine; `on-account.js`, a small
program for Windows; and `index.js` with the types. In a checkout `node src/agents.ts` runs without a
build, but what it hands to another process comes from `dist`.

### Another machine, with nothing installed

`src/host`, `src/harness` and `src/util` use each other and Node's own modules, and nothing else. So
they can travel. The build joins `src/host/main.ts` and all it needs into one script, `dist/remote.cjs`.
`src/reach/bundle.ts` reads it and `src/reach/ssh.ts` pipes it to `node -` there, with the request as
one base64 argument:

```
agents summary flaky --host devbox
  cli        reads the line
  reach      ssh devbox 'node - eyJvcCI6InN1bW1hcnkiLC...'  with the script on its stdin
    host       (on devbox) finds the session, asks the harness, prints one line of JSON
  output     prints it
```

The script is about 100 KB and is sent with every request. In return the other machine always runs
the version of the one that asks. It uses its own config file for its accounts and folders, and its
own state folder.

### A second harness

Everything else knows a harness only through `src/harness/contract.ts`, which has two parts:

| | What it is |
|---|---|
| `Harness` | the program: its name, version, accounts, whether somebody is signed in, which folders are trusted, and the session that a command runs in |
| `Sessions` | the sessions of one account, for as long as one command takes: list, read and start, and a call for each thing that can be done with one |

- **An account belongs to one harness.** Its name is unique on a host, so `key` needs no other part.
- **`can` is made by the harness,** beside the calls it promises. The commands look at `can` and at nothing
  else. What a harness never can has no function, and there are no functions that only refuse.
- **Every call may take its time.** Claude Code answers from files and commands at once; another harness
  may have to be connected to, which is why sessions are opened and closed.
- **A message is words and a sender,** and a session is opened with an argv that the machine it is on has
  made. How either looks to the harness, nobody else knows.
- **A person's own words** go through `attach` where a harness takes them only in a terminal, and through
  `prompt` and `answer` where it has a call for them. `direct` in a row says which of these is there, and the
  commands go by that. An answer names the question it is for, so it can never fall on a later one.
- **What only one harness has stays its own.** `class`, `job`, `sleep` and the short `id` are Claude Code's
  background sessions, and empty for all others. `rest`, `since`, `origin` and `can` are for everybody.

To add one: its id in `HARNESSES`, a folder that exports a `Harness`, and its line in
`src/harness/index.ts`. `ci/contract.ts` then tries what it promises, with its real program and a stand-in for
its API. The marks, the keys, the restart of the machine, the link and the output need no change.

## The link

A person's view of it is in [docs/link.md](docs/link.md).

```
laptop                                    devbox
agents ── socket ──> server ══ road ══> server: gate ── socket ──> worker ──> src/host
signs each call      gets the road                key, peers,       as the user whose
                                                  rights, log       sessions these are
```

**The server** (`agents link run`, which a service starts) holds the road, on both machines. The command asks its
own server for a road to a key, and then signs and speaks by itself, so the server only carries bytes. That way iroh
is loaded in the server and nowhere else. It is a package of its own, `link/`, pinned to one version, and it is
found beside this one. The main package has no dependency.

**The gate** (`src/gate`, which uses nothing but `src/util`, so that it can be read in one sitting) takes one
signed line, decides, and passes the call on. **The worker** (`dist/worker.js`) does it. They are
two programs so that they can be two users: then nobody who can run something as the worker, which every
agent can, is able to let a machine in, read the gate's key or change its log. The worker's folder belongs
to a group that both are in, and the worker is started with
`--shared`. `ci/two-users.ts` tries that with `dist/gate.js`, the gate as a program of its own. On a person's own
machine both are the same user, and the server keeps the worker running beside it.

- **A machine is its key,** Ed25519, whatever road leads to it. Each call and each answer is signed, so the
  two sides do not have to trust the road for more than hiding the content.
- **A call is good once:** for one minute by the gate's clock, and only for that run of the gate. A caller
  that does not know the time and the run is told them, signed, and asks again.
- **Rights** are given for each peer: `list` (that a session is there, its name, state and folder), `read`
  (whatever was said) and `message`. None holds another. Who may not read gets only what `view` names, so
  something new in a row reaches nobody by accident. A peer can be limited to accounts; it is not told of others.
- **Nothing starts or steers,** and a call that is not known needs a right that nobody has. The worker has a
  list of its own and looks at the right again.
- **What goes over it** is the call, the key of a session and what it can: nothing of how Claude Code does
  something. How a message reaches a session is up to the harness on that machine.
- **A message** says which machine it is from by the name this machine gave it, claims no permission mode,
  and says that it is not the person's. Nothing in it can end its own wrapper.
- **Taking a peer off** ends what it has open: the list is read again before every line that goes out. One
  that has not called for 30 days is off by itself.
- **Versions:** both sides name the oldest and the newest they speak. Without a common one, the answer says
  which to update. Within one, keys are only added, and [each reads the other](#two-versions).
- **`agents-link-1`** is what the two speak. It stands in every signature and in the name of the pipe on
  Windows, and is no name of this tool.
- **A road may be slow.** An answer of more than 4 KB is compressed and cut into pieces of 16 KB, each signed
  and each sent only if the peer may still have it. So a list of 150 sessions takes about a second at 45 KB a
  second, and an answer that takes long never looks like silence.
- **A road may go silent without a word.** Who asks gives up after 15 seconds without a sign of life and opens
  another one.
- **Signs of life are no answer.** A call has 25 seconds in all, or 60 for a conversation, a search and a message, as
  over ssh, and a watch 25 until its first list. The gate gives its worker 5 seconds less and then says that
  nothing answers there, so one machine that hangs or lies holds up no command for longer.
- **What another machine sends is bounded where it is read:** an answer by its size, before and after it is made
  large again, a list by its length, and a list that is followed by the size of one answer, however many changes
  come.
- **Strangers** share 64 places in front of the gate, and as many at the door of the road before that, and cannot
  take the place of a machine that is paired. When all are taken, whoever has waited longest makes room; at the door
  that is one of those who hold the most. An address with 30 wrong lines in a minute is not looked at for the rest
  of it. While nobody is paired, nobody gets an answer.
- **At the door** (`link/src/door.ts`) a paired machine is known by its key when a relay says it, and by the network it
  last came from when it comes directly. Either has places of its own. One that comes directly from a network it
  was never seen in is a stranger until its handshake is over, which takes a moment. A stranger has four places, by its
  key, its IPv4 address or the first half of its IPv6 address. A handshake cannot be broken off, so one that was given
  up still counts until it ends; there are never more than 256.
- **One connection for each call,** and one stream on it. The binding cannot break off a read or a write that is
  under way, but closing a connection does, together with all that has not arrived. So a machine that is taken
  back loses within half a second what is on its way too, which the gate alone could not reach.
- **Nobody is let in for nothing:** while nobody is paired and no invitation is open, a connection is refused
  before its handshake. A key that is not on the list is hung up on, but for the five minutes of an invitation.
- **Which way:** the link for what a right is named for, ssh for the rest, and never one in place of the other. A
  host of the config is taken for a paired machine only when it gave the same key over ssh (`bind`).
- **The door for commands** is a socket in the gate's folder and a token beside it. On Windows its name is made
  anew each time, because any user could take a known one first.
- **Following the list:** the whole of it once, then changes. The worker looks once for everybody and only
  while somebody follows. A sign of life every five seconds tells silence from a machine that is gone.
- **The log** (`calls.log`) has who, what, which session and how it ended; never what was said or searched
  for. Strangers get one line in a minute together.

### Pairing

A machine is let in by a person, in one direction, with a text that is pasted on the other machine:

```
agents-pair-1.<key of the machine that invites>.<code>[.<relay>].<check sum>
```

| Step | What for |
|---|---|
| The text names the key | so only that machine can answer, whoever is on the way. The check sum finds half a copy, nothing more |
| The other machine proves that it has the code, by an HMAC over both keys and the number of its request | the code itself does not travel, and a copied proof is worth nothing |
| Both make a number of six digits | the person sees that the machine which asks is the one where the text was pasted |
| The person says yes, and to which rights | only then it is on the list |

- **The code** has 12 signs, 60 bits. It holds for five minutes and for one machine. A wrong one uses nothing
  up, but an address has 30 tries in a minute.
- **Two machines with the same code** mean that somebody else has seen the text. Then neither gets in, and the
  person who invited is told so, also when the first one had asked already.
- **The number** is the Numeric Comparison of Bluetooth's Secure Simple Pairing ([Core Specification
  5.4](https://www.bluetooth.com/specifications/specs/core-specification-5-4/), Vol 2, Part H, 7.2.1), with its
  functions f1 and g (7.7.1, 7.7.2). The machine that invites sends a commitment first, then the other one
  its random number, and only then the first shows its own. So each is bound to its key and its number before
  it can know the digits, and nobody can search for a key that shows the same ones. Different from Bluetooth:
  the keys are the lasting Ed25519 keys of the two machines, and each shows that it holds its own by signing
  every line. `test/pairing.test.ts` holds the functions against the samples of the specification.
- **One way only.** The machine that was let in has let nobody in. Its own gate answers nobody for as long as
  its list is empty.
- **Leaving:** a machine may take itself off the list of another. That needs no right.

### Two versions

Over ssh the other machine runs the version that asks. Over the link each has its own. So an answer is read
and not only checked (`Form` in `src/util/unknown.ts`):

- A key that is missing gets its empty value, and a missing ability means no.
- A word that is not known becomes `unknown`, or the word that its list has for all others. Where there is
  none, only that thing is left out, such as a mark of a new kind.
- Keys that are not known are dropped, so nothing of them reaches the output.
- A session without so much as an account is left out, and the list says how many were. A search for one
  session is refused instead: with one of two matches gone, the other would look like the only one.
- What ends up in a command to paste (accounts, ids, keys) has to be a plain word.

A request is never read in this way. One that is half understood could do something else.

`test/versions.test.ts` holds this against answers of an earlier version and an invented later one, and
spoils every value of an answer once. Before a release, `test/recorded/record.ts` keeps what it answers.

Some of this follows how [T3 Code](https://github.com/pingdotgg/t3code) links machines: that a road is only
a hint, that each call names the right it needs, that links go one way and end when they are not used. No
code was taken.

## What it relies on

| What | Used for | Documented |
|---|---|---|
| `claude --bg`, `attach`, `logs`, `stop`, `respawn` | everything that acts | yes |
| `claude --resume <id> --bg` | `take` | yes; that a conversation which is open gets a copy is, its words in the output are not needed |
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

A session has a `key`, an `origin` and `can` ([docs/json.md](docs/json.md#a-session)). What can be done
with one is never worked out from its origin, which is there for a person to read.

**Key.** It names the conversation. A `/clear` in the terminal of a background session starts another one
(seen), so the key changes, and `formerKey` names the one it began with. While such a session sleeps, Claude
Code's list names the old conversation; the one it goes on with is `resumeSessionId` in its job, and that is
what counts here. Waking, stopping and a restart keep the conversation (seen).

The conversation's id is unique, but one conversation can be on two accounts or hosts, when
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
`test/model.test.ts` does to each kind what `can` says and what it does not. `ci/real-claude.ts
origins` does the same with the real Claude Code. What it is based on:

- An inbox is there when the registry file names a socket and `peerProtocol` 1. Claude Code
  documents that sessions of every kind have one, but for `--bare`. Whether a session's settings
  hold or refuse a message cannot be seen from outside.
- `claude attach` and `claude respawn` work on background sessions (documented). Both refuse one
  whose conversation another process has open (seen).
- When its transcript is gone, `respawn` runs its first prompt again (documented), and so did
  `attach` (seen). `respawn` runs a shell command again (seen).
- Claude Code has no command that answers a question or a permission prompt of another session, or
  stops one that is not in the background. A `PermissionRequest` hook in the settings can answer prompts
  of every kind of session (documented, seen), and whichever of it and the person is first counts. `agents`
  sets up none: any program of the same user could give the answer. Signals would end the process, but not cleanly, so
  `agents` sends none.

**Sleeping and ending.** Only background sessions sleep. One of the Desktop app over SSH stays, idle, until
it is archived there or the app was away for 30 days (documented), and takes its memory for as long; `since`
says for how long it has been idle, from its registry file. When the process of any but a background session
ends, nothing says why. What `rest` tells comes from two places: the last entry of the transcript, which can
be a question, a step without a result or a message without an answer, and a note of our own. `snapshot`
writes down which sessions run, and `boot` keeps from that what ran before the restart.

**Taking on.** `take` resumes a conversation that ended with `claude --resume <id> --bg`, which keeps its id
and with that the key. What keeps it from being open twice (all seen):

| When | What happens |
|---|---|
| something has it open, and its registry file says so | `take` refuses |
| something opened it in between | Claude Code starts a copy under a new id. It has no prompt, so it holds no words and asked no model; `take` sees the other id, removes the copy and refuses |
| the app opens it while it runs in the background | Claude Code refuses the app |
| the app opens it while it sleeps | it works, and the background session cannot be opened (`heldElsewhere`) |
| two programs hold it through stream-json, and neither is ours | nothing stops them |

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
| `claude stop` | `bg settled <id> (killed)` with no shutdown before it; until that line is there, `stopped` in the job's state | `stopped-by-hand` |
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

There is no way to make such a message count as the person's own words, on purpose: any program on the
machine could use it to pose as them.

On Windows the socket is a named pipe, which any user of the machine can connect to. Claude Code
therefore drops a connection whose first line is not `{"type":"auth","token":"..."}` with a key only
its own user can read. There are two such keys. The one for other sessions is in
`sessions/<pid>.<sha256 of the pipe name in lower case>.key`, as `peerToken`, and is the one used
here: a session that bypasses permission prompts still holds the message for a person. The other is
the session's own `CLAUDE_CODE_MESSAGING_TOKEN`; a message sent with it counts as coming from the
session itself and is not held, so `agents` never uses it.

`test/send-format.test.ts` looks for the parser in the installed Claude Code and fails when it is
gone.

## Codex

Measured on Linux with Codex 0.180.0 and a stand-in for its API, without an account. A person's view of it is
in [docs/codex.md](docs/codex.md).

`codex app-server` speaks JSON-RPC, and OpenAI [documents](https://learn.chatgpt.com/docs/app-server) it for
programs that show Codex. One that all programs of a user share is started by `codex app-server daemon start`
and listens on a socket in the folder of the account; its messages are WebSocket frames, which Node's own
WebSocket cannot send over such a socket, so `wire.ts` has the few lines for it. With what is seen, and not
documented:

| What | How |
|---|---|
| list, read, start, speak, answer, interrupt | calls of the server (documented) |
| a message of another session | `turn/start` with a `toolOutput` of the kind `delegation` and no input; Codex keeps it apart from what a person says (in its schema) |
| what a session asks | the server repeats its open questions to whoever joins the session (seen), so `ls` joins the ones that wait |
| which sessions another program has open | a file for each in `thread-writer-locks`, locked while it is (seen). One that was left by a crash is told apart by `/proc/locks` on Linux and by `lsof` on macOS |
| trust | `trust_level` in its `config.toml` (documented). Read only: starting a session in a folder writes a yes there by itself (seen), so nothing is started where nobody was asked |
| who a command runs in | `CODEX_THREAD_ID` in its environment (seen) |

- **Nothing is started for a look.** Without the shared server, a server of our own on stdin and stdout answers
  and ends with the command, in under half a second (seen).
- **Which sessions are listed:** those that the shared server has loaded, those another program has open, and
  the last hundred that were started or spoken to through Decurion, kept in its state folder. All the rest are
  conversations of the past, for `--ended`.
- **Asleep** means that no server has it loaded. The server lets go of a session a minute after the last program
  left it, so this is the usual state and nothing is lost by it.
- **Origin.** The server gives every session it holds the same source, whoever began it. So they are all
  `background`; only `codex exec` can be told apart, as `script`.
- **Ids** begin with the time, so two of the same minute look alike at the front. Lists show the end.
- **Windows** is refused: Node cannot open the kind of socket Codex uses there.

## Windows

- A process is a live session when its pid is and `tasklist` gives its program as `claude.exe`.
- Node refuses to run a `.cmd`, and running one through `cmd.exe` would need every prompt escaped
  for it, which cannot always be done. The shim npm, pnpm and yarn write names one `.exe`; that is
  read from it and run directly.
- `tasklist`, `ssh` and `claude` are run by their full paths, because Windows looks for a bare name
  in the current folder first.
- Claude Code writes trusted folders with `/`, and the case of a path means nothing.
- Replacing a file fails while another program has it open, so that is tried again for up to five
  seconds.
- `ci/real-claude.ts` runs the real Claude Code in CI, on Linux and macOS too, with
  `ci/stand-in-api.ts` as the Anthropic API and a made-up token, so there is no account and no
  credential.
