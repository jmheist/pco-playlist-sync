# PCO Playlist Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A self-hosted web app that keeps Spotify playlists (Setlist, Songbook, Plan) in sync with Planning Center Services plans, read-only against PCO, never adding explicit tracks.

**Architecture:** One Node/TypeScript process serves a Fastify JSON API, the built React UI and an in-process hourly scheduler. The sync logic is split into pure functions (plan selection, songbook window, scoring, diff) and thin adapters (PCO client, Spotify client, SQLite repositories), so most behaviour is unit-tested without the network. Shipped as one multi-arch Docker image with a `/data` volume.

**Tech Stack:** Node 24 LTS, TypeScript (strict), Fastify 5, Drizzle ORM + better-sqlite3, zod, @node-rs/argon2, React 19 + Vite + React Router + TanStack Query, Vitest, Playwright, msw (mock PCO/Spotify), Docker, GitHub Actions, release-please.

**Spec:** `docs/superpowers/specs/2026-12-11-pco-spotify-playlists-design.md`

## Global Constraints

- **PCO is read-only.** No POST/PUT/PATCH/DELETE against `api.planningcenteronline.com`, ever. Enforced by `src/server/pco/http.ts` exposing only `get` and by the write-guard test (Task 5).
- **Never explicit.** No track with `explicit: true` reaches Spotify via any path. Last-line guard `assertNoExplicit` runs before every playlist write (Task 13).
- One PCO account (Personal Access Token) and one Spotify account per install.
- Everything keyed by PCO/Spotify IDs. Names are display-only, refreshed each sync.
- App name must not contain "Spotify". Working name "PCO Playlist Sync", repo `pco-playlist-sync`, licence MIT.
- Default port `8888`. Spotify redirect URI `http://127.0.0.1:8888/callback` (paste-back flow) or `https://<host>:<port>/callback` when served over HTTPS.
- Spotify scopes: `playlist-read-private playlist-modify-private playlist-modify-public user-read-private`.
- Defaults: sync interval 60 min; songbook 8 weeks back / 4 ahead; invite expiry 7 days; log retention 365 days; new playlists private; match threshold 0.75, "close call" margin 0.05; 5 candidates kept.
- Roles: exactly one `owner`, any number of `admin`. Only the owner removes admins or transfers ownership. Nobody removes the owner.
- Migrations must be backward compatible with the previous release (expand/contract). Backup before every migration run.
- Branches: `main` (stable), `dev` (beta), `feat/*` / `fix/*` PRs into `dev`. Conventional commits.
- All data under `DATA_DIR` (default `/data`): `app.db`, `secret.key`, `backups/`.

## Review Focus

1. **Spotify sign-in revoked or refresh fails mid-sync** → connection marked broken, banner shown, no partial playlist writes, other mappings skipped cleanly. Test in Task 13.
2. **Spotify playlist deleted on Spotify after mapping** → that mapping goes `needs_attention: playlist_missing`, others still sync. Test in Task 13.
3. **Same song twice in one plan (reprise)** → setlist keeps both positions in plan order; songbook lists it once. Test in Task 13.
4. **Messy song data** (no author, no arrangement, parentheses, accents, "Live"/"feat." tags) → matching still produces a candidate and never throws. Test in Task 11.
5. **Time zones near midnight / DST** → duplicate-plan detection uses the PCO organization's time zone, rollover uses absolute end instants. Test in Task 7.

---

## File structure

```
package.json  tsconfig.json  vite.config.ts  vitest.config.ts  playwright.config.ts
eslint.config.js  Dockerfile  compose.yaml  .release-please-manifest.json  release-please-config.json
migrations/                     # drizzle-kit SQL + compat.json
src/shared/types.ts             # domain types shared by server and web
src/server/
  index.ts  app.ts  config.ts  cli.ts
  db/{schema.ts,client.ts,migrate.ts}
  backup/backup.ts
  secrets/crypto.ts  settings/settings.ts
  audit/audit.ts
  pco/{http.ts,client.ts}
  spotify/{auth.ts,client.ts}
  planning/{setlist.ts,songbook.ts,planPlaylist.ts}
  matching/{normalize.ts,score.ts,resolve.ts,videoTitles.ts}
  sync/{desired.ts,apply.ts,runner.ts,scheduler.ts}
  auth/{users.ts,sessions.ts,invites.ts,apiKeys.ts,guard.ts}
  routes/{setup.ts,connections.ts,mappings.ts,review.ts,sync.ts,logs.ts,users.ts,settings.ts,companion.ts}
  updates/check.ts
src/web/
  main.tsx  api.ts  App.tsx
  pages/{Login,AcceptInvite,Setup,Dashboard,Playlists,Review,Logs,Users,Settings}.tsx
  components/{PlaylistPicker,MappingForm,CandidateCard,Nav}.tsx
test/
  mocks/{pco.ts,spotify.ts}     # msw handlers + in-memory state
  fixtures/{pco/*.json,spotify/*.json}
  helpers/{db.ts,app.ts}
  contract/*.contract.test.ts
e2e/*.spec.ts
scripts/{install-mac.sh,install-proxmox.sh,upgrade-test.sh,check-compat.ts}
.github/workflows/{pr.yml,dev.yml,release.yml,nightly.yml}
docs/{setup-spotify.md,setup-pco.md,install-mac.md,install-proxmox.md,upgrade-rollback.md,companion-api.md}
README.md  CONTRIBUTING.md  SECURITY.md  LICENSE
```

## Shared types (`src/shared/types.ts`, created in Task 1, used everywhere)

```ts
export type PlaylistType = 'setlist' | 'songbook' | 'plan';
export type MappingState = 'ok' | 'needs_attention' | 'frozen';
export type AttentionReason =
  'choose_plan' | 'no_upcoming' | 'waiting_for_songs' | 'playlist_missing' | 'connection_broken' | 'sync_error';

export interface PlanSummary {
  id: string; serviceTypeId: string; title: string | null;
  firstTimeStart: Date; lastTimeEnd: Date; songCount: number;
}
export interface SongLink { url: string; kind: 'spotify' | 'youtube' | 'apple_music' | 'other'; source: 'arrangement' | 'song' }
export interface PlanSong {
  itemId: string; sequence: number; songId: string; arrangementId: string | null;
  title: string; author: string | null; ccli: string | null;
  arrangementName: string | null; key: string | null; bpm: number | null; links: SongLink[];
}
export interface SpotifyTrack {
  id: string; uri: string; name: string; artists: string[]; album: string;
  albumArtUrl: string | null; durationMs: number; explicit: boolean;
}
export type MatchSource = 'manual' | 'pco_link' | 'auto';
export type ReviewReason = 'low_confidence' | 'close_call' | 'no_match' | 'explicit' | 'pco_link_changed';
```

---

