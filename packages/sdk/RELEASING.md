# Releasing @birr-rail/sdk

Versions follow [Semantic Versioning](https://semver.org). Every release has a dated section in [CHANGELOG.md](CHANGELOG.md).

## The first release, by hand

npm sets up trusted publishing on a package's own settings page, and its documentation does not say that this can be done for a package that has never been published. So version 0.1.0 is published from your machine, once:

1. On npmjs.com, turn on two-factor authentication for your account, and create the organization `birr-rail` (free for public packages).
2. Change `## 0.1.0 (unreleased)` in CHANGELOG.md to today's date, as `## 0.1.0 (YYYY-MM-DD)`. Commit and push, and wait for CI to pass.
3. From the repository root, build and check:

   ```sh
   pnpm install --frozen-lockfile
   pnpm turbo run build test --filter=@birr-rail/sdk
   cd packages/sdk
   node scripts/check-release.mjs 0.1.0
   ```

4. Pack it the way the tests do, and publish that file:

   ```sh
   pnpm pack
   npm login
   npm publish birr-rail-sdk-0.1.0.tgz --access public
   ```

   This version has no provenance statement: npm can only make one from a CI run.

5. Check it from an empty folder: `npm install @birr-rail/sdk`, then run the example in the README.

## Turning on trusted publishing

A new trusted publisher must complete a publish within 2 days or it expires, so do this when the next release is ready to go.

1. On npmjs.com, open `@birr-rail/sdk`, then **Settings**, then **Trusted Publisher**, and choose **GitHub Actions**:
   - Organization or user: `ahmeddin12`
   - Repository: `birr-rail`
   - Workflow filename: `release-sdk.yml`
2. Release as below.
3. Once that release has published, set the package to require two-factor authentication and disallow tokens. After that, only the workflow can publish.

## Every later release

1. Raise `version` in `packages/sdk/package.json` and `VERSION` in `packages/sdk/src/version.ts`; a test keeps the two equal.
2. Add a section to CHANGELOG.md: `## x.y.z (YYYY-MM-DD)`, with what changed for users.
3. Commit, push, and wait for CI to pass.
4. Tag that commit and push the tag:

   ```sh
   git tag sdk-vx.y.z
   git push origin sdk-vx.y.z
   ```

The **Release SDK** workflow then builds and tests the SDK. It checks that the tag, `package.json` and CHANGELOG.md agree and that the package holds only the build, README, LICENSE and CHANGELOG. Then it publishes with provenance.
