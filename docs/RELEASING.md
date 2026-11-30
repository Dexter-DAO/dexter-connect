# Releasing @dexterai/connect

Releases publish from GitHub Actions through npm Trusted Publishing. No npm token exists on any machine or in any secret.

1. Merge the version bump in `package.json` (and `package-lock.json`) into `main`.
2. Tag that exact `main` commit and push the tag:
   `git tag v<version> <main-commit> && git push origin v<version>`
3. `.github/workflows/publish.yml` checks that the tag matches `package.json` and sits on `main`. It then typechecks, tests, builds and packs once, and publishes that archive from the `connect-npm-production` environment with provenance. Last, it checks the registry and does a fresh install.

A version with a hyphen (`0.34.0-beta.1`) goes to the `next` tag; anything else goes to `latest`.

npm accepts publishes for `@dexterai/connect` only from this repository, this workflow file and that environment (npmjs.com → package → Settings → Trusted Publisher).
