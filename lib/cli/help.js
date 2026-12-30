'use strict';

/** What `agents help` prints. */

const HELP = `agents: Claude Code background sessions from the command line

  agents [--account A] [--host H]   open Claude Code's agent view
  agents ls [--all] [--unfinished] [--ended] [--origin O] [--last-message] [--subagents]
                                    every session. Sleeping ones that may have work left come
                                    first, with how long they have slept and why; ones marked done
                                    only with --all. --unfinished lists only the first kind.
                                    --ended adds the conversations of sessions that ended and that
                                    Claude Code no longer lists. --origin keeps one of background,
                                    terminal, desktop, editor, script, cloud and unknown.
                                    --last-message and --subagents add those to --json
  agents watch [--interval SECONDS] [--last-message] [--subagents]
                                    one JSON line for each change to a session, until stopped
  agents new [prompt] [--project P | --path DIR] [--name N] [--worktree W] [--model M]
             [--effort E] [--remote-control | --no-remote-control]
                                    start a background session, in this folder unless told
                                    otherwise, or in the config's defaultFolder when this one is the
                                    home folder. A prompt that starts with a dash goes after --
  agents new --from <name|id> [prompt]
                                    a fresh session in the folder and account of a parked one, its
                                    first prompt pointing at that session's handoff
  agents trust [--project P | --path DIR] [--print]
                                    open Claude Code in a folder it does not trust yet, so you can
                                    answer its trust question; nothing is ever trusted for you
  agents open [name|id] [--print]   attach in this terminal, waking a sleeping session. No name:
                                    pick from a list. --print gives the command instead of running it
  agents summary <name|id> [--prompts N] [--full]
                                    what it is doing, needs and was asked, and its last message
  agents search <name|id> <words...> [--limit N] [--offset N] [--tools]
                                    turns that hold every word, newest first
  agents read <name|id> --turns A-B [--tools]
                                    those turns, text only (tool calls and results with --tools)
  agents peek <name|id> [--full] [--lines N]
                                    state, last message and recent screen
  agents send <name|id> <message...> [--verify]
                                    message a running session, marked as coming from another session
                                    and never as your own words; - reads the message from stdin
  agents stop <name|id>             stop a session; its conversation is kept
  agents park <name|id> [--note T] [--handoff PATH] [--dry-run]
                                    mark a session parked, with work left for later, and stop it
  agents done <name|id> [--note T] [--dry-run]
                                    mark a session done and stop it; ls hides it
  agents wake <name|id>             restart a sleeping session without attaching
  agents service install | uninstall | status [--dry-run]
                                    what brings sessions back after a reboot: systemd user units, or
                                    launch agents on macOS
  agents snapshot | boot [--dry-run]
                                    what those run
  agents version

  In place of <name|id> every command takes a session's key, which --json gives: host, account
  and conversation, never the same for two. All take --json (README, "JSON output"), --account
  NAME and --host NAME; accounts
  and hosts beyond this machine's own come from the config file. park and done take --self
  inside a session. A turn is a message that came into the conversation from outside (a prompt,
  another session's message, a notification, a slash command) and everything up to the next one;
  turns count from 1.

  Exit: 0 ok, 1 failed, 2 usage or config, 3 a host did not answer, 4 refused, 5 not found,
  6 Claude Code is missing, too old or not signed in.`;

module.exports = { HELP };
