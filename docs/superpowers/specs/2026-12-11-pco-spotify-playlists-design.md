# PCO → Spotify Playlist Sync — Design

Date: 2026-12-11
Status: Approved 2026-12-11
Working name: **PCO Playlist Sync** (placeholder; must not contain "Spotify", see §5)

## 1. Intent and why

Churches plan services in Planning Center Services (PCO). Worship teams, production crews and congregations want to listen to those songs on Spotify, but someone has to rebuild playlists by hand every week. This app keeps Spotify playlists in sync with PCO automatically.

Two audiences:

- **Band and production** — mostly use **Setlists**: exactly the next service's songs, in plan order, so they can rehearse.
- **Congregation** — mostly use **Songbooks**: a rolling collection of recent and upcoming songs, so people learn them.

The app is self-hosted (Mac or a Proxmox VM), open source on GitHub, and meant to be easy for other churches to install, upgrade and roll back.

## 2. Goals

1. Map any number of PCO service types (or specific plans) to Spotify playlists, each with a playlist type.
2. Sync automatically every hour, plus manual refresh of one playlist or all of them.
3. Always put a track on the playlist for every song, and make it quick to correct uncertain matches.
4. Simple web admin: connections, playlists, matching, users, settings, logs.
5. Simple install on macOS and Proxmox; one-step upgrade and rollback.
6. A public, well-documented GitHub repo with a clear release process.
7. Built so a Bitfocus Companion module can be added later without reworking the app.

## 3. Non-goals (v1)

- More than one PCO account or more than one Spotify account per install.
- Apple Music, YouTube Music or other streaming services.
- Email delivery (invites are links an admin copies and sends).
- Fine-grained permissions beyond owner/admin.
- The Companion module itself (the HTTP API it needs *is* in v1).
- Hosting the app as a multi-church cloud service.

## 4. Anti-goals (failure even if it "works")

- **Writing anything to PCO. Ever.** The app is strictly read-only against PCO. No create, update or delete calls of any kind.
- A playlist left empty or half-built because one song couldn't be matched.
- Playlists churning every hour when nothing in PCO changed.
- An upgrade that can't be rolled back, or that loses mappings or match choices.
- Mappings breaking because someone renamed a service type, plan or playlist.

## 5. Constraints

- **PCO read-only, enforced in code.** PCO credentials can't be limited to read-only, so the PCO client module only exposes GET requests. A unit test scans the PCO client and fails the build if any non-GET method is used against the PCO API.
- **One PCO account, one Spotify account per install.** Each church creates its own Spotify developer app (client ID/secret). Only the church's own Spotify account authorizes it, so Spotify's development-mode user cap is not an issue. The README walks through creating the Spotify app.
- **Spotify redirect URIs** must be HTTPS, except loopback IP literals like `http://127.0.0.1:PORT`. An install reached at a LAN IP (typical for Proxmox) can't use a plain-HTTP LAN redirect. See §9.3.
- **Spotify developer-mode rules change often.** They may require the developer app's owner to have Spotify Premium, and may limit search results or drop fields such as `popularity`. The builder verifies the current rules at build time. The README and setup wizard state any Premium requirement up front, and match scoring must work without `popularity`.
- **Spotify preview clips** (`preview_url`) aren't available to new apps. Listening to candidates uses the Spotify embed player instead.
- **Spotify brand rules** forbid "Spotify" in an app's name. The project name must not contain it.
- **Stable IDs everywhere.** Service types, plans, songs, arrangements and playlists are stored by their PCO or Spotify IDs. Names are display-only and refreshed on each sync.
- Runs on Apple Silicon and Intel Macs, and x86-64 Linux (Proxmox).

## 6. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Node + TypeScript server, React web UI, SQLite, shipped as a Docker image | Mac users install Docker Desktop/OrbStack first. One build runs identically everywhere. Same language as Companion modules. A rich, fast matching UI is easiest in React. |
| B | Python server with server-rendered pages, SQLite, Docker | More approachable for volunteer contributors. Clunkier review UI. Companion module would be a different language. |
| C | Go single binary with embedded UI | Easiest install (download and run). Slower to build, smallest contributor pool. |

