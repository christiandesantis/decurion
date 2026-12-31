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

## What does not

- Whoever can run programs as you can do all that you can, with or without Decurion. So can a machine
  that you have given your ssh key.
- What Claude itself does with a message it was sent. Its own permissions decide that.
