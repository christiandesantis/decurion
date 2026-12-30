#!/bin/sh
# Install the agents command from GitHub with npm. Run it again to update.
#   AGENTS_REPO  the GitHub repository, as owner/name
#   AGENTS_REF   a tag, branch or commit (default: the main branch)
set -eu

repo="${AGENTS_REPO:-christiandesantis/decurion}"
ref="${AGENTS_REF:-main}"

fail() {
  echo "decurion: $1" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || fail "Node 20 or later is needed: https://nodejs.org"
command -v npm >/dev/null 2>&1 || fail "npm is needed; it comes with Node"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || fail "Node 20 or later is needed, this is $(node --version)"

prefix="$(npm prefix --global)"
# npm's own folder often belongs to root; ~/.local needs no sudo.
if [ ! -w "$prefix/lib/node_modules" ] && [ ! -w "$prefix/lib" ]; then
  prefix="$HOME/.local"
fi

# Up to 0.2.0 the package was called session-herd, and npm gives a command to one package only.
former="$prefix/lib/node_modules/session-herd"
if [ -e "$former" ]; then
  npm uninstall --global --prefix "$prefix" session-herd
fi

npm install --global --prefix "$prefix" "github:$repo#$ref"

# What that version installed to bring sessions back after a reboot runs from the folder that has just gone.
if grep -qsF "$former/" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/session-herd-boot.service"; then
  "$prefix/bin/agents" service install || echo "run this again to bring sessions back after a reboot: agents service install"
fi

echo "installed $("$prefix/bin/agents" version) as $prefix/bin/agents"
case ":$PATH:" in
  *":$prefix/bin:"*) ;;
  *) echo "add $prefix/bin to your PATH to run it as agents" ;;
esac
command -v claude >/dev/null 2>&1 || echo "Claude Code is not on your PATH yet: https://code.claude.com/docs/en/setup"
