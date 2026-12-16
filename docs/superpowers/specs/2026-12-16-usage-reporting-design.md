# Usage and problem reporting — design

Approved by Jacob on 2026-12-16 (reporting on by default, with notice). Approach A (own Cloudflare Worker) chosen by Jacob, plus the
"Copy diagnostics" helper from approach C.

## Intent

Jacob built this app for Cornerstone and publishes it for other churches. Today he can't see whether anyone
else runs it, or where it hurts. He wants to know:

1. **How much it is used:** how many installs, how many are active, which versions, how many playlists.
2. **Issues and pain points:** sync failures, and the friction that never shows as an error, like playlists
   stuck on Needs review, songs that never match, or plans the app can't pick on its own.

Success: one private page that answers "how many churches are using this, and what's hurting them most?"
without Jacob ever learning who they are.

## Goals

- Each install sends **one anonymous report a day** to a Worker Jacob owns.
- The Worker stores the reports and shows Jacob a **private stats page**.
- Admins can see exactly what is sent and switch it off.
- A **Copy diagnostics** button gives people an easy way to describe a problem in their own words on GitHub.

## Non-goals

- No live crash alerts or emails to Jacob. Daily is enough for this app.
- No per-click or per-page tracking of people using the web UI.
- No third-party analytics (Google Analytics, Sentry, PostHog).

## Anti-goals (a failure even if it works)

- Anything that could identify a church or a person: names, emails, church or org name, PCO org id,
  Spotify user id, playlist names, plan titles, song titles, artists, error message text, URLs, hostnames,
  IP addresses or country.
- Reporting that breaks or slows the app. A failed send is silent and never retried more than once a day.
- Reporting that is hidden. The admin can always see the last report exactly as sent.

## Constraints (unchanged, still apply)

- Never write to Planning Center. Reporting only reads this app's own database.
- Outbound HTTP only from allow-listed modules (`eslint.config.js`); the reporting sender becomes one, like the
  update check (`src/server/updates/check.ts`).

## Approaches

- **A. Own Cloudflare Worker + D1 database (chosen).** Free tier, only Jacob sees the data, the report format
  is checked on arrival, and the stats page answers exactly his questions. Cost: one small extra service.
- B. Google Analytics / Sentry / PostHog: less to build, but a third party sees church server data, and the
  reports are built for websites, not this question. Rejected.
- C. No automatic reporting, only better "tell me" tools. Private, but says nothing about usage. Its
  **Copy diagnostics** button is kept as an add-on to A.

## Part 1 — the report the app sends

