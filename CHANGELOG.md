# Changelog

Versions follow semantic versioning. The JSON output has its own number, `schema`: see "JSON
output" in the README for what may change without raising it.

## Unreleased

- Every session has a `key` (host, account and conversation), which names it and no other, and which
  every command takes; an `origin`, which tells sessions of a terminal, the Claude Desktop app, an
  editor and scripts apart; `can`, which says what works with it from here; `elsewhere`, such as a
  Remote Control link; and `found`. The JSON is still `schema: 1`: nothing was taken away.
- `agents ls --ended` finds the conversations of sessions that Claude Code no longer lists, and
  `--origin` keeps one kind. The KIND column says `terminal`, `desktop` and so on for `interactive`.
- `agents open` and `agents wake` refuse a session whose conversation is open elsewhere, a shell
  command, and a session whose transcript is gone, which Claude Code would send its first prompt
  again. `agents boot` leaves shell commands alone.
- Config: `claude`, `defaultFolder`, `defaultAccount`, and for hosts `away` and `reports`.
- `agents service install` works on macOS, with launch agents.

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
