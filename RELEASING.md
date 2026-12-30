# Releasing

npm gets a version from GitHub Actions, without a token, and publishes it only after a person has
approved it with two-factor authentication. Provenance, the proof of which commit it was made from, is
added by npm.

## A version

1. In a pull request: the version in `package.json`, what changed in `CHANGELOG.md`, and what this version
   answers, for the later ones to be held against:
   `node test/recorded/record.ts > test/recorded/<version>.json`.
2. After the merge, on `main`: `git tag v0.3.0 && git push origin v0.3.0`. That starts
   `.github/workflows/publish.yml`. It can also be started by hand; choose the tag there, not a branch.
3. Look at what is waiting, and let it out:

   ```bash
   npx npm@11 login
   npx npm@11 stage list decurion         # gives the id
   npx npm@11 stage download <id>         # the very file, if you want to look into it
   npx npm@11 stage approve <id>          # asks for the second factor
   ```

   The same is on npmjs.com under Staged Packages, with a button.
4. `npm view decurion version`. Then publish the draft that the workflow left under
   [Releases](https://github.com/christiandesantis/decurion/releases), with the part of the changelog. It
   holds the same file as npm, with its checksum, and `install.sh` and `install.ps1` take it from there.
   Until the first such release they have nothing to install.

## The first time

It has two parts. The first one can be done days before the second, but not months: npm does not allow
a name to be kept only for later.

You need an npm account with two-factor authentication, and Node 22.14 or later. Paste the lines one after
the other. What they answer was read in npm's documentation and source, and has not been seen yet.

### Take the name

This hands in the real package and publishes nothing of it. npm itself then publishes a placeholder,
`0.0.0-stage`, and with that the name is taken.

| Line | What you see at its end |
|---|---|
| `cd "$(mktemp -d)" && git clone --depth 1 https://github.com/christiandesantis/decurion && cd decurion` | |
| `npm ci --ignore-scripts && npm run package -- out` | `.../out/decurion.tgz: 21 files, ... bytes, sha256 ...` |
| `npx npm@11 login` | it may ask to install npm 11 (`y`), then opens the browser: `Logged in on https://registry.npmjs.org/.` |
| `npx npm@11 stage publish ./out/decurion.tgz` | `+ decurion@0.3.0 (staged with id ...)` |
| `npm view decurion version` | `0.0.0-stage` |

Leave it like that: neither approve nor reject it. In the README, say that what npm has under this name is
only a placeholder, because `npm install -g decurion` now installs that.

### Release 0.3.0

Do this in one sitting: a new trust has to be used within two days. npm can only trust a workflow for a
package that exists, which is why the name comes first.

1. Clear the way, since a version cannot be handed in twice. `reject` asks for the second factor:

   | Line | What you see at its end |
   |---|---|
   | `npx npm@11 login` | `Logged in on https://registry.npmjs.org/.` |
   | `npx npm@11 stage list decurion` | the version that waits, with its `id` |
   | `npx npm@11 stage reject <id>` | `Staged package <id> has been rejected.` |
   | `npm view decurion version` | still `0.0.0-stage` |

2. Trust the workflow, for handing in and not for publishing by itself. Answer `y`, then the second
   factor:

   ```bash
   npx npm@11 trust github decurion --repo christiandesantis/decurion --file publish.yml --allow-stage-publish
   ```

   It ends with `Trust configuration created successfully for decurion with the following settings:`.
3. Steps 2 to 4 of "A version" above, and approve it at once.
4. On npmjs.com, in the settings of the package under Publishing access: "Require two-factor
   authentication and disallow tokens".
5. Now the package is there: put `npm install -g decurion` back into the README and
   `docs/configuration.md`, in front of the install scripts, and remove "not on npm yet". Delete this whole
   part, "The first time".

From npm's documentation: [trusted publishing](https://docs.npmjs.com/trusted-publishers),
[staged publishing](https://docs.npmjs.com/staged-publishing),
[names](https://docs.npmjs.com/policies/disputes). None of this has been run yet.