### Task 1: Repository scaffold and tooling

**Files:**
- Create: `package.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`, `src/shared/types.ts`, `src/server/config.ts`, `src/server/app.ts`, `src/server/index.ts`, `test/server/health.test.ts`, `LICENSE`, `.gitignore`, `README.md` (stub)

**Interfaces:**
- Produces: `loadConfig(env = process.env): Config` with `{ port: number; dataDir: string; publicUrl: string | null; logLevel: string }`; `buildApp(deps: AppDeps): Promise<FastifyInstance>`; `GET /api/health` → `{ status: 'ok', version: string }`.

- [ ] **Step 1:** `git init`, create `main`, commit an empty README, create `dev` from `main`, work on `feat/scaffold` off `dev`.
- [ ] **Step 2:** Add tooling. Scripts: `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:watch`, `e2e`, `test:contract`. Node engine `>=24`. TypeScript strict.
- [ ] **Step 3: Write the failing test** `test/server/health.test.ts`:

```ts
it('GET /api/health returns ok and version', async () => {
  const app = await buildTestApp();
  const res = await app.inject({ method: 'GET', url: '/api/health' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ status: 'ok', version: pkg.version });
});
it('loadConfig defaults', () => {
  expect(loadConfig({})).toMatchObject({ port: 8888, dataDir: '/data', publicUrl: null });
});
```

- [ ] **Step 4:** Run `npm test`. Expected: FAIL (module not found).
- [ ] **Step 5:** Implement `loadConfig`, `buildApp`, health route, `src/shared/types.ts` (as above), and `test/helpers/app.ts` `buildTestApp()`.
- [ ] **Step 6:** Run `npm test && npm run lint && npm run typecheck`. Expected: all pass.
- [ ] **Step 7:** Commit `chore: scaffold project`.

### Task 2: Database, migrations with compat floor, and backup-on-start

**Files:**
- Create: `src/server/db/schema.ts`, `src/server/db/client.ts`, `src/server/db/migrate.ts`, `src/server/backup/backup.ts`, `migrations/compat.json`, `scripts/check-compat.ts`, `test/server/db/migrate.test.ts`, `test/helpers/db.ts`

**Interfaces:**
- Produces:
  - Tables (Drizzle): `schema_meta(schema_version, compat_floor, app_version)`, `settings(key, value_json)`, `secrets(key, ciphertext)`, `users`, `sessions`, `invites`, `api_keys`, `service_types(id, name)`, `mappings`, `mapping_plan_choice`, `song_matches`, `sync_runs`, `sync_run_items`, `audit_log`. Columns per spec §7. `song_matches` has a unique index on `(pco_song_id, pco_arrangement_id)` and `pco_link_at_choice TEXT`.
  - `openDb(path: string): Db`
  - `SCHEMA_VERSION: number` (= number of migration files)
  - `migrate(db: Db, opts: { appVersion: string; backupDir: string }): MigrateResult` where `MigrateResult = { from: number; to: number; backupPath: string | null }`
  - `checkCompat(db: Db): { ok: true } | { ok: false; dbVersion: number; compatFloor: number }`: ok when `dbVersion <= SCHEMA_VERSION` or `compatFloor <= SCHEMA_VERSION`.
  - `createBackup(dbPath, backupDir, meta: { schemaVersion; appVersion }): string` (file name `app-<appVersion>-s<schemaVersion>-<iso>.db`), `listBackups(dir): BackupInfo[]`, `restoreBackup(dbPath, backupFile): void`
  - `migrations/compat.json`: `{ "<migration number>": <compat_floor> }`. A missing entry means the floor is unchanged.
  - `scripts/check-compat.ts <previousSchemaVersion>` exits 1 if the final compat floor is above `previousSchemaVersion`.

- [ ] **Step 1: Write failing tests:**
  - `migrate on empty db creates schema_meta at SCHEMA_VERSION and takes no backup`
  - `migrate on db at older version writes a backup before applying` (assert the file exists and is named with the old schema version)
  - `checkCompat refuses when db is newer and compat_floor > SCHEMA_VERSION`
  - `checkCompat allows db one version newer when compat_floor <= SCHEMA_VERSION`
  - `restoreBackup replaces db contents`
