# Contributing

Thanks for helping. This guide covers how to get set up, how the branches and releases work, and the rules that keep upgrades safe for people who run the app in their church.

## Ground rules

These are checked by tests and CI. Please do not work around them.

- **Planning Center is read-only.** Nothing may send a POST, PUT, PATCH or DELETE to Planning Center. The PCO client only has `get`. A test fails if a write appears.
- **Never explicit.** No track Spotify marks as explicit may reach a playlist. The last-line guard `assertNoExplicit` runs before every playlist write.
- **Network calls stay in a few places.** Lint bans `fetch` outside the PCO, Spotify, update-check and video-title modules.
- **The app name never contains "Spotify".** Describing that it works with Spotify is fine.
- **No real people or churches.** Use made-up names and `example.test` addresses in new tests, fixtures and docs.

## Set up

You need Node 24 and npm.

```sh
git clone https://github.com/jmheist/pco-playlist-sync.git
cd pco-playlist-sync
npm ci
```

Useful commands:

| Command | What it does |
|---|---|
| `npm run dev` | Runs the server with reload (set `DATA_DIR` to a scratch folder). |
| `npm run dev:web` | Runs the web UI dev server (Vite). |
| `npm run build` | Builds the server and the web UI into `dist/`. |
| `npm run lint` | ESLint. |
| `npm run typecheck` | TypeScript for the server and the web UI. |
| `npm test` | Unit, guard, integration and web component tests (Vitest). |
| `npm run e2e` | Builds, then runs the browser tests against mock Planning Center and Spotify servers. |
| `npm run test:contract` | Live contract tests (see below). Skipped without credentials. |
| `npm run check-compat -- <n>` | Checks the migration compat floor against a previous schema version `n`. |
| `npm run docs:screenshots` | Rebuilds the screenshots in `docs/images`. |

The first time you run the browser tests, install the browser: `npx playwright install chromium`.

## Branches and releases

```
feat/my-change  -->  dev  -->  main
fix/other-bug   -->
```

- `main` holds stable releases only.
- `dev` is where work comes together. Every merge into `dev` publishes a beta image (`X.Y.Z-beta.N` and `beta`).
- Make short-lived branches named `feat/...` or `fix/...` from `dev` and open a pull request into `dev`.
- When `dev` is ready, a pull request from `dev` into `main` promotes it. Before promoting, run the live contract tests by hand (Actions, **nightly**, **Run workflow**) and check they pass.
- `main` and `dev` are protected: pull requests only, and the required checks must pass.

### Conventional commits

Commit messages decide the next version number and write the changelog. Use:

```
feat: add songbook window setting
fix(sync): keep the playlist when the next plan is empty
docs: explain paste-back sign-in
feat!: drop the legacy export        (or a "BREAKING CHANGE:" footer)
```

`feat` raises the minor version, `fix` raises the patch version, a breaking change raises the major version. Other types (`docs`, `test`, `chore`, `ci`, `refactor`) do not release by themselves.

### How a release happens

1. Pull requests merge into `dev` and publish betas.
2. A pull request from `dev` into `main` promotes the work.
3. release-please opens (and keeps updated) a **release pull request** on `main` with the version bump and changelog. Merging it creates the tag and the GitHub release.
4. The release workflow runs the checks and the upgrade test, builds `linux/amd64` and `linux/arm64` images, and pushes `X.Y.Z`, `X.Y`, `X` and `latest`. It attaches `compose.yaml` and the installers to the release.

#### One-time: the first release is pinned to 0.1.0

`release-please-config.json` contains `"release-as": "0.1.0"` so that the first stable release is 0.1.0. **Remove that line right after 0.1.0 ships.** If it stays, every later release is still versioned 0.1.0.

#### Repository settings you need once

- **Branch protection** on `main` and `dev`: require pull requests, and require these checks:
  `checks / lint`, `checks / test`, `checks / e2e`, `checks / migration compat`, `checks / docker build and smoke test`, and `lint-scripts`. On `main`, also require `nightly-gate` (it now always passes; it is kept so the existing protection rule keeps working).
