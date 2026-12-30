# decurion-link

The second package of [Decurion](https://github.com/christiandesantis/decurion). It lets two of your
machines reach each other by key, without ssh, an account or an open port. `agents link on` says when it is
needed and how to install it; by itself it does nothing. It is not on npm.

It holds one thing: [iroh](https://github.com/n0-computer/iroh), pinned to one exact version, with the little
that Decurion needs of it. iroh comes ready-built for your system, 12 to 19 MB of code that is not ours. That
is why it is a package of its own, and why only the server of the link loads it, never the `agents` command.