- [ ] **Step 2:** Run `npm test test/server/db`. Expected: FAIL.
- [ ] **Step 3:** Implement. Use drizzle-kit to generate `migrations/0001_init.sql`. Write a small migrator: apply files in order inside a transaction and update `schema_meta`. Use SQLite `VACUUM INTO` for backups. Enable WAL mode.
- [ ] **Step 4:** Run tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(db): schema, migrator with compat floor, backups`.

### Task 3: Secrets encryption and settings store

**Files:**
- Create: `src/server/secrets/crypto.ts`, `src/server/settings/settings.ts`, `test/server/secrets.test.ts`, `test/server/settings.test.ts`

**Interfaces:**
- Produces:
  - `loadOrCreateKey(dataDir): Buffer`: 32 random bytes in `secret.key`, mode 0600.
  - `SecretStore` with `get(key): string | null`, `set(key, value)`, `delete(key)`. Uses AES-256-GCM. Keys: `pco.appId`, `pco.secret`, `spotify.clientId`, `spotify.clientSecret`, `spotify.refreshToken`, `spotify.accessToken`, `spotify.accessTokenExpiresAt`.
  - `Settings` with typed `get<K>(k)` and `set<K>(k, v, actor)`. Keys and defaults: `syncIntervalMinutes: 60`, `matchThreshold: 0.75`, `closeCallMargin: 0.05`, `logRetentionDays: 365`, `orgTimeZone: 'UTC'`, `setupComplete: false`. `set` writes an audit entry (Task 4).

- [ ] **Step 1: Failing tests:** round-trip encrypt/decrypt; the stored ciphertext doesn't contain the plaintext; wrong key throws; settings return defaults; `set` persists and validates with zod (e.g. `syncIntervalMinutes` must be 15 to 1440).
- [ ] **Step 2:** Run. Expected FAIL. **Step 3:** Implement. **Step 4:** Run. Expected PASS.
- [ ] **Step 5:** Commit `feat: encrypted secrets and settings`.

### Task 4: Audit log

**Files:**
- Create: `src/server/audit/audit.ts`, `test/server/audit.test.ts`

**Interfaces:**
- Produces:
  - `type Actor = { kind: 'user'; userId: string } | { kind: 'system' } | { kind: 'api_key'; keyId: string }`
  - `audit(db, entry: { actor: Actor; action: string; targetType?: string; targetId?: string; before?: unknown; after?: unknown }): void`
  - `queryAudit(db, q: { action?: string; actorUserId?: string; targetId?: string; text?: string; from?: Date; to?: Date; limit: number; cursor?: string }): { items: AuditEntry[]; nextCursor: string | null }`
  - `exportAuditCsv(db, q): string`
  - `pruneAudit(db, retentionDays: number, now: Date): number`
- Action names are dotted verbs used across tasks: `auth.login`, `auth.login_failed`, `auth.logout`, `user.invite_created`, `user.invite_accepted`, `user.removed`, `user.password_reset`, `owner.transferred`, `settings.changed`, `connection.pco_set`, `connection.spotify_connected`, `connection.spotify_broken`, `mapping.created`, `mapping.updated`, `mapping.deleted`, `mapping.pinned`, `mapping.plan_chosen`, `match.chosen`, `sync.run`, `playlist.changed`, `apikey.created`, `apikey.revoked`, `backup.restored`.

- [ ] **Step 1: Failing tests:** writes and reads back with before/after JSON; filter by action and text; cursor paging returns stable order (newest first); CSV has a header and escapes commas and quotes; prune deletes only entries older than retention.
- [ ] **Steps 2–4:** run → implement → run.
- [ ] **Step 5:** Commit `feat: audit log`.

### Task 5: PCO read-only HTTP client, write guard, and mock PCO

**Files:**
- Create: `src/server/pco/http.ts`, `test/mocks/pco.ts`, `test/fixtures/pco/*.json`, `test/server/pco/writeGuard.test.ts`, `test/server/pco/http.test.ts`

**Interfaces:**
- Produces:
  - `createPcoHttp(creds: { appId: string; secret: string }, opts?: { baseUrl?: string; fetch?: typeof fetch }): PcoHttp`, where `PcoHttp = { get<T>(path: string, query?: Record<string,string>): Promise<JsonApiDoc<T>>; getAll<T>(path, query?): Promise<T[]> }`. It uses Basic auth, follows `links.next` for `getAll`, and on 429 waits `Retry-After` seconds and retries up to 3 times.
  - `test/mocks/pco.ts`: msw handlers backed by an in-memory `PcoMockState { org; serviceTypes; plans; planTimes; items; songs; arrangements; attachments }` plus `seedPco(state)`. **Any non-GET request to the PCO host fails the test** (handler throws).

- [ ] **Step 1: Failing write-guard test** (`writeGuard.test.ts`):

```ts
it('pco module only issues GET', () => {
  const src = readdirSync('src/server/pco').map(f => readFileSync(`src/server/pco/${f}`, 'utf8')).join('\n');
  expect(src).not.toMatch(/method:\s*['"](POST|PUT|PATCH|DELETE)['"]/i);
  expect(src).not.toMatch(/\.(post|put|patch|delete)\s*\(/i);
});
it('PcoHttp exposes only get and getAll', () => {
  const http = createPcoHttp({ appId: 'a', secret: 'b' });
  expect(Object.keys(http).sort()).toEqual(['get', 'getAll']);
});
it('no file outside src/server/pco references the PCO host', () => { /* grep src/ for planningcenteronline.com, only pco/ allowed */ });
```

- [ ] **Step 2:** Also write `http.test.ts`: paging across 3 pages; 429 with `Retry-After: 1` retried (use fake timers); 401 throws `PcoAuthError`.
- [ ] **Step 3:** Run. Expected FAIL. **Step 4:** Implement. **Step 5:** Run. Expected PASS.
- [ ] **Step 6:** Commit `feat(pco): read-only http client and write guard`.

### Task 6: PCO domain reads

**Files:**
- Create: `src/server/pco/client.ts`, `test/server/pco/client.test.ts`

**Interfaces:**
- Consumes: `PcoHttp` (Task 5).
- Produces `PcoClient`:
  - `getOrganization(): Promise<{ id: string; name: string; timeZone: string }>` (org `time_zone`)
  - `listServiceTypes(): Promise<{ id: string; name: string }[]>`
  - `listPlans(serviceTypeId: string, range: { from: Date; to: Date }): Promise<PlanSummary[]>`, sorted by `firstTimeStart` ascending. `firstTimeStart`/`lastTimeEnd` come from plan times of type `service`; fall back to `sort_date` when a plan has no service times. `songCount` = count of items with `item_type = 'song'`.
  - `getPlan(serviceTypeId, planId): Promise<PlanSummary>`
  - `getPlanSongs(serviceTypeId, planId): Promise<PlanSong[]>`, ordered by `sequence`. Includes song, arrangement and key. Links are collected from arrangement attachments, then song attachments (link URLs and media), with `kind` from the host: `open.spotify.com` → spotify, `youtube.com`/`youtu.be` → youtube, `music.apple.com` → apple_music.

- [ ] **Step 1: Failing tests** against the mock: plan with 2 service times → `lastTimeEnd` is the later one's end; plan with no times uses `sort_date`; songs come back in sequence order with arrangement fields; an arrangement Spotify link is classified `spotify`, source `arrangement`; an item with no arrangement → `arrangementId: null`; non-song items (headers, media) excluded.
- [ ] **Steps 2–4:** run → implement → run.
- [ ] **Step 5:** Commit `feat(pco): service types, plans, plan songs`.

### Task 7: Setlist and plan-playlist selection (pure)

**Files:**
- Create: `src/server/planning/setlist.ts`, `src/server/planning/planPlaylist.ts`, `test/server/planning/setlist.test.ts`, `test/server/planning/planPlaylist.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SetlistInput {
  plans: PlanSummary[];            // future-ish plans of the service type, ascending
  now: Date; timeZone: string;
  pinnedPlanId: string | null;
  chosenPlanIdForDuplicates: string | null;
  currentPlanId: string | null;    // plan whose songs are on the playlist now
}
export type SetlistDecision =
  | { kind: 'use'; planId: string; releasePin: boolean }
  | { kind: 'keep'; reason: 'choose_plan'; candidatePlanIds: string[] }
  | { kind: 'keep'; reason: 'waiting_for_songs'; waitingForPlanId: string }
  | { kind: 'keep'; reason: 'no_upcoming' };
export function decideSetlist(input: SetlistInput): SetlistDecision;