The user picked **A**.

## 7. Concepts and data model

All entities are keyed by external IDs. Display names are cached and refreshed.

- **Connection** — the one PCO credential and the one Spotify credential (tokens encrypted at rest).
- **Service type** — PCO service type ID and cached name.
- **Playlist mapping** — one Spotify playlist managed by the app:
  - `type`: `setlist` | `songbook` | `plan`
  - `service_type_id` (setlist, songbook) or `plan_id` (plan playlist)
  - `spotify_playlist_id` (created by the app or an existing one the user picks)
  - `pinned_plan_id` (setlist only, optional)
  - `window_weeks_back` / `window_weeks_ahead` (songbook; defaults 8 / 4)
  - `enabled`, `visibility` (public/private, defaults private), name
  - state: `ok` | `needs_attention` (with a reason), `frozen` (plan playlists after their date)
- **Song match** — the chosen Spotify track for a PCO song:
  - keyed by **PCO arrangement ID**, with a fallback to PCO song ID when an arrangement has no choice yet
  - `spotify_track_id`, `source` (`pco_link` | `manual` | `auto`), `confidence`, `needs_review`, candidate list snapshot
- **User** — email, password hash, role `owner` | `admin`.
- **Invite** — single-use token, expires after 7 days, created by, used by.
- **Sync run** — start/end, trigger (`schedule` | `manual` | `api`), per-playlist result, songs added/removed, errors.
- **Audit log entry** — actor (user, system or API key), action, target, before/after, timestamp.

## 8. Playlist types

