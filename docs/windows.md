# Windows

Every command works as in the [README](../README.md), but for these:

- `agents service install` is refused, with the code `refused`.
- A Windows machine cannot be one of the `hosts`, but it can be [paired](link.md) and asked over the link. There is
  no service for that yet: `agents link run` has to stay open in a window.
- From another program, run `node` with the path of `agents.js`, which is in `decurion/dist` in the
  folder `npm root -g` prints, and not `agents.cmd`: that one goes through `cmd.exe`, which reads
  `%`, `&` and quotes in a prompt as its own. Typed at a prompt, `cmd` and Windows PowerShell 5.1
  can lose double quotes inside an argument.
- When PowerShell says that running scripts is disabled, type `agents.cmd`, or allow them with
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- `--print` gives a line for PowerShell. Paths can be written with `\` or `/`, in any case.
- Claude Code is found on `PATH`, or where its installer, npm or WinGet puts it. A `claude.cmd` that
  is not npm's, pnpm's or yarn's is refused, because running it through `cmd.exe` would let a prompt
  be read as commands: set `AGENTS_CLAUDE_BIN` to `claude.exe`.

There was no Windows computer to develop this on. What has been tried:

| | |
|---|---|
| In CI, on Windows Server 2025, with the real Claude Code 2.1.358 from npm and from its installer, and a stand-in for its API | not signed in, `ls`, `new`, `summary`, `search`, `read`, `peek`, `send` from a terminal and from inside a session, `ls` and `can` for each origin, `stop`, `park`, `done`, `done --self`, `wake`, `snapshot`, `boot` after every process was killed, a second account from the config file, and the `argv` of `open` and `trust` in a pseudo-terminal |
| In CI, with a fake Claude Code, on Node 22, 24 and 26 | the test suite, `watch`, `open --print` in PowerShell, state files another program holds open |
| In CI | `install.ps1`, in Windows PowerShell 5.1 and in PowerShell 7 |
| Never | a signed-in account, a real answer from Claude, Remote Control, `agents` and `agents open` typed at a keyboard, ssh from Windows to another host, a restart of Windows, Windows 10 and 11, Windows on Arm |