export type PlanPlaylistDecision = { kind: 'sync' } | { kind: 'keep_empty' } | { kind: 'freeze' };
export function decidePlanPlaylist(plan: PlanSummary, now: Date): PlanPlaylistDecision;
```

Rules (spec §8.1, §8.3):
1. If a pin is set and the pinned plan's `lastTimeEnd > now`, use it. If its end has passed, set `releasePin: true` and fall through to rule 2.
2. Candidates = plans with `lastTimeEnd > now`. If none → `no_upcoming`.
3. Group candidates on the same local calendar day (in `timeZone`) as the earliest one. If the group has more than one plan and `chosenPlanIdForDuplicates` isn't in it → `choose_plan`.
4. If the chosen plan has `songCount === 0` and `currentPlanId` is set and isn't that plan → `waiting_for_songs`. If `currentPlanId` is null and the plan has no songs → `waiting_for_songs` as well.
5. Otherwise `use`.

- [ ] **Step 1: Failing tests:**
  - `rolls after last service time ends` (now = 12:01 local after an 11:00–12:00 last service → next week's plan)
  - `stays on current plan during service` (now = 11:30)
  - `pin wins over rolling`; `pin auto-releases after pinned plan ends` (`releasePin: true`)
  - `two plans same local day → choose_plan with both ids`; `chosen duplicate is used`
  - `plans on different days are not duplicates`
  - **Review Focus 5:** `duplicate check uses org time zone`: two plans at 23:30 and 00:30 UTC that are the same day in `America/Chicago` → `choose_plan`, and in `Europe/London` → not duplicates. Also `DST weekend rollover` (US spring-forward Sunday) uses absolute instants.
  - `next plan empty keeps previous` → `waiting_for_songs`
  - `no future plans → no_upcoming`
  - `decidePlanPlaylist`: future with songs → sync; future with 0 songs → keep_empty; ended → freeze
- [ ] **Steps 2–4:** run → implement (use `Intl.DateTimeFormat` with `timeZone` for the local date) → run.
- [ ] **Step 5:** Commit `feat(planning): setlist and plan playlist decisions`.

### Task 8: Songbook window (pure)

**Files:**
- Create: `src/server/planning/songbook.ts`, `test/server/planning/songbook.test.ts`

**Interfaces:**
- Produces:
  - `songbookRange(now: Date, weeksBack: number, weeksAhead: number): { from: Date; to: Date }`
  - `songbookPlans(plans: PlanSummary[], now, weeksBack, weeksAhead): PlanSummary[]`: plans whose `firstTimeStart` is in range, **newest first**.
  - `orderSongbookTracks(plansNewestFirst: { planId: string; trackIds: (string | null)[] }[]): string[]`: concatenate in that order, skip nulls, first appearance wins.

- [ ] **Step 1: Failing tests:** default 8/4 boundaries (a plan exactly 8 weeks back is included, 8 weeks + 1 day back is excluded); newest-first order; duplicate track appears once at its first (newest) position; nulls (unmatched songs) skipped.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(planning): songbook window`.

### Task 9: Spotify auth (PKCE, paste-back, refresh) and mock Spotify

**Files:**
- Create: `src/server/spotify/auth.ts`, `test/mocks/spotify.ts`, `test/fixtures/spotify/*.json`, `test/server/spotify/auth.test.ts`

**Interfaces:**
- Consumes: `SecretStore` (Task 3), `audit` (Task 4).
- Produces:
  - `SPOTIFY_SCOPES` constant (Global Constraints).
  - `redirectUriFor(cfg: Config, reqIsHttps: boolean, host: string): string`. Returns `https://<host>/callback` when the request is HTTPS (or `cfg.publicUrl` is https); otherwise `http://127.0.0.1:8888/callback`.
  - `startAuth(store, redirectUri): { authorizeUrl: string; state: string }`. Stores the PKCE verifier and state in memory for 10 minutes.
  - `completeAuth(store, input: { callbackUrl: string } | { code: string; state: string }): Promise<{ userId: string; displayName: string }>`. Accepts a full pasted URL (paste-back) or query params. Rejects an unknown or expired state. Saves tokens and audits `connection.spotify_connected`.
  - `getAccessToken(store): Promise<string>`. Refreshes when there are less than 60 s left. On refresh failure it throws `SpotifyAuthBrokenError` and audits `connection.spotify_broken`.
  - `test/mocks/spotify.ts`: msw handlers with in-memory state `{ me; playlists: Map<id,{ ownerId; name; public; trackUris[]; snapshotId }>; catalog: SpotifyTrack[]; failRefresh?: boolean; rateLimitNext?: number }`.

- [ ] **Step 1: Failing tests:** authorize URL contains `code_challenge_method=S256`, the scopes and the redirect; paste-back with a full `http://127.0.0.1:8888/callback?code=…&state=…` URL completes; wrong state is rejected; refresh happens when near expiry; `failRefresh` → `SpotifyAuthBrokenError` plus an audit entry; `redirectUriFor` for HTTP LAN vs HTTPS.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(spotify): pkce auth with paste-back`.

### Task 10: Spotify API client

**Files:**
- Create: `src/server/spotify/client.ts`, `test/server/spotify/client.test.ts`

**Interfaces:**
- Consumes: `getAccessToken` (Task 9).
- Produces `SpotifyClient`:
  - `me(): Promise<{ id: string; displayName: string; product: string | null }>`
  - `listOwnPlaylists(): Promise<{ id: string; name: string; public: boolean; trackCount: number; imageUrl: string | null }[]>`, filtered to `owner.id === me.id`
  - `getPlaylist(id): Promise<{ id; name; snapshotId: string; trackUris: string[] } | null>` (null on 404)
  - `createPlaylist(name: string, isPublic: boolean): Promise<{ id: string }>`
  - `updatePlaylistDetails(id, details: { name?: string; public?: boolean }): Promise<void>`
  - `replaceItems(playlistId, uris: string[]): Promise<void>`: replace the first 100, append the rest in chunks of 100.
  - `search(query: string, limit: number): Promise<SpotifyTrack[]>`
  - `getTracks(ids: string[]): Promise<SpotifyTrack[]>`
  - All calls honour 429 `Retry-After` (max 3 retries). On 401 they refresh once and retry.
- Before writing, check the current Spotify Web API and developer-mode docs for:
  - the playlist items endpoint paths (Spotify has renamed `/tracks` → `/items`);
  - the search result limit;
  - whether the developer app's owner needs Premium.
  Keep paths in one constants block at the top of the file. Record the Premium finding in `docs/setup-spotify.md` (Task 23) and export `PREMIUM_REQUIRED: boolean` for the setup UI warning.

- [ ] **Step 1: Failing tests:** `listOwnPlaylists` excludes followed playlists; `replaceItems` with 250 URIs makes 1 replace plus 2 appends and the playlist ends with all 250 in order; `replaceItems([])` empties the playlist; `getPlaylist` of a deleted id → null; a 429 is retried; `search` maps `explicit`, album art and artists.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(spotify): api client`.

### Task 11: Matching: normalisation, scoring, explicit filter (pure)

**Files:**
- Create: `src/server/matching/normalize.ts`, `src/server/matching/score.ts`, `test/server/matching/score.test.ts`

