# The link

Two of your machines reach each other by key, without ssh, an account or a password. Each machine has a list
of the machines that may ask it, and for what. ssh goes on working, and nothing of this runs before you switch
it on.

## Switch it on

On both machines, also on the one that only asks:

```bash
agents link on
```

The first time it asks for a second package, which holds code that is not ours ([see below](#what-others-see-and-what-it-costs)),
and prints the line that installs it. It comes from the release of the version you have. It is not on npm: a
package named `decurion-link` there would not be ours.

Then it says what the link means and asks once. From then on a small server runs, started by systemd or launchd.

On Windows there is no service yet. Start `agents link run` in a window and leave it open; closing the window
ends the link.

## Pair

On the machine that is to be reached:

```
devbox$ agents pair
On the machine that is to reach this one, run:

  agents pair agents-pair-1.wKx...

It works for five minutes and for one machine. ...
```

On the other one:

```
laptop$ agents pair agents-pair-1.wKx...
devbox has to show this number too: 418 203
```

Back on the first, compare the number, say whose machine it is, and what it may:

```
laptop asks to be let in, and has to show this number: 418 203
Does laptop show 418 203? [y/N] y
Is laptop a machine of your own? [y/N] y

laptop may ask this machine to:
  1 [x] list     see which sessions there are: names, states, folders
  2 [x] read     read whatever was ever said in them, passwords and keys too
  3 [x] message  send them messages, marked as coming from another machine
Enter to allow what is ticked, a number to change one, n for no:
```

For a machine that is not your own only `list` is ticked.

- **It goes one way.** Now `laptop` may ask `devbox`, and `devbox` nothing on `laptop`. For the other
  direction run `agents pair` on `laptop`.
- **Bring the text over in a way that nobody else sees.** Whoever has it can ask to be let in. If the number
  is another one, or you are told that somebody else had the text, say no, and send the next one another way.
- **A session cannot pair.** `agents pair` refuses inside one. That is a rule and not a wall: a program that
  runs as you can write the list itself.

## Use it

`agents ls` shows the sessions of paired machines, and `summary`, `search`, `read`, `peek`, `wait`, `watch` and
`send` work on them. Starting, stopping and opening sessions go over ssh for now.

When a host of your [config](configuration.md) is the same machine, it stays one row under its name: the link
is used for what it may do and ssh for the rest. It is recognised by its key, which `agents check` asks over
ssh. When the link fails, or a machine gives no answer within 25 seconds (60 for a conversation, a search or a
message), the command says so. It never goes over ssh in its place; `--ssh` does that when you
say so.

## Who may ask, and what they did

```
$ agents link
link     on, by the relay https://...
key      wKx...

May ask this machine:
  laptop  list, read, message; last asked 5m ago, read default/1c9e04ab-...: done

This machine may ask nobody. agents pair on another one makes a text for here.

agents unpair <name> takes one back at once.
```

| To | |
|---|---|
| take it back | `agents unpair laptop`: at once, with what it has open. On `laptop`, `agents unpair devbox` does the same and tells `devbox` |
| change what it may | `agents link allow laptop list`, and `--account work` limits it to an account |
| switch all of it off | `agents link off`. The pairings are kept |
| read more | `calls.log` in the folder of the gate has every call: who, what, which session, how it ended |

A machine that has not asked for 30 days is off the list by itself. `agents link allow` lets it ask again, and so
does a new pairing.

## What others see, and what it costs

- **iroh.** The way between the machines is [iroh](https://github.com/n0-computer/iroh), 12 to 19 MB of code
  that is not ours, in a package of its own. Only the server loads it. It encrypts from one machine to the
  other, and each proves its key.
- **A port.** The server listens on a UDP port and asks your router to open it. Behind it are only encrypted
  connections of iroh, which are refused while nobody is paired and no invitation is open.
- **A relay.** The first contact, and everything when there is no direct way, goes through a relay. It sees
  the addresses of your machines, which of them talk, when and how much, and cannot read it. Without a word of
  yours these are the free ones of iroh's makers, meant for trying and slow: about 45 KB a second.
- **What is published.** With those relays, the public key of the machine and its relay stand at
  `dns.iroh.link`.
- **A relay of your own.** `"link": { "relay": "https://relay.example" }` in the config of both machines. Then
  nothing is published. [How to run one](https://docs.iroh.computer/concepts/relays).
- **Memory:** about 130 MB for the server and what answers for it.

## What it does not protect from

- A program that runs as you, a session too, can use every right that this machine has on another one, change
  who may ask this one, and read its key. Give a machine that runs many agents few rights elsewhere.
- `read` is everything that was ever said in a session. A password that was once printed there is in it.
- Strangers cannot take the places that are kept for paired machines. While an invitation is open, somebody with many
  keys can hold up the machine that is just being paired: take the invitation back and make a new one.
- Whoever takes over a paired machine has its rights until you unpair it. What it sends is shown as the words
  of another machine, never as yours.

## Not tried yet

A real router at home, a real laptop lid, days of running, whether macOS asks about the local network, and
whether the firewall of Windows asks about the port. CI pairs two machines on Linux, macOS and Windows, and two
behind routers in containers.
