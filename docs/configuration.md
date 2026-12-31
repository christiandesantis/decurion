# Configuration

Optional, and everything in it is off by default. The file is
`~/.config/decurion/config.json`, on Windows `%APPDATA%\decurion\config.json` (or under
`XDG_CONFIG_HOME`, or wherever `AGENTS_CONFIG` points). Write Windows paths with `/`, or with each
`\` doubled.

```json
{
  "remoteControl": true,
  "claude": "~/bin/my-claude",
  "projectsRoot": "~/code",
  "defaultFolder": "~/scratch",
  "defaultAccount": "mine",
  "accounts": [
    { "name": "work", "configDir": "~/.claude-work", "folders": ["~/client"] }
  ],
  "hosts": [
    { "name": "devbox", "ssh": "me@devbox.example", "flag": "d" },
    { "name": "travelbook", "away": true },
    { "name": "tablet", "reports": "~/reports/tablet.json" }
  ],
  "autoDoneAfterDays": 30,
  "link": { "relay": "https://relay.example" }
}
```

| Key | Default | What it does |
|---|---|---|
| `remoteControl` | `false` | Starts every session with Claude Code's Remote Control, so you can reach it from the Claude apps. It needs a claude.ai subscription login. `new --no-remote-control` leaves it out once |
| `claude` | the first on `PATH` | The `claude` to run, such as a script of yours that starts it. `AGENTS_CLAUDE_BIN` goes before it, but no variable of yours reaches another host over ssh, and its config file does |
| `codex` | the first on `PATH` | The `codex` to run. `AGENTS_CODEX_BIN` goes before it |
| `projectsRoot` | your home folder | Where `--project NAME` looks: a git checkout `NAME` in it, or a folder `NAME` one level further down |
| `defaultFolder` | none | Where `new` starts when you name no folder and are in your home folder, which can hold no session, or ask another host. A folder you are in is never exchanged for it. It has to be trusted like any other |
| `defaultAccount` | `default` | What your usual account is called, in place of `default` |
| `accounts` | none | More Claude Code config folders, each signed in to its own account (`CLAUDE_CONFIG_DIR=~/.claude-work claude auth login`). Sessions in an account's `folders` start on it; `--account` overrides that. Your usual one is not listed here. With `"harness": "codex"` it is an account of [Codex](codex.md), whose folder is `~/.codex` unless `configDir` says otherwise |
| `hosts` | none | Other machines, over ssh. A machine that you [paired](link.md) needs no entry; with one it stays a single row, and ssh does what the link may not. `ssh` is the destination (default: the name), `flag` a letter so `-d` means `--host devbox`, `hostnames` what the machine calls itself when that is not its name. `away` and `reports` are for [hosts you cannot always reach](#hosts-you-cannot-always-reach) |
| `autoDoneAfterDays` | off | `agents snapshot` marks sessions done that have slept this many days, never a parked one |
| `link` | the free relays of iroh | `relay` names the relay that [the link](link.md) uses, on both machines the same. It starts with `https://`, or with `http://` for an address in your own network. After a change, `agents link on` starts the link with it |

Another host needs Linux or macOS, Node, a signed-in Claude Code, and ssh that logs in without a
password prompt. It does not need this package, and it reads its own config file for its accounts.
Commands ask every host at once; one that does not answer is listed as unreachable and fails
nothing. A Windows machine can ask other hosts, but cannot be one of them.

## Hosts you cannot always reach

`"away": true` is for a machine that is often switched off or on the road. It is asked like the
others, but when it does not answer it is listed as `away` rather than as a fault, for programs too.

`"reports"` is for a machine you cannot connect to, or not from here. It names a file with what
`agents ls --all --json --host <its own name>` printed there; how the file gets here is up to you,
such as `scp` from a timer. Its sessions are listed as they were then, with the time of the report.
Nothing else works with them, but their Remote Control links do.

## Environment

| Variable | What it does |
|---|---|
| `AGENTS_CONFIG` | the config file |
| `AGENTS_STATE_DIR` | where marks, snapshots and logs are kept. Default `~/.local/state/decurion`, on Windows `%LOCALAPPDATA%\decurion-agents` |
| `AGENTS_CLAUDE_BIN` | the `claude` to run |
| `AGENTS_CODEX_BIN` | the `codex` to run |
| `AGENTS_HOST` | this machine's name |

## Coming from session-herd

Up to 0.2.0 this was called session-herd. npm gives a command to one package only, so remove the
old one first:

```bash
npm uninstall -g session-herd
curl -fsSL https://raw.githubusercontent.com/christiandesantis/decurion/main/install.sh | sh
agents service install     # only if you had installed the service
```

The install scripts do all three. Your config file and your state folder go on being used where they
are, under the old name. There is no need to move them.