**When.** About 10 minutes after the app starts, then every 24 hours (setTimeout chain, like the scheduler,
plus a random 0–60 minute delay so installs don't all send at the same moment). If the last successful send
was under 20 hours ago (remembered across restarts), skip. One attempt per slot; failures are logged at
debug level and otherwise ignored.

**Where.** `POST https://<worker>/v1/report`, JSON body. The URL is a constant in the app;
`REPORTING_URL` env var overrides it for testing. **An empty URL means never send** (no request, no error).
The app work ships with the constant empty, so it can merge before the Worker exists; a one-line follow-up PR
sets the URL once Jacob has deployed. Worker name: `pco-playlist-sync-reports` (renamed with the app later).

**Body (version 1).** Counts only. "Last 24h" means since the previous report, capped at 7 days.

```jsonc
{
  "schema": 1,
  "installId": "uuid v4",            // random, made on first send, stored in <dataDir>/install-id; never derived from anything
  "appVersion": "0.0.0-beta.26",
  "updateChannel": "beta",           // stable | beta
  "runtime": "docker",               // docker | node (whether /.dockerenv exists)
  "arch": "arm64",                   // process.arch
  "installAgeDays": 12,              // days since the first user was created, rounded down
  "users": 3,                        // number of users
  "companionKeys": 1,                // number of active API keys
  "playlists": { "setlist": 2, "songbook": 1, "plan": 1, "disabled": 0 },
  "attention": {                     // playlists by state right now
    "ok": 3, "frozen": 0,
    "choose_plan": 0, "no_upcoming": 0, "waiting_for_songs": 1,
    "playlist_missing": 0, "connection_broken": 0, "sync_error": 0
  },
  "reviewQueue": {                   // song_matches with needs_review right now, by reason
    "low_confidence": 0, "close_call": 1, "no_match": 2, "explicit": 0,
    "pco_link_changed": 0, "other_arrangement": 0
  },
  "syncs": {                         // sync_runs finished in the period
    "runs": 24, "ok": 23, "partial": 1, "error": 0,
    "manual": 2, "api": 0,
    "playlistsUpdated": 3, "playlistsUnchanged": 90, "playlistsFailed": 1
  },
  "songs": {                         // song_matches created or changed in the period, by how they were matched
    "auto": 10, "pcoLink": 4, "manual": 1, "unmatched": 2
  },
  "errors": { "spotify_rate_limit": 1 },  // failed sync items in the period, by kind (see below)
  "settings": { "syncIntervalMinutes": 60, "skipWords": 2, "customThemes": 0, "themeIsDefault": true }
}
```

**Error kinds.** A fixed list, mapped from the error's class, never from its message:
`pco_auth`, `pco_rate_limit`, `pco_unavailable`, `pco_version`, `spotify_auth`, `spotify_rate_limit`,
`spotify_unavailable`, `spotify_account_mismatch`, `playlist_missing`, `network`, `other`. To make this
possible the sync stores the kind next to each failed item (new column `sync_run_items.error_kind`, migration
0005; older rows count as `other`).

Mapping (one function in the sync, no changes to the PCO or Spotify clients):
`PcoAuthError`/`PcoNotConnectedError` → `pco_auth`; `PcoRateLimitError` → `pco_rate_limit`;
`PcoVersionUnsupportedError` → `pco_version`; other `PcoHttpError` with status ≥ 500 → `pco_unavailable`;
`SpotifyAuthBrokenError` → `spotify_auth`; `SpotifyAccountMismatchError` → `spotify_account_mismatch`;
`SpotifyUnavailableError` or `SpotifyApiError` with status ≥ 500 → `spotify_unavailable`; `SpotifyApiError`
with status 429 → `spotify_rate_limit`; `PlaylistMissingError` → `playlist_missing`; a fetch `TypeError`
(connection failed) → `network`; anything else → `other`. (Claude's call.)

## Part 2 — consent and visibility in the app

**Default: on, with a clear notice and an easy off switch** (Jacob's choice).

- **New installs:** the last setup step shows a checked box, "Send anonymous usage counts to help improve the
  app", with a "What's sent?" link to the Settings section below.
- **Existing installs, after upgrading:** a one-time banner on the Playlists page: "This version sends
  anonymous usage counts once a day to help improve the app. No names, songs or plans are sent."
  Buttons: **OK** and **Turn off**. Reporting waits until an admin has seen this banner (dismissed it or
  turned it off), so nothing goes out from an upgraded install before someone was told.
- **Settings → General → Usage reporting** (owner and admins): an on/off switch, a one-line explanation, a
  link to the doc page, and **Show the last report**, which displays the last body exactly as sent and when.
- **Env var `REPORTING=off`** turns it off for good and hides the switch, the setup checkbox and the
  upgrade banner (for people who manage the app through Docker settings). The settings API reports
  `reportingForcedOff: true` so the UI knows. (Claude's call.)
- **Backups:** the install ID lives in its own file, `<dataDir>/install-id` (like `secret.key`), not in the
  database, so a backup never carries it: a restored copy on a new machine gets a new ID, and restoring a backup
  on the same machine keeps it. A downloaded backup also drops `reportingLastSentAt` and `reportingLastBody`.
  (Claude's call.)
- Turning it off or on writes an audit row (`settings.changed`, as usual).
- New settings: `reportingEnabled` (boolean, default true), `reportingNoticeSeen` (boolean, default false),
  `reportingLastSentAt` (number | null), `reportingLastBody` (the JSON | null).

## Part 3 — the Worker (`reporter/` folder in this repo)

- Cloudflare Worker + D1, its own `package.json` and `wrangler.toml`, TypeScript.
- **`POST /v1/report`:** checks the body against the version-1 shape (unknown keys rejected, every number an
  integer between 0 and 1,000,000, strings from fixed lists or short version strings). Bad shape → 400.
  At most one stored report per install per 20 hours (a second one → 429). Body limit 8 KB.
  Stores `{ receivedAt, installId, appVersion, body }`. Never stores the sender's IP or country.
- **`GET /`** — the stats page, behind a password (HTTP basic auth, password kept as a Worker secret):
  - Installs: active in the last 7 days, last 30 days, ever; new installs per week (last 12 weeks).
  - Versions in use (installs active in 7 days, by version) and stable vs beta.
  - Totals across active installs: playlists by type, users, Companion use.
  - Pain points: failed syncs by error kind; playlists needing attention by reason; songs waiting on review by
    reason; unmatched share of songs.
  - A table of active installs (short id, version, age, playlists, last seen, top problem) so Jacob can spot
    one install that's struggling.
- Reports older than 400 days are deleted daily (a Worker cron trigger).
- Tests for the Worker run in CI with the rest (`@cloudflare/vitest-pool-workers` or plain handler tests with
  an in-memory store; builder's call).

## Part 4 — Copy diagnostics (from approach C)

- **Settings → Logs** gets a **Copy diagnostics** button, and the footer's "Report a problem" link opens a
  new GitHub issue whose body is filled in with the same text.
- The text: app version, channel, runtime, arch, playlist counts, current Needs review reasons, and the last
  10 sync errors **as kind + time only**, under a heading telling people to describe what went wrong.
- Nothing is sent by the app: the person sees the issue text on GitHub and decides whether to post it.

## Part 5 — setup Jacob does once

1. Create a free Cloudflare account (Jacob does this; Claude never creates accounts).
2. In the `reporter/` folder: `npx wrangler login` (Jacob approves in the browser), then the setup commands in
   `reporter/README.md`: create the D1 database, set the stats-page password secret, deploy.
3. The deploy prints the Worker's address (`https://<name>.<account>.workers.dev`); that address goes into
   the app's constant, in the same PR, before it merges.

## Docs

- New `docs/usage-reporting.md`: what's sent (the body above), what's never sent, how to turn it off
  (Settings or `REPORTING=off`), where it goes and how long it's kept. Linked from the README, the setup step
  and the Settings section.

## Left to the builder

Exact copy and layout; the stats page's look (plain server-rendered HTML is fine, no framework); the Worker's
test setup; how the 20-hour limit is checked in D1.