**Interfaces:**
- Produces:
  - `normalizeTitle(s: string): string`: lowercase, strip accents, remove bracketed/parenthesised segments containing `live|feat|ft|remaster|version|edit|acoustic|radio`, collapse punctuation and whitespace.
  - `normalizeName(s: string): string`
  - `scoreCandidate(song: Pick<PlanSong,'title'|'author'>, track: SpotifyTrack, hintTitles: string[]): number` in [0, 1]. Weights (implementer's choice, must satisfy the tests): title similarity dominant, author/artist overlap second, a match to a hint title as a boost. **Never uses popularity.**
  - `rankCandidates(song, tracks, hintTitles, opts: { threshold: number; margin: number; keep: number }): { ranked: { track: SpotifyTrack; score: number }[]; needsReview: ReviewReason | null }`. Explicit tracks are removed first. Empty result → `no_match`. Top score below threshold → `low_confidence`. Top two within margin → `close_call`.
  - `searchQueries(song: PlanSong, hintTitles: string[]): string[]`: `track:"<title>" artist:"<first author>"`, then `"<title>"`, then each hint title (deduplicated).

- [ ] **Step 1: Failing tests:**
  - `normalizeTitle('Goodness Of God (Live)') === 'goodness of god'`; `normalizeTitle('Way Maker (feat. X)') === 'way maker'`; `normalizeTitle('Él Es Dios') === 'el es dios'`; `normalizeTitle('It Is Well (With My Soul)') === 'it is well with my soul'` (non-tag parentheses kept as words)
  - exact title + artist in author → score ≥ 0.9; right title wrong artist → < 0.75; unrelated title < 0.4
  - explicit tracks never appear in `ranked`, even when they score highest
  - two near-identical candidates → `close_call`
  - **Review Focus 4:** `author null`, `title with only punctuation`, `arrangement null`, `empty tracks` → no throw, sensible `needsReview`
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(matching): scoring and explicit filter`.

### Task 12: Match resolution with memory

**Files:**
- Create: `src/server/matching/videoTitles.ts`, `src/server/matching/resolve.ts`, `test/server/matching/resolve.test.ts`

**Interfaces:**
- Consumes: `SpotifyClient` (Task 10), `rankCandidates`/`searchQueries` (Task 11), `audit` (Task 4), settings (Task 3).
- Produces:
  - `fetchHintTitles(links: SongLink[], fetchFn?): Promise<string[]>`: titles from YouTube oEmbed (`https://www.youtube.com/oembed?url=…&format=json`) for youtube links, cached in memory for 24 h; errors are ignored.
  - `type ResolveCtx = { db: Db; spotify: SpotifyClient; settings: Settings; trackCache: Map<string, SpotifyTrack> }`
  - `resolveSong(ctx: ResolveCtx, song: PlanSong): Promise<Resolved>`, where `Resolved = { track: SpotifyTrack | null; source: MatchSource; needsReview: ReviewReason | null }`. Order (spec §10):
    1. stored `manual` match for (song, arrangement), else (song, null). If the current Spotify link in PCO differs from `pco_link_at_choice` → use the link's track and set `pco_link_changed`.
    2. Spotify link (arrangement first, then song) → `getTracks`. If explicit → treat as absent and flag `explicit`.
    3. stored `auto` match → reuse.
    4. search all queries, merge unique tracks, `rankCandidates`, store an `auto` match with the top 5 candidates as JSON.
    5. none → `track: null`, `no_match`.
  - A stored track that is explicit is never returned (re-checked via `getTracks`, cached per run).
  - `chooseMatch(db, actor, songId, arrangementId | null, trackId): Promise<void>`: verifies the track isn't explicit (throws `ExplicitTrackError`), stores a `manual` match with the current PCO Spotify link value, clears review, audits `match.chosen`.
  - `listNeedsReview(db): ReviewItem[]`, where `ReviewItem = { songId; arrangementId; song: PlanSong; current: SpotifyTrack | null; candidates: SpotifyTrack[]; reason: ReviewReason; usedBy: { mappingId; name }[] }`.

- [ ] **Step 1: Failing tests:** manual beats a PCO link; a changed PCO link overrides manual and flags `pco_link_changed`; an explicit PCO link is skipped and flagged `explicit`; a stored auto match is reused without searching (assert no search request); an arrangement match is preferred over a song-level match; `chooseMatch` with an explicit track throws; YouTube hint titles feed the queries.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(matching): resolution order and memory`.

### Task 13: Sync engine (desired list, apply, runner, scheduler)

**Files:**
- Create: `src/server/sync/desired.ts`, `src/server/sync/apply.ts`, `src/server/sync/runner.ts`, `src/server/sync/scheduler.ts`, `test/server/sync/*.test.ts`

**Interfaces:**
- Consumes: Tasks 6–12, audit.
- Produces:
  - `type SyncCtx = ResolveCtx & { pco: PcoClient; now: () => Date }` (the composition root in Task 17 builds it)
  - `assertNoExplicit(tracks: SpotifyTrack[]): void`: throws `ExplicitTrackError` listing the ids.
  - `desiredForMapping(ctx, mapping): Promise<{ decision: SetlistDecision | PlanPlaylistDecision | { kind: 'songbook' }; planIds: string[]; tracks: SpotifyTrack[] } | { keep: AttentionReason; candidatePlanIds?: string[] }>`. Setlist and plan playlists keep plan order **including repeats**. Songbooks use `orderSongbookTracks`.
  - `applyPlaylist(spotify, playlistId, tracks): Promise<{ changed: boolean; added: string[]; removed: string[] }>`: `getPlaylist`. If it's null, throw `PlaylistMissingError`. If the URIs are identical in order, return `changed: false` (no write). Otherwise `assertNoExplicit`, then `replaceItems`.
  - `syncMapping(ctx, mappingId, trigger: 'schedule'|'manual'|'api', actor: Actor): Promise<MappingResult>`: updates mapping `state`/`attention_reason`/`current_plan_id`/`last_synced_at`, releases expired pins, freezes ended plan playlists, writes `sync_run_items`, audits `playlist.changed` with added/removed when changed.
  - `syncAll(ctx, trigger, actor): Promise<SyncRunSummary>`: one `sync_runs` row; mappings run sequentially; one mapping's error doesn't stop the others; `SpotifyAuthBrokenError` stops the run and marks all enabled mappings `connection_broken`. Audits `sync.run`.
  - A module-level mutex: concurrent `syncAll`/`syncMapping` calls queue; a second `syncAll` while one runs returns the running promise.
  - `startScheduler(ctx, getIntervalMinutes: () => number): { stop(): void }`: runs `syncAll('schedule')` at the interval and `pruneAudit` daily. Re-reads the interval after each run.

- [ ] **Step 1: Failing tests** (msw PCO + Spotify, real SQLite in temp dir):
  - setlist syncs the next plan in order; a second run with no PCO change → no Spotify write (assert request count)
  - setlist with a `waiting_for_songs` next plan keeps the previous tracks and the state shows `waiting_for_songs`
  - songbook adds new and removes aged-out songs; the diff is logged
  - plan playlist freezes after the plan ends and is skipped afterwards
  - **explicit guard:** a stored manual match is made explicit in the mock catalog → never written; the song is flagged
  - **Review Focus 1:** refresh fails mid-run → no writes after the failure, all mappings `connection_broken`, `connection.spotify_broken` audited
  - **Review Focus 2:** mapped playlist deleted on Spotify → that mapping `playlist_missing`, the other mapping still syncs
  - **Review Focus 3:** plan with the same song at positions 2 and 5 → setlist has it twice at those positions; songbook has it once
  - 250-song songbook writes in chunks
  - concurrent `syncAll` calls run once
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(sync): engine, runner, scheduler`.

### Task 14: Users, sessions, invites, API keys, recovery CLI

**Files:**
- Create: `src/server/auth/{users.ts,sessions.ts,invites.ts,apiKeys.ts,guard.ts}`, `src/server/cli.ts`, `test/server/auth/*.test.ts`

**Interfaces:**
- Produces:
  - `createOwner(db, email, password): User` (only if no users exist); `verifyLogin(db, email, password, ip): Promise<User | null>` with argon2id and a rate limit of 5 failures per 15 min per (email, ip), auditing `auth.login` / `auth.login_failed`.
  - `createSession(db, userId): { token; expiresAt }` (30-day sliding); `getSession(db, token)`; `destroySession`. Cookie `sid`: HttpOnly, SameSite=Lax, Secure when the request is HTTPS.
  - `createInvite(db, actor): { token; url; expiresAt }` (single-use, 7 days); `acceptInvite(db, token, email, password): User` (role admin).
  - `removeUser(db, actor, userId)`: only the owner may; the owner can't be removed. `transferOwnership(db, actor, toUserId)`: owner only. `resetPassword(db, actor, userId): { tempPassword }`.
  - `createApiKey(db, actor, name): { id; key }` (shown once, stored hashed); `verifyApiKey(db, key): ApiKey | null`; `revokeApiKey`.
  - `guard.ts`: Fastify preHandlers `requireUser`, `requireOwner`, `requireUserOrApiKey` (header `X-API-Key`), setting `req.actor`.
  - `cli.ts` commands (run via `node dist/server/cli.js <cmd>` / `docker exec … pps <cmd>`): `reset-owner` (prints a temp password), `list-backups`, `restore-backup <file>`.
- [ ] **Step 1: Failing tests:** second `createOwner` throws; an admin can't remove an admin; the owner can't be removed by anyone; the owner transfers and the old owner becomes admin; an invite works once and expires at 7 days; the 6th bad login within 15 min is rejected even with the right password; an API key authenticates only once and fails after revoke; `reset-owner` CLI changes the owner hash; each mutation writes its audit action.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(auth): users, invites, sessions, api keys, cli`.

### Task 15: HTTP API: setup, connections, mappings

**Files:**
- Create: `src/server/routes/{setup.ts,connections.ts,mappings.ts}`, `test/server/routes/setup.test.ts`, `test/server/routes/mappings.test.ts`

**Interfaces (all JSON, zod-validated, under `/api`):**
- `GET /setup/status` → `{ needsOwner: boolean; pcoConnected: boolean; spotifyConnected: boolean; setupComplete: boolean }` (public)
- `POST /setup/owner` `{ email, password }` (only when there are no users) → sets the session
- `PUT /connections/pco` `{ appId, secret }` → tests by calling `getOrganization`, stores the creds, saves `orgTimeZone`, audits
- `PUT /connections/spotify/app` `{ clientId, clientSecret }`; `POST /connections/spotify/start` → `{ authorizeUrl, redirectUri, mode: 'direct' | 'paste' }`; `POST /connections/spotify/complete` `{ callbackUrl }`; `GET /callback` (browser redirect target, completes and redirects to `/setup`)
- `GET /connections` → status of both, Spotify `product` (show a warning in the UI if Premium is required and the account isn't premium)
- `GET /pco/service-types`; `GET /pco/service-types/:id/plans?from&to`
- `GET /spotify/playlists` → own playlists, each with `inUseByMappingId`
- `GET /mappings`; `POST /mappings` `{ type, serviceTypeId?, planId?, playlist: { existingId } | { create: { name, public } }, weeksBack?, weeksAhead?, confirmReplace: boolean }`:
  - rejects an existing playlist that's already used by another mapping (409);
  - requires `confirmReplace: true` for an existing playlist with tracks;
  - `create` makes the Spotify playlist on save.
- After `POST /mappings` succeeds, it runs `syncMapping(…, 'manual')` straight away and returns the result.
- `PATCH /mappings/:id`: name, enabled, visibility, window, or swap to another playlist (same rules as create). Name and visibility changes are pushed to Spotify via `updatePlaylistDetails`. A swap leaves the old Spotify playlist untouched.
- `DELETE /mappings/:id`: deletes the mapping only.
- `POST /mappings/:id/recreate-playlist`: for `playlist_missing`. Creates a new Spotify playlist with the mapping's name and visibility, then syncs.
- `POST /mappings/:id/pin` `{ planId | null }`; `POST /mappings/:id/choose-plan` `{ planId }`
- Default names: `"<Service Type> – Setlist"`, `"<Service Type> – Songbook"`, plan title or `"<Service Type> – <date>"`.
- [ ] **Step 1: Failing tests:** setup flow end to end against mocks; a second owner → 403; reusing a playlist → 409; an existing playlist without `confirmReplace` → 400; create makes a private playlist by default; renaming a service type in PCO is reflected on the next `GET /mappings` while the mapping ID is unchanged; every mutation audited.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(api): setup, connections, mappings`.

### Task 16: HTTP API: review, sync, logs, users, settings, companion, updates

**Files:**
- Create: `src/server/routes/{review.ts,sync.ts,logs.ts,users.ts,settings.ts,companion.ts}`, `src/server/updates/check.ts`, `test/server/routes/*.test.ts`, `docs/companion-api.md`

**Interfaces:**
- `GET /review` → `ReviewItem[]`; `GET /review/count`; `GET /review/search?songId&arrangementId&q` → non-explicit tracks; `POST /review/choose` `{ songId, arrangementId, trackId }` → `chooseMatch`, then `syncMapping` for each mapping using that song, returns the results
- `POST /sync/all`, `POST /sync/mappings/:id` (`requireUserOrApiKey`); `GET /sync/runs`, `GET /sync/runs/:id`
- `GET /logs/audit?...` (filters from Task 4), `GET /logs/audit.csv`
- `GET /users`, `POST /users/invites`, `DELETE /users/:id` (owner), `POST /users/:id/transfer-ownership` (owner), `POST /users/:id/reset-password`
- `GET /settings`, `PATCH /settings`; `GET /api-keys`, `POST /api-keys`, `DELETE /api-keys/:id`
- `GET /backups`, `POST /backups/:file/restore` (owner; also refuses unless the app is in "schema too new" mode or the user confirms with `{ confirm: true }`)
- Companion-friendly (`requireUserOrApiKey`): `GET /status` → `{ mappings: { id, name, type, state, attentionReason, lastSyncedAt, trackCount }[]; needsReview: number; connections: {...} }`, `GET /playlists`, `POST /playlists/:id/refresh`, `POST /refresh-all`
- `checkForUpdate(currentVersion, channel: 'stable' | 'beta', fetchFn): Promise<{ latest: string; newer: boolean; notesUrl: string } | null>`, using GitHub Releases. Cached 24 h, failures ignored.
- [ ] **Step 1: Failing tests:** choosing a candidate re-syncs the affected playlists and clears the review; an explicit trackId → 400; an API key can refresh but gets 401 on `/users`; a non-owner gets 403 on delete-user; CSV export downloads; the update check compares semver correctly including betas.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(api): review, sync, logs, users, settings, companion`.

### Task 17: App startup wiring (migrate, compat refusal, scheduler, static UI)

**Files:**
- Modify: `src/server/index.ts`, `src/server/app.ts`
- Test: `test/server/startup.test.ts`

**Interfaces:**
- Startup order: `loadConfig` → `openDb` → `checkCompat`. If incompatible, start in **recovery mode**: only `/api/health` (`status: 'recovery'`) and `/api/backups*` are served, plus a static recovery page. Otherwise `migrate` (with backup) → `buildApp` → `startScheduler`. Graceful shutdown on SIGTERM.
- Serves `dist/web` with SPA fallback for non-`/api` paths.
- Optional HTTPS (spec §9.3):
  - `TLS_MODE=off` (default): plain HTTP.
  - `TLS_MODE=selfsigned`: generates a certificate once into `/data/tls/` (using the `selfsigned` package, SAN = `PUBLIC_HOSTNAME` plus LAN IPs) and serves HTTPS on the same port.
  - `TLS_MODE=files`: uses `/data/tls/cert.pem` and `key.pem`.
  - Add `tlsMode` and `publicHostname` to `Config` (Task 1).
- Test: `TLS_MODE=selfsigned` starts and `GET https://…/api/health` (insecure agent) returns ok.
- [ ] **Step 1: Failing tests:** a DB two releases newer → recovery mode; a DB one release newer with an ok floor → normal start; an older DB is migrated with a backup file present.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat: startup, recovery mode`.

### Task 18: Web UI: shell, login, invite acceptance, setup wizard, playlist picker

**Files:**
- Create: `src/web/{main.tsx,api.ts,App.tsx}`, `src/web/components/{Nav.tsx,PlaylistPicker.tsx,MappingForm.tsx}`, `src/web/pages/{Login.tsx,AcceptInvite.tsx,Setup.tsx}`, `vite.config.ts`
- Test: component tests `test/web/*.test.tsx` (Vitest + Testing Library)

**Interfaces:**
- `api.ts`: typed fetch wrappers for every Task 15/16 route.
- `Setup` steps (spec §12): owner → PCO token (test button) → Spotify app credentials → Spotify sign-in (`mode: 'direct'` opens the URL; `mode: 'paste'` shows the register-this-redirect instruction, opens the URL, then a "paste the address you landed on" field) → mappings (repeatable `MappingForm`) → done.
- `PlaylistPicker`: a searchable list of own playlists (cover, name, track count); in-use ones greyed out with "used by …"; a "Create new" option with an editable name and a public toggle (default off); picking one with tracks shows "This will replace the N tracks currently on this playlist" with a confirm checkbox.
- `Nav` shows a Needs-review badge with the count (polls `/api/review/count` every 60 s).
- [ ] **Step 1: Failing tests:** the picker greys out in-use playlists; the replace confirmation is required before Save is enabled; the paste step submits the URL; the wizard skips completed steps based on `/setup/status`.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(web): shell, auth, setup wizard, playlist picker`.

### Task 19: Web UI: dashboard, playlists, review, logs, users, settings

**Files:**
- Create: `src/web/pages/{Dashboard,Playlists,Review,Logs,Users,Settings}.tsx`, `src/web/components/CandidateCard.tsx`
- Test: `test/web/*.test.tsx`

**Interfaces:**
- **Dashboard:**
  - one card per mapping: type, source, state, attention text ("Waiting for <plan> songs", "Choose a plan", "Playlist missing on Spotify — re-create?"), last sync, track count, **Refresh** button;
  - a **Refresh all** button;
  - a banner for a broken Spotify connection with a reconnect link;
  - an update-available banner.
- **Playlists:** list and edit mappings via `MappingForm`/`PlaylistPicker`; a pin-to-plan dropdown (future plans); a choose-plan prompt for duplicates.
- **Review:**
  - each item shows the PCO details (title, author, CCLI, arrangement, key, BPM, clickable links);
  - beside them, up to 5 `CandidateCard`s (art, title, artist, album, length, Spotify embed iframe `https://open.spotify.com/embed/track/<id>`), each with a one-click **Use this**;
  - a search box below.
  - It's also reachable from a playlist's track list via "Change match".
- **Logs:** a sync runs table (expand to see added/removed per playlist) and the audit log with filters and CSV export.
- **Users:** list, invite (shows a copyable link), remove/transfer (owner only), reset password.
- **Settings:** interval, threshold, retention, API keys (key shown once), backups list with restore, version and update channel.
- [ ] **Step 1: Failing tests:** **Use this** calls choose and the item disappears; explicit never shown (the API won't return it — assert the card list renders what the API returns, not filtered client-side); owner-only buttons are hidden for admins; the API key is shown once and then masked.
- [ ] **Steps 2–4**, **Step 5:** Commit `feat(web): dashboard, playlists, review, logs, users, settings`.

### Task 20: End-to-end tests

**Files:**
- Create: `playwright.config.ts`, `e2e/{setup.spec.ts,review.spec.ts,users.spec.ts,dashboard.spec.ts}`, `test/mocks/server.ts` (mock PCO + Spotify as a real HTTP server for e2e, selected by `PCO_BASE_URL` / `SPOTIFY_API_BASE_URL` / `SPOTIFY_ACCOUNTS_BASE_URL` env vars, honoured by Tasks 5, 9, 10)

- [ ] **Step 1:** Write specs:
  - setup wizard to the first setlist using paste-back, then the dashboard shows the playlist ok;
  - review: pick a candidate and the playlist updates;
  - invite: an admin accepts and can't see owner buttons;
  - refresh-all button.
- [ ] **Step 2:** Run `npm run e2e`. Expected: PASS (headless Chromium).
- [ ] **Step 3:** Commit `test: e2e suite`.

### Task 21: Docker image, compose, install scripts, upgrade test

**Files:**
- Create: `Dockerfile`, `compose.yaml`, `.dockerignore`, `scripts/install-mac.sh`, `scripts/install-proxmox.sh`, `scripts/upgrade-test.sh`

**Interfaces:**
- **Dockerfile:**
  - multi-stage on `node:24-bookworm-slim`, non-root user, `EXPOSE 8888`, `VOLUME /data`;
  - `HEALTHCHECK` curls `/api/health`;
  - `pps` shell wrapper for `cli.ts`.
- **compose.yaml:** image `ghcr.io/<owner>/pco-playlist-sync:${PPS_VERSION:-latest}`, port `8888:8888`, volume `./data:/data`, `restart: unless-stopped`.
- **install-mac.sh:** checks for `docker` (OrbStack or Docker Desktop), creates `~/pco-playlist-sync/` with `compose.yaml` and `.env` (`PPS_VERSION=latest`), runs `docker compose up -d`, opens `http://127.0.0.1:8888`.
- **install-proxmox.sh:** runs on the PVE host:
  - prompts for CTID, storage and bridge (with defaults);
  - creates an unprivileged Debian 12 LXC with `nesting=1`;
  - installs Docker inside it, writes the compose file, starts it;
  - prints the URL.
  - It's idempotent-safe: it refuses if the CTID exists.
- **upgrade-test.sh `<old-tag> <new-image>`:**
  1. start the old tag with an empty volume;
  2. create the owner, an invite and a settings change via the API;
  3. swap to the new image and check login, settings and audit entries;
  4. swap back to the old tag (one-version rollback) and check again.
  - It exits non-zero on any failure.
- [ ] **Step 1:** Build: `docker build -t pps:test .` Expected: success, image under 300 MB.
- [ ] **Step 2:** Smoke test: `docker run -d -p 8888:8888 -v $PWD/tmpdata:/data pps:test && curl -sf localhost:8888/api/health`. Expected: `{"status":"ok",...}`.
- [ ] **Step 3:** `shellcheck scripts/*.sh`. Expected: clean.
- [ ] **Step 4:** Commit `build: docker image, compose, installers, upgrade test`.

### Task 22: CI/CD workflows, branch protection, live contract tests

**Files:**
- Create: `.github/workflows/{pr.yml,dev.yml,release.yml,nightly.yml}`, `release-please-config.json`, `.release-please-manifest.json`, `test/contract/{pco.contract.test.ts,spotify.contract.test.ts}`

**Interfaces:**
- **`pr.yml`** (PRs into `dev` and `main`): `npm ci`, then lint, typecheck, `npm test` (unit, guards, integration, web), e2e, migration compat, docker build plus smoke test.
  - Migration compat: run `scripts/check-compat.ts <previous release SCHEMA_VERSION>`, then check out the latest release tag into `./prev`, run the new migrations on a temp DB, then run `prev`'s `npm test -- test/server/sync test/server/routes` with `TEST_DB_TEMPLATE` pointing at that DB (`test/helpers/db.ts` copies `TEST_DB_TEMPLATE` when set, instead of migrating).
- **`dev.yml`** (push to `dev`): everything in the PR checks, plus `upgrade-test.sh <latest stable> <built image>`, then multi-arch build (`linux/amd64,linux/arm64`) and push `X.Y.Z-beta.<run_number>` and `beta`, and create a GitHub pre-release.
- **`release.yml`** (push to `main`): release-please. When a release is created: the full suite, upgrade test, multi-arch push `X.Y.Z`, `X.Y`, `X`, `latest`, and attach `compose.yaml` and the install scripts to the release.
- **`nightly.yml`** (cron daily, on `dev`, plus manual dispatch): `npm run test:contract` with secrets `PCO_APP_ID`, `PCO_SECRET`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN`, `SPOTIFY_TEST_PLAYLIST_ID`. PCO checks: reads only (service types, one plan's songs). Spotify checks: search, write two clean tracks to the test playlist, read back, empty it. A PR from `dev` to `main` requires the latest nightly to be green (job `nightly-gate` in `pr.yml` checks via `gh run list`).
- Contract tests are skipped automatically when the secrets are absent.
- [ ] **Step 1:** Push to a GitHub repo. **Ask the user before creating the public repository.**
- [ ] **Step 2:** Configure branch protection (with the user's go-ahead): `main` and `dev` require PRs and the `pr.yml` checks; default branch `dev`.
- [ ] **Step 3:** Open a PR into `dev` and check all `pr.yml` jobs are green.
- [ ] **Step 4:** Commit `ci: pr, beta, release, nightly pipelines`.

### Task 23: Documentation

**Files:**
- Create/complete: `README.md`, `docs/{setup-spotify.md,setup-pco.md,install-mac.md,install-proxmox.md,upgrade-rollback.md,companion-api.md}`, `CONTRIBUTING.md`, `SECURITY.md`

**Content requirements:**
- **README:** what it does; the three playlist types; screenshots; the guarantees (PCO read-only, never explicit, app owns its playlists, so manual edits get overwritten); quick start for Mac and Proxmox; links to the docs.
- **setup-spotify.md:** create a Spotify developer app; set the redirect URIs (`http://127.0.0.1:8888/callback` and the optional HTTPS one); the Premium requirement as verified in Task 10; the paste-back walkthrough with screenshots.
- **setup-pco.md:** create a Personal Access Token; note that the app never writes.
- **upgrade-rollback.md:** change `PPS_VERSION`, restart; one-version rollback is safe; recovery mode and `restore-backup`; stable vs beta channels.
- **CONTRIBUTING.md:** branch model (`feat/*` → `dev` → `main`); conventional commits; the expand/contract migration rule with an example; how to run each test level locally; how to record new fixtures.
- **SECURITY.md:** how to report issues; where secrets live (`/data/secret.key`).
- [ ] **Step 1:** Write the docs. **Step 2:** Check that every command in the docs runs as written on a clean Mac with OrbStack. **Step 3:** Commit `docs: user and contributor guides`.

---

## Spec coverage map

| Spec | Tasks |
|---|---|
| §5 read-only PCO, Premium/limits, redirect, brand name | 5, 9, 10, 23 |
| §7 data model, stable IDs | 2, 15 |
| §8 setlist / songbook / plan, empty plan, pins, duplicates, no-op diff | 7, 8, 13 |
| §9 PCO + Spotify integration, paste-back | 5, 6, 9, 10, 15 |
| §10 matching, review, never explicit | 11, 12, 13, 16, 19 |
| §11 roles, invites, recovery, API keys, audit | 4, 14, 16 |
| §12 web UI incl. playlist picker | 18, 19 |
| §13.1 packaging/install | 21 |
| §13.2–13.3 branches, releases, compat migrations, rollback | 2, 17, 22 |
| §13.4 Companion API | 16 |
| §13.5 testing levels | 5, 13, 20, 21, 22 |