### 8.1 Setlist
- Holds the songs of the **current plan** of a service type, **in plan order**.
- The current plan is the earliest plan whose **last service time has not yet ended**. So Sunday's setlist stays through the last Sunday service, then rolls to next week's plan.
- **Pinning:** an admin can pin a setlist to a specific future plan. The pin releases automatically once that plan's last service time ends, and the setlist goes back to rolling.
- **Duplicate plans** means two or more plans of the same service type whose first service times fall on the **same calendar day** (in the PCO organization's time zone). Plans on different days are never duplicates. A midweek plan under the same service type is simply the next plan. When duplicates occur: the playlist keeps whatever it already has, is marked `needs_attention: choose plan`, and an admin picks one in the UI. The choice acts as a pin.
- **Next plan has no songs yet:** keep the previous plan's songs on the playlist until the next plan has at least one song, then switch. The dashboard shows "Waiting for <plan> songs". The same rule applies to plan playlists (an empty plan never empties its playlist).
- **No upcoming plan:** leave the playlist unchanged and mark it `needs_attention`.

### 8.2 Songbook
- Holds every distinct song that appears in any plan of the service type with a plan date from `window_weeks_back` ago through `window_weeks_ahead` ahead (defaults 8 and 4).
- One entry per song (deduplicated by the chosen Spotify track). A song is removed once no plan in the window contains it.
- Order (builder's call, see §14): newest plan first, songs in plan order within each plan, first appearance wins.

### 8.3 Plan playlist
- Holds one specific plan's songs, in plan order (e.g. Easter, a Night of Worship).
- Syncs until that plan's last service time ends, then becomes `frozen` and stops syncing. It's kept on Spotify as a keepsake and can be deleted from the app (that only deletes the mapping; the Spotify playlist stays unless the admin also unfollows it in Spotify).

### 8.4 Applying changes
- Each sync computes the desired ordered track list. If it equals what is on Spotify (compare track IDs and order against the playlist's current snapshot), **do nothing**.
- If it differs, replace the playlist contents (replace the first 100 items, then append the rest in chunks of 100).
- Setlists and plan playlists are replaced exactly. Songbooks are also replaced exactly, which handles both additions and removals; the diff is logged.
- If a manually added track is found on a managed playlist, it gets removed on the next change. The README states that managed playlists are owned by the app.

## 9. Integrations

### 9.1 PCO (read-only)
- Auth: a PCO **Personal Access Token** (application ID + secret) entered in the setup wizard. This is simplest for a single-account install. OAuth isn't needed.
- Data read for each relevant plan: plan dates and plan times; items of type song with song (title, author, CCLI number, ID), arrangement (name, ID, BPM, meter), key, item sequence; attachments and links on the arrangement and song (Spotify, YouTube, Apple Music, other URLs).
- Polling respects PCO rate limits (back off on 429).
- **Write guard:** the PCO client exposes only `get` and `list` helpers, and a test fails if `POST`, `PATCH`, `PUT` or `DELETE` appears in the PCO module.

### 9.2 Spotify
- Auth: Authorization Code with PKCE, scopes: `playlist-read-private`, `playlist-modify-private`, `playlist-modify-public`, `user-read-private`.
- Creates playlists in the connected account when a mapping asks for a new one. Default name: `"<Service Type> – Setlist"`, `"<Service Type> – Songbook"`, or the plan title. Editable.
- Respects `Retry-After` on 429. Refreshes tokens automatically and marks the connection broken (UI banner, audit entry) if the refresh fails.
- The builder should check the current Spotify Web API endpoint names for playlist items when implementing, since Spotify has renamed some of them.

### 9.3 Spotify sign-in from a LAN install
Two supported paths, both in the setup wizard:
1. **HTTPS** — if the admin reaches the app over HTTPS (their own reverse proxy, or the app's optional built-in self-signed certificate), the normal redirect works. Register `https://<host>:<port>/callback/spotify`.
2. **Paste-back (default for plain HTTP)** — register `http://127.0.0.1:8888/callback`. After approving in Spotify, the browser lands on a page that fails to load. The admin copies the address-bar URL and pastes it into the wizard, and the app finishes the exchange. The wizard shows this with a screenshot.

## 10. Song matching

**Never explicit.** No track Spotify marks explicit is ever added to any playlist, by any path:
- explicit search results are discarded before scoring;
- a PCO link or saved choice that points to an explicit track is rejected and the song flagged `needs_review: explicit`;
- the review screen hides explicit candidates and manual search filters them out;
- the sync step checks the final track list and refuses to write any explicit track (a last line of defence, covered by tests).

If no clean version exists, the song is left off and flagged.

For each song item in a plan, the app gathers everything PCO has: title, author, CCLI number, arrangement name, key, BPM, and all links on the arrangement and the song.

Resolution order:
1. **Manual choice** made by an admin for this arrangement (then for this song) → use it. A manual choice beats a PCO link. The match record stores the PCO link value that existed when the choice was made. If that link later changes in PCO, the new link wins and the song is flagged `needs_review: PCO link changed`.
2. **Spotify link on the arrangement** (or on the song if the arrangement has none) → use it. Confidence high, no review.
3. **Previous automatic choice** for this arrangement (then for this song) → reuse it, so results don't flip between syncs.
4. **Search** Spotify:
   - queries: `track:<title> artist:<author>`, then title-only; plus titles pulled from YouTube/Apple Music links when present (from the URL/oEmbed title where available).
   - score candidates on title similarity (ignoring "Live", "(feat. …)", remaster tags), artist overlap with author, a match with linked video titles, and popularity as a tiebreak.
   - the top candidate is **always** used. If the score is below a threshold, or the top two are close, mark it `needs_review` and keep the top 5 candidates.
5. **No results at all:** the song is left off, marked `needs_review: no match`, and the playlist is still updated with the rest.

### Review screen
- A **Needs review** badge in the nav with a count.
- Each row: PCO details (title, author, CCLI, arrangement, key, BPM, links) next to up to 5 Spotify candidates (art, title, artist, album, length, embedded Spotify player), plus a search box for a manual search.
- **One click** chooses a candidate. The choice is saved for that arrangement, the affected playlists re-sync immediately, and the action is logged.
- Admins can also reopen any confident match from the playlist view and change it.

## 11. Users, auth and logging

- **Roles:** `owner` (exactly one) and `admin`. Both can do everything in the app. Only the owner can remove admins or transfer ownership. Nobody can remove the owner.
- **First run:** the setup wizard creates the owner account.
- **Invites:** an admin creates an invite link (single use, 7-day expiry) and sends it however they like. The invitee sets their own password.
- **Sign-in:** email + password (argon2id), secure HTTP-only session cookie, login rate limiting.
- **Recovery:** a server-side command (`docker exec … reset-owner`) resets the owner's password.
- **API keys** for Companion and scripts: created by admins, shown once, revocable, logged as the actor.
- **Audit log:** everything is recorded with actor, action, target, before/after and time: sign-ins (success and failure), invites, user changes, connection and settings changes, mapping changes, match choices, every sync run, and every playlist change (tracks added/removed). Searchable and filterable in the UI, exportable as CSV. Kept for 365 days by default (configurable).

## 12. Web UI

- **Setup wizard:** owner account → PCO token (test connection) → Spotify app credentials and sign-in → playlist mappings. In the last step the admin can map as many PCO service types (or specific plans) as they like. For each mapping they choose the type (setlist, songbook, plan) and then either:
  - **Pick an existing playlist:** a searchable list of the connected account's own playlists (name, cover, track count). Only playlists the account owns can be picked, since Spotify won't let the app edit anyone else's. Before saving, a confirmation says the app will replace that playlist's current tracks.
  - **Create a new playlist:** with the suggested name (editable) and visibility (private by default). It's created on Spotify when the mapping is saved.
  - A playlist can belong to only one mapping. Ones already in use are shown but greyed out.
- The same picker is used whenever a mapping is added or edited later on the Playlists page. Switching a mapping to a different playlist leaves the old playlist on Spotify untouched.
- **Dashboard:** each playlist with type, source, last sync, status, track count, **Refresh** button; a **Refresh all** button; banners for broken connections and items needing attention.
- **Playlists:** create/edit/delete mappings; pick service type or plan; create a new Spotify playlist or pick an existing one; pin a setlist to a plan; choose between duplicate plans; songbook window; visibility.
- **Needs review:** described in §10.
- **Logs:** sync runs and the audit log.
- **Users:** list, invite, remove, transfer ownership.
- **Settings:** sync interval (default 60 minutes), match confidence threshold, log retention, API keys, backups, update check, version info.

## 13. Operations

### 13.1 Packaging and install
- One Docker image published to GitHub Container Registry, multi-arch (`linux/amd64`, `linux/arm64`).
- Data (SQLite database, backups, secrets) lives in one mounted volume.
- **Mac:** README steps for Docker Desktop or OrbStack, plus a ready-to-use `compose.yaml`. An `install-mac.sh` checks Docker, writes the compose file, and starts it.
- **Proxmox:** an `install-proxmox.sh` one-liner run on the Proxmox host that creates a small Debian LXC (with a VM alternative documented), installs Docker and starts the app. Also documented: "already have a Linux VM with Docker" → just use `compose.yaml`.
- The scheduler runs inside the app process. No cron setup needed.

### 13.2 Branches, versioning and releases
- **Branches:**
  - `main` holds stable releases only;
  - `dev` is the integration branch, and every merge there publishes a beta;
  - short-lived `feat/…` and `fix/…` branches open PRs into `dev`;
  - when `dev` is ready, a PR from `dev` to `main` promotes it to stable.
  - Both `main` and `dev` are protected: PRs only, CI must pass.
- **Semantic versioning.** Conventional commits; `release-please` opens the release PR on `main` and writes the changelog. Merges to `dev` publish pre-releases (`X.Y.Z-beta.N`).
- **Images:** stable releases are tagged `X.Y.Z`, `X.Y`, `X`, `latest`. Betas are tagged `X.Y.Z-beta.N` and `beta`.

### 13.3 Upgrade and rollback (no data loss for one-version rollbacks)
- **Backward-compatible migrations (expand/contract).** Every release's schema must still work with the previous release's code. Columns and tables are added in one release and old ones removed no earlier than the next. Destructive changes are split across two releases. Renames are done as add + copy + later drop.
- **Upgrade:** change the image tag (or `latest`) and restart. On startup the app backs up the database (stamped with schema and app version), then runs migrations.
- **Rollback to the previous release:** set the older tag and restart. It runs against the newer schema with nothing lost.
- **Rollback further back:** if the schema is more than one release ahead of the app, the app refuses to start and offers to restore the matching pre-upgrade backup (`docker exec … restore-backup`, or an admin-page button while still on the newer version). It warns that changes made since that backup will be lost.
- **Enforced in CI:** see §13.5, migration compatibility tests.
- **Update check:** the admin page checks GitHub Releases daily and shows "new version available" with release notes. It never updates itself.

### 13.4 Companion-ready HTTP API
- A small authenticated REST API (API key in a header) that the web UI also uses: list playlists, refresh one, refresh all, get status, get needs-review count.
- A Companion module (Node/TypeScript) is a later project that calls this API.

### 13.5 Testing
PCO and Spotify are faked in all automated tests with recorded API fixtures and mock servers, so no test needs real accounts.

| Level | Where it runs | What it covers |
|---|---|---|
| **Unit** | locally (`npm test`, watch mode) and every CI run | plan selection (rolling, pinning, duplicates, empty next plan, frozen), songbook window, match resolution order and scoring, explicit filtering, diff/no-op logic, roles and invites, log entries |
| **Safety guards** | every CI run | PCO write guard (no non-GET calls against PCO); explicit guard (sync refuses to write an explicit track); owner can't be removed |
| **Integration** | locally and every CI run | API routes plus SQLite plus mock PCO/Spotify servers: full sync runs, rate-limit and retry handling, token refresh, Spotify paste-back sign-in |
| **End-to-end** | locally (`npm run e2e`) and every CI run | Playwright in a browser against the built app: setup wizard, create mappings, review and pick a match, refresh buttons, invites, logs |
| **Migration compatibility** | every PR | migrate a fixture DB to the new schema, then run the previous release's code and tests against it (one-version rollback); check that a backup restores cleanly |
| **Container smoke test** | PRs to `dev`/`main`, and before publishing | build the image, start it, health check, setup wizard loads |
| **Upgrade test** | before publishing a beta or stable release | start the last stable image with seeded data, swap to the new image, check data and sync, swap back, check again |
| **Live contract tests** | manually, and nightly on `dev` with repo secrets | real PCO (read-only) and a dedicated test Spotify account and playlist, to catch API changes early; never blocks a PR |

CI pipelines:
- **PR into `dev`:** lint, type-check, unit, guards, integration, e2e, migration compatibility, container smoke test.
- **Merge to `dev`:** all of the above, plus the upgrade test, then publish the beta image and pre-release.
- **PR from `dev` to `main`:** the full suite, plus the latest nightly live contract run must be green.
- **Release on `main`:** the full suite, upgrade test, then multi-arch build, publish the stable image and GitHub Release.

## 14. Calls made by Claude (check these)

- Owner recovery via a server command rather than email.
- PCO Personal Access Token instead of OAuth.
- Paste-back Spotify sign-in as the default for HTTP installs.
- New playlists private by default.
- Manual edits to managed playlists get overwritten.
- Songbook order: newest plan first.
- A manual match beats a PCO Spotify link, until that link changes in PCO.
- Duplicate plans = same service type, same calendar day.
- Match scoring doesn't depend on Spotify's `popularity` field.
- If no clean (non-explicit) version exists, the song is left off and flagged.
- Branching: `dev` → beta, `main` → stable, feature branches into `dev`.
- Live contract tests run nightly on `dev` against a dedicated test Spotify account. They don't block PRs, but must be green before promoting to `main`.
- Matches remembered per arrangement, falling back to per song.
- Log retention 365 days.
- Working name "PCO Playlist Sync"; must not contain "Spotify".

## 15. Left to the builder

- Framework choices within Node/TS (e.g. Fastify vs Express, Drizzle vs Kysely, React with Vite).
- Exact scoring formula and confidence threshold defaults.
- UI styling and layout.
- Test strategy beyond the PCO write guard (mock PCO and Spotify in tests).
- Exact install script implementation details.
