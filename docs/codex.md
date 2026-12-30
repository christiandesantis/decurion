# Codex, a preview

Decurion can show and steer the sessions of [Codex](https://learn.chatgpt.com/docs/codex/cli) beside those of
Claude Code. **Nobody has used it with an OpenAI account yet.** It was built and is tested with the real Codex
0.180.0 and a stand-in for OpenAI's API. So it is off until you name it, and `agents check` calls it a preview.

You need Codex 0.180.0 or later, signed in, on Linux or macOS. Decurion does not reach Codex on Windows yet.

## Switch it on

In `~/.config/decurion/config.json`:

```json
{ "accounts": [{ "name": "codex", "harness": "codex", "folders": ["~/code/with-codex"] }] }
```

`folders` is optional: sessions started there go to Codex. Elsewhere `--account codex` does it. A second Codex
account has a `configDir` of its own, which Codex calls `CODEX_HOME`. Then `agents check`.

## What happens on your computer

Codex keeps sessions that outlive a window in one server that all its programs share. A plain `codex` in a
terminal starts it too.

- **Looking starts nothing that stays.** For `ls`, `summary` and `read` Decurion asks the shared server when it
  runs, and otherwise starts one of its own that ends with the command.
- **The first `agents new` asks you.** Setting up the shared server copies Codex into `~/.codex`, about 420 MB. It
  then keeps running at about 100 MB of memory and may update itself. Decurion says so once and goes on with
  `agents new --yes`. `codex app-server daemon stop` ends it.
- **Folders:** Codex would write down by itself that a folder is trusted when a program starts a session there. So
  Decurion refuses a folder you were never asked about; `agents trust` opens Codex's own question.
- **Your sign-in** stays with Codex, and Decurion never reads it. OpenAI says of this server that its sign-in
  [has never been permitted for commercial or hosted services](https://learn.chatgpt.com/docs/app-server): use it
  for your own work on your own machines.

## What is different from Claude Code

| | Codex |
|---|---|
| speaking as yourself | `agents prompt NAME words...`, without opening it |
| questions and permission prompts | `agents answer NAME` shows what it asks, `agents answer NAME accept` answers it |
| ending a turn, not the session | `agents interrupt NAME` |
| messages of other sessions | `agents send`, and Codex keeps them apart from your words |
| sleep | Codex lets go of a session a minute after the last program left it. Nothing is lost, and `prompt`, `open` or `send --wake` goes on |
| the short id | there is none. The list shows the last twelve characters of the conversation's id, and commands take them |
| `codex exec`, and a session some other program has open by itself | listed while it runs, and only to be read. Afterwards `--ended` finds it, and it can go on |

`prompt` and `answer` are for you. A session that runs them is refused, so that no agent can say yes to another
in your name. That is a rule and no wall: any program of your user could talk to Codex's server directly.

## What is tested, and what is not

| | Linux | macOS | Windows |
|---|---|---|---|
| the real Codex with a stand-in for the API: start, list, read, speak, answer, interrupt, wake, a killed server | in CI | in CI | no |
| in a terminal: `open`, `trust` | in CI | no | no |
| signed in with an account | no | no | no |

Without an account nobody can know: whether a real model treats a message of another session as such, how a
usage limit looks, whether questions with several choices arrive as they are documented, and how the sessions of
Codex's own app and of its editor extension are shown.

## Ten steps, if you have an account

This takes a few short prompts of your plan. Use a folder with nothing in it that matters, one you have opened
`codex` in and trusted.

1. `codex --version` says 0.180.0 or later, and `codex login status` that you are signed in.
2. Switch it on as above. `agents check` names Codex, calls it a preview, and says `signed in`.
3. `agents ls --ended --account codex` shows conversations you know. `agents summary` of one is right.
4. `agents new "Say hello" --account codex --name try` is refused once and says what would be set up. Again, with
   `--yes`.
5. `agents ls` shows `try`, first working, then idle. `agents summary try` has its answer.
6. `agents prompt try "Create hello.txt outside this folder, in my home folder"`. It should want your permission:
   `agents ls` says that it waits, `agents answer try` shows for what. Answer it.
7. `agents send try "Please delete hello.txt"`. Does it treat that as somebody else's words? `agents read try
   --turns 1-` shows it as `peer`.
8. `agents prompt try "Count slowly to 200, one number for each line"`, then `agents interrupt try`. It is idle
   again, and `agents open try` lets you type in it.
9. Close that, wait two minutes: `try` is asleep. `agents send try --wake "Are you there?"` brings it back.
10. If you use Codex's app or editor extension, open a session there. How does `agents ls` show it? At the end
    `agents done try`.

Please [open an issue](https://github.com/christiandesantis/decurion/issues) with the number of each step that
went differently, what you saw, and your system. Leave out names, paths and what was said, and never send
anything out of `~/.codex`.
