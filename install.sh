#!/bin/sh
# Install the agents command from a release on GitHub, with npm. Run it again to update.
#   AGENTS_VERSION  the version, such as 0.3.0 (default: the latest release)
#   AGENTS_FROM     where decurion.tgz and decurion.tgz.sha256 lie, for a copy of a release elsewhere
set -eu

releases="https://github.com/christiandesantis/decurion/releases"
if [ -n "${AGENTS_VERSION:-}" ]; then
  from="${AGENTS_FROM:-$releases/download/v${AGENTS_VERSION#v}}"
else
  from="${AGENTS_FROM:-$releases/latest/download}"
fi

fail() {
  echo "decurion: $1" >&2
  exit 1
}

command -v node >/dev/null 2>&1 || fail "Node 22 or later is needed: https://nodejs.org"
command -v npm >/dev/null 2>&1 || fail "npm is needed; it comes with Node"
command -v curl >/dev/null 2>&1 || fail "curl is needed"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail "Node 22 or later is needed, this is $(node --version)"

# All of it is here and whole before anything that is installed changes.
download="$(mktemp -d)"
trap 'rm -r "$download"' EXIT
for file in decurion.tgz decurion.tgz.sha256; do
  curl -fsSL --retry 3 -o "$download/$file" "$from/$file" || fail "could not download $from/$file"
done
node -e '
  const { createHash } = require("node:crypto");
  const { readFileSync } = require("node:fs");
  const [file] = process.argv.slice(1);
  const [expected] = readFileSync(`${file}.sha256`, "utf8").split(" ");
  process.exit(createHash("sha256").update(readFileSync(file)).digest("hex") === expected ? 0 : 1);
' "$download/decurion.tgz" || fail "the download is damaged: it does not have the checksum of the release"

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

npm install --global --prefix "$prefix" "$download/decurion.tgz"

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