- **Secret `RELEASE_PLEASE_TOKEN`** (optional but recommended): a fine-grained personal access token, or a GitHub App token, with **Contents: read and write** and **Pull requests: read and write** on this repository. Without it, release-please falls back to the built-in token, and GitHub does not start workflows for pull requests and tags that the built-in token creates. The release pull request then gets no checks, so required checks never report and it cannot be merged without an override.
- **Contract test secrets** (Settings, Secrets and variables, Actions). The hand-run **nightly** workflow fails if any of these six is missing:
  `PCO_APP_ID`, `PCO_SECRET`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN`, `SPOTIFY_TEST_PLAYLIST_ID`.
  Use a Planning Center account and a Spotify account made for testing, and a Spotify playlist that exists only for the tests.

## What the CI checks mean

Every pull request into `dev` or `main` runs these. Run the same thing locally before you push.

| Check | What it does | Locally |
|---|---|---|
| `checks / lint` | ESLint and TypeScript. | `npm run lint && npm run typecheck` |
| `checks / test` | Unit, guard, integration and web tests. | `npm test` |
| `checks / e2e` | Browser tests against the built app and mock servers. | `npm run e2e` |
| `checks / migration compat` | Checks the compat floor, then runs the previous release's tests against the new schema. | `npm run check-compat -- <previous schema version>` |
| `checks / docker build and smoke test` | Builds the image, checks it is at most 300 MB, starts it, waits for it to report healthy and calls `/api/health`. | `docker build -t pps:test .` |
| `lint-scripts` | shellcheck on the shell scripts, hadolint on the Dockerfile, and a check that the compose files inside the installers match `compose.yaml`. | `node scripts/ci/compose-drift.mjs` |
| `nightly-gate` | Only on `dev` into `main` pull requests. Always passes; a reminder to run the live contract tests by hand first. | (none) |

The `dev` branch also runs an upgrade-and-rollback test (`scripts/upgrade-test.sh <old tag> <new image>`) and an arm64 build before it publishes a beta. They need Docker.

## Test levels

1. **Unit, guard and integration tests** (`npm test`). Vitest, with Planning Center and Spotify mocked at the HTTP level (`test/mocks`). Server tests run in Node and the web component tests in jsdom. Tests that touch the disk use a fresh temp folder.
2. **End-to-end tests** (`npm run e2e`, files in `e2e/`). A real browser drives the built app, started with a fresh data folder per test, against mock Planning Center and Spotify servers (`test/mocks/server.ts`). The mocks record unsafe calls (any PCO write, any removed Spotify endpoint, any explicit track written) and every test fails if there was one.
3. **Contract tests** (`npm run test:contract`, files in `test/contract/`). They call the real Planning Center and Spotify APIs to catch changes on their side. They run in CI only when started by hand (the **nightly** workflow), and skip themselves when credentials are not in the environment. To run them yourself, set `PCO_APP_ID`, `PCO_SECRET`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN` and `SPOTIFY_TEST_PLAYLIST_ID`. The Planning Center test only reads. The Spotify test writes only clean tracks, only to the test playlist, and empties it afterwards. It refuses to run if that playlist is not owned by the token's account.
4. **Migration compatibility** (`checks / migration compat`). See the next section.
5. **Upgrade and rollback** (`scripts/upgrade-test.sh`). Starts the previous release, creates data, upgrades, checks, rolls back, and checks again. Needs Docker.

## Database migrations

Anyone should be able to go back **one** release without losing data. So every release's database must still work with the previous release's code. This is the **expand/contract** rule:

- **Expand** in one release: add tables and columns (nullable, or with a default). The old code ignores them.
- **Contract** in a later release: remove things only after the release before has stopped using them.
- Never drop, rename or tighten something in the same release that stops using it. A rename takes two releases: add the new column and copy the data, switch the code to it, and only in the next release drop the old column.

Example: rename `mappings.label` to `mappings.title`.

