# Releasing

npm gets a version from GitHub Actions, without a token, and publishes it only after a person has
approved it with two-factor authentication. Provenance, the proof of which commit it was made from, is
added by npm.

## A version

1. In a pull request: the version in `package.json`, and what changed in `CHANGELOG.md`.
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

npm can only trust a workflow for a package that exists, so a person creates it once. Do all of this in
one sitting: npm forgets a new trust that has not been used within two days.

You need the repository under its final name, an npm account with two-factor authentication, and Node
22.14 or later.

1. Take the name. This publishes a placeholder, `0.0.0-stage`, and nothing else:

   ```bash
   npx npm@11 login
   mkdir decurion-name && cd decurion-name
   echo '{ "name": "decurion", "version": "0.0.1", "description": "Coming soon", "license": "MIT" }' > package.json
   npx npm@11 stage publish
   npx npm@11 stage list decurion         # gives the id
   npx npm@11 stage reject <id>
   ```

2. Trust the workflow, for handing in and not for publishing by itself:

   ```bash
   npx npm@11 trust github decurion --repo christiandesantis/decurion --file publish.yml --allow-stage-publish
   ```

3. Release 0.3.0 as above, steps 2 to 4, and approve it at once.
4. On npmjs.com, in the settings of the package under Publishing access: "Require two-factor
   authentication and disallow tokens".

From npm's documentation: [trusted publishing](https://docs.npmjs.com/trusted-publishers),
[staged publishing](https://docs.npmjs.com/staged-publishing). None of this has been run yet.
