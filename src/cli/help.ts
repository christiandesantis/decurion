/** What `agents help` prints. */

export const HELP = `agents: all your Claude Code sessions, on every machine and account (Decurion).
        Codex sessions too, as a preview: docs/codex.md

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
  agents check                      whether Claude Code is there, new enough and signed in, on every
                                    host and account
  agents new [prompt] [--project P | --path DIR] [--name N] [--worktree W] [--model M]
             [--effort E] [--remote-control | --no-remote-control] [--yes]
                                    start a background session, in this folder unless told
                                    otherwise, or in the config's defaultFolder when this one is the
                                    home folder. A prompt that starts with a dash goes after --. --yes
                                    agrees to what Codex sets up for its first session
  agents new --from <name|id> [prompt]
                                    a fresh session in the folder and account of a parked one, its
                                    first prompt pointing at that session's handoff
  agents trust [--project P | --path DIR] [--print]
                                    open Claude Code in a folder it does not trust yet, so you can
                                    answer its trust question; nothing is ever trusted for you
  agents open [name|id] [--print]   attach in this terminal, waking a sleeping session. No name:
                                    pick from a list. --print gives the command instead of running it
  agents summary <name|id> [--prompts N] [--full]
                                    what it is doing, needs and was asked, its last message, and
                                    the step it was cut off in
  agents search <name|id> <words...> [--limit N] [--offset N] [--tools]
                                    turns that hold every word, newest first
  agents read <name|id> --turns A-B [--tools]
                                    those turns, text only (tool calls and results with --tools)
  agents peek <name|id> [--full] [--lines N]
                                    state, last message and recent screen
  agents wait <name|id> [--timeout SECONDS]
                                    return once it works no more: it is idle, needs you, or sleeps
  agents send <name|id> <message...> [--wake] [--verify]
                                    message a session, marked as coming from another session and
                                    never as your own words. --wake wakes it first when it sleeps;
                                    - reads the message from stdin
  agents prompt <name|id> <words...>
                                    say something in a session as yourself. Only Codex takes that
                                    from a program; for Claude Code use agents open
  agents answer <name|id> [answer]  show what a session asks, or answer it as yourself. Codex only
  agents interrupt <name|id>        end the turn of a session, which stays open. Codex only
  agents stop <name|id>             stop a session; its conversation is kept
  agents park <name|id> [--note T] [--handoff PATH] [--dry-run]
                                    mark a session parked, with work left for later, and stop it
  agents done <name|id> [--note T] [--dry-run]
                                    mark a session done and stop it; ls hides it
  agents wake <name|id>             restart a sleeping session without attaching
  agents take <name|id> [--remote-control | --no-remote-control]
                                    go on in the background with a session of the Desktop app, a
                                    terminal, an editor or a script that has ended; ls --ended
                                    shows them. It keeps its conversation and its key
  agents pair [TEXT]                let another machine ask this one, without ssh: prints a text to paste
                                    there, shows a number to compare, and asks what it may. With the
                                    text of another machine: be let in there. Each pairing goes one
                                    way. --allow list,read,message answers the last question
  agents unpair <name>              take it back at once, on this machine and, if it answers, there
  agents link                       whether that works, who may ask this machine, what they did last,
                                    and whom this one may ask
  agents link on | off              switch it on, after saying what that means, or off
  agents link run                   the same in an open window, where there is no service (Windows)
  agents link allow <name> <rights> [--account A,B | all]
                                    change what a paired machine may do
  agents service install | uninstall | status [--dry-run]
                                    what brings sessions back after a reboot: systemd user units, or
                                    launch agents on macOS
  agents snapshot | boot [--dry-run]
                                    what those run
  agents version

  In place of <name|id> every command takes a session's key, which --json gives: host, account
  and conversation, never the same for two. All take --json (docs/json.md), --account NAME and
  --host NAME; accounts and hosts beyond this machine's own come from the config file, and paired
  machines from agents pair. --ssh asks a host over ssh that the link reaches too. park and
  done take --self inside a session. A turn is a message that came into the conversation from
  outside (a prompt, another session's message, a notification, a slash command) and everything
  up to the next one; turns count from 1.

  Exit: 0 ok, 1 failed, 2 usage or config, 3 a host did not answer, 4 refused, 5 not found,
  6 Claude Code or Codex is missing, too old or not signed in.`;