| Release | Migration | Code |
|---|---|---|
| 1.4 | `0007_add_mapping_title.sql`: `ALTER TABLE mappings ADD COLUMN title TEXT;` then `UPDATE mappings SET title = label;` | Writes both, reads `title`. |
| 1.5 | `0008_drop_mapping_label.sql`: `ALTER TABLE mappings DROP COLUMN label;` | Does not touch `label` at all. |

Release 1.5 can drop the column safely because release 1.4's code already ignores it as a source, so rolling 1.5 back to 1.4 works.

### Files and the compat floor

- Migrations are SQL files in `migrations/` named `NNNN_description.sql`, numbered without gaps from `0001`. Separate statements with `--> statement-breakpoint`. Keep `src/server/db/schema.ts` in step with them. After the first release, **never edit an existing migration**. Add a new one. (`npm run db:generate` rewrites only `0001_init.sql` and is for the time before the first release.)
- `migrations/compat.json` maps a migration number to its **compat floor**: the oldest schema version whose code can still run on the database after that migration. A missing entry means the floor does not change. The database stores its schema version and floor. An app starts normally if the database's schema version is not newer than its own, or if the database's floor is not newer than its own schema version. Otherwise it starts in recovery mode.
- CI enforces the rule: `scripts/check-compat.ts` fails if this release's floor is above the previous release's schema version, because that would make the one-version rollback impossible. If you really need a breaking change, split it across two releases as above.
- Every migration run is preceded by an automatic backup.

## Planning Center API version

Every Planning Center request sends `X-PCO-API-Version: 2018-11-01` (`PCO_API_VERSION` in `src/server/pco/http.ts`). The header overrides whatever version the user's token is set to, so the app always gets the response shapes it was written for.

- **Finding out early.** Planning Center announces breaking changes on its [API News mailing list](http://eepurl.com/jempmE); a maintainer should be subscribed. The contract tests read the real API with the pinned version, so running them by hand before a stable release catches a retired version before that release ships.
- **What users see if it happens anyway.** Planning Center answers `400 unsupported_version_error`. The app raises `PcoVersionUnsupportedError`, stops the sync run without writing to Spotify, and the Playlists page tells people to update the app. Credentials and mappings are untouched.
- **Moving to a newer version.** Read Planning Center's changelog for Services between the two versions, change `PCO_API_VERSION`, update the fixtures in `test/fixtures/pco/` and the parsing in `src/server/pco/client.ts` for anything that changed, and run the contract tests against a real account. Ship it as a normal release; mention it in the release notes.

## Adding or recording fixtures

Mock data lives in `test/fixtures/`:

- `test/fixtures/pco/*.json`: arrays of Planning Center resources in JSON:API shape (`type`, `id`, `attributes`, `relationships`), loaded by `test/mocks/pco.ts`.
- `test/fixtures/spotify/*.json`: Spotify data, loaded by `test/mocks/spotify.ts`.

To add a new shape from the real API:

1. Make a read-only request with your own test account, for example `curl -s -u "$PCO_APP_ID:$PCO_SECRET" "https://api.planningcenteronline.com/services/v2/service_types"` (GET only). Do this by hand. Do not add tooling that sends writes.
2. Copy only the fields the app uses into the matching fixture file, in the same style as the existing entries.
3. **Replace everything personal or real**: names, email addresses, organization names, CCLI numbers that identify someone, tokens, and ids you do not need. Use made-up values.
4. Extend the mock in `test/mocks` if it has to answer a new path, and add a test.
5. If the new data changes what the browser tests see, update `test/mocks/server.ts` and `test/mocks/e2e-constants.ts` and run `npm run e2e`.

## Screenshots

The images in `docs/images` are made against the mock servers (no real accounts). To redo them after a UI change, run `npm run docs:screenshots`. The script is `scripts/docs/screenshots.spec.ts`. Keep each image under about 300 KB.

## Before you open a pull request

```sh
npm run lint && npm run typecheck && npm test && npm run e2e
```

All four should finish with no errors and no warnings. Describe what changed and why in the pull request, and use a conventional-commit title.
