# Security

Decurion starts sessions, sends them messages and reaches other machines, so a fault in it can matter.

**Report one in private:** on GitHub, under [Security, "Report a
vulnerability"](https://github.com/christiandesantis/decurion/security/advisories/new). Please do not open
an issue for it. Say what an attacker could do, and how to see it, with made-up data and never with a
conversation, key or address of your own.

You get an answer there, and the fix is released before the details are public. The latest release is the
one that gets fixes.

## What counts

- A message, a prompt, a session's name, a transcript, a report file or the answer of another machine
  that makes `agents` run something, write somewhere, or pass off words as yours.
- A way around a question that Claude Code wants a person to answer: trust, a permission, a sign-in.
- Something that `agents` ends, overwrites or sends on without having been asked.
- [The link](docs/link.md): a machine that gets an answer without having been paired, or more than it was allowed,
  or still something after it was taken back; a way to be let in without the person's yes, or to make another
  number look right; a stranger who keeps a paired machine out;
  a paired machine that holds up `agents` here for longer than a call may take, or fills its memory.

## What does not

- Whoever can run programs as you can do all that you can, with or without Decurion. So can a machine
  that you have given your ssh key. That includes letting a machine in over the link: `agents pair` refuses a
  session, which is a rule and no wall.
- What a machine that you paired does with what you allowed it. `read` is everything that was ever said.
- That a relay sees which machines talk, when and how much. It can also stop carrying what they say.
- A flood that the network itself cannot take, or one from more than 64 networks at once. A paired machine still
  gets in through the relay and from the network it last came from; from a new one, directly, it may have to try again.
- What Claude itself does with a message it was sent. Its own permissions decide that.
