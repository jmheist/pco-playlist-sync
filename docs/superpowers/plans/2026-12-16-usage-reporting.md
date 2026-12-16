# Usage and Problem Reporting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each install sends one anonymous daily report of counts to a Cloudflare Worker Jacob owns, which shows him a private stats page. Admins see what is sent and can turn it off. A Copy diagnostics helper prefills a GitHub issue.

**Architecture:** A collector reads only this app's own database and builds a fixed-shape `ReportV1`. A reporter timer sends it once a day from one new allow-listed module. The Worker (`reporter/`, a separate package with no runtime dependencies) validates, stores in D1 and renders a server-side HTML stats page.

**Tech Stack:**
- App: Node 24, TypeScript ESM, Fastify 5, Drizzle with better-sqlite3, zod v4, React 19 with TanStack Query, Vitest with msw, Playwright.
- Worker: Cloudflare Workers, D1, wrangler, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-usage-reporting-design.md`

## Global Constraints

- Never write to Planning Center. Reporting only reads this app's own SQLite database. No new PCO calls.
- Outbound HTTP is allowed only in allow-listed modules (`eslint.config.js`). The single new one is `src/server/reporting/send.ts`.
- Never sent: names, emails, church or org name, PCO org id, Spotify user id, playlist names, plan titles, song titles, artists, error message text, URLs, hostnames, IP or country. Error kinds come from the class or status, never the message.
- Reporting is on by default (Jacob's choice), but nothing is sent until `setupComplete && reportingEnabled && reportingNoticeSeen && url !== '' && !forcedOff`.
- An empty reporting URL means never send. The constant `DEFAULT_REPORTING_URL = ''` ships empty, and `REPORTING_URL` overrides it.
- `REPORTING=off` (also `0`, `false`, `no`) forces reporting off and hides the switch, the setup checkbox and the banner.
- Send timing:
  - first attempt 10 min after start, plus a random 0–60 min delay;
  - then every 24 h, plus the same random delay;
  - skip if the last successful send was under 20 h ago;
  - one attempt per slot;
  - failures are logged at debug level only.
- The "period" for counts runs from `reportingLastSentAt` (or the time 7 days ago, if that is later or the value is null) to now.
- Worker limits:
  - body at most 8 KB;
  - unknown keys rejected;
  - every count an integer from 0 to 1,000,000;
  - at most one stored report per install per 20 h (429);
  - never store IP or country;
  - delete reports older than 400 days daily.
- Worker name: `pco-playlist-sync-reports`. The stats page uses HTTP basic auth, with the password in Worker secret `STATS_PASSWORD` and username `jacob`.
- Commits:
  - author and committer: Jacob Heisterkamp <jmheist@users.noreply.github.com>;
  - message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`;
  - never run prettier;
  - `export PATH=/opt/homebrew/bin:$PATH`.

## Review Focus

1. A fresh install whose setup never finished: the reporter must not send. `setupComplete` is false.
2. An upgraded install where nobody has opened the Playlists page: no send until an admin dismisses the banner (`reportingNoticeSeen` stays false).
3. A sync error whose message contains a playlist or plan name: the report must carry only the kind. Task 2 asserts that no message text appears anywhere in `JSON.stringify(report)`.
4. A Worker restart or D1 failure mid-request must not crash the app's sender. A thrown fetch or a non-2xx response is swallowed (Task 3 test).
5. A report body from a newer app version with an extra key gets a 400 from the Worker. This is an intentional rejection; the app must treat it like any failure and not retry within the slot (Task 3 test).

---

### Task 1: Error kinds on failed sync items

**Files:**
- Create: `src/shared/report.ts` (the `ERROR_KINDS` list and `ErrorKind` type only, for now)
- Create: `src/server/sync/errorKind.ts`
- Create: `migrations/0005_sync_item_error_kind.sql`
- Modify: `src/server/db/schema.ts` (`syncRunItems.errorKind`)
- Modify: `src/server/sync/runner.ts` (the `recordItem` error path stores the kind)
- Test: `test/server/sync/errorKind.test.ts`, `test/server/sync/runner.test.ts`

**Interfaces:**
- Produces:
  - `ERROR_KINDS = ['pco_auth','pco_rate_limit','pco_unavailable','pco_version','spotify_auth','spotify_rate_limit','spotify_unavailable','spotify_account_mismatch','playlist_missing','network','other'] as const`
  - `type ErrorKind = (typeof ERROR_KINDS)[number]`
  - `errorKind(e: unknown): ErrorKind`
  - DB column `sync_run_items.error_kind text` (nullable)

- [ ] **Step 1: Write failing tests.**
  - `errorKind.test.ts`: one case per mapping row in the spec.
    - `new PcoAuthError(401,'/x')` → `pco_auth`
    - `new PcoNotConnectedError()` → `pco_auth`
    - `new PcoRateLimitError('/x')` → `pco_rate_limit`
    - `new PcoVersionUnsupportedError('/x')` → `pco_version` (check before the generic PcoHttpError)
    - `new PcoHttpError('m',503)` → `pco_unavailable`
    - `new PcoHttpError('m',404)` → `other`
    - `new SpotifyAuthBrokenError()` → `spotify_auth`
    - `new SpotifyAccountMismatchError('n')` → `spotify_account_mismatch`
    - `new SpotifyUnavailableError('m')` → `spotify_unavailable`
    - `new SpotifyApiError(502)` → `spotify_unavailable`
    - `new SpotifyApiError(429)` → `spotify_rate_limit`
    - `new SpotifyApiError(400)` → `other`
    - `new PlaylistMissingError(...)` → `playlist_missing`
    - `new TypeError('fetch failed')` → `network`
    - `new Error('x')` → `other`
    - `'str'` → `other`
  - `runner.test.ts`: a failing mapping stores `error_kind` on its `sync_run_items` row (for example, a Spotify 502 gives `spotify_unavailable`).
- [ ] **Step 2:** Run `npx vitest run test/server/sync/errorKind.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `errorKind` with `instanceof` checks in the order above.
  - Treat a `TypeError` whose message matches `/fetch failed|network|ECONN|ENOTFOUND|ETIMEDOUT/i` as `network`.
  - Write the migration `ALTER TABLE \`sync_run_items\` ADD \`error_kind\` text;`.
  - Leave `migrations/compat.json` unchanged (adding a column stays compatible).
  - Add the column to `schema.ts`.
  - `recordItem` accepts `errorKind?: ErrorKind`. The catch block passes `errorKind(e)`.
- [ ] **Step 4:** Run `npm test`, `npm run lint` and `npm run typecheck`. Expected: all pass. A migration-count test may need SCHEMA_VERSION 5; update any such expectation.
- [ ] **Step 5:** Commit `feat(sync): store an error kind for failed sync items`.

### Task 2: The report collector

**Files:**
- Modify: `src/shared/report.ts` (add the full `ReportV1` type and the `ATTENTION_KEYS` / `REVIEW_KEYS` lists)
- Create: `src/server/reporting/collect.ts`
- Test: `test/server/reporting/collect.test.ts`

**Interfaces:**
- Consumes: `ErrorKind` and `ERROR_KINDS` (Task 1); the `Db` and `Settings` types.
- Produces:
  ```ts
  export interface ReportV1 {
    schema: 1; installId: string; appVersion: string; updateChannel: 'stable' | 'beta';
    runtime: 'docker' | 'node'; arch: string; installAgeDays: number; users: number; companionKeys: number;
    playlists: { setlist: number; songbook: number; plan: number; disabled: number };
    attention: Record<'ok' | 'frozen' | AttentionReason, number>;
    reviewQueue: Record<ReviewReason, number>;
    syncs: { runs: number; ok: number; partial: number; error: number; manual: number; api: number;
             playlistsUpdated: number; playlistsUnchanged: number; playlistsFailed: number };
    songs: { auto: number; pcoLink: number; manual: number; unmatched: number };
    errors: Partial<Record<ErrorKind, number>>;
    settings: { syncIntervalMinutes: number; skipWords: number; customThemes: number; themeIsDefault: boolean };
  }
  export function collectReport(db: Db, settings: Settings, o: { installId: string; appVersion: string;
    runtime: 'docker' | 'node'; arch: string; now: Date }): ReportV1
  export function periodStart(lastSentAt: number | null, now: Date): Date // max(lastSentAt, now - 7d)
  ```

- [ ] **Step 1: Write failing tests.** Seed a test DB with the existing test helpers.
  - Users: 2 users, the first created 12.5 days before `now` → `installAgeDays: 12`, `users: 2`.
  - API keys: 1 active and 1 revoked → `companionKeys: 1`.
  - Playlists: 2 setlists (one disabled), 1 songbook, 1 plan → `playlists {setlist:2,songbook:1,plan:1,disabled:1}`.
  - Attention: mapping states ok, needs_attention/waiting_for_songs, needs_attention/sync_error and frozen → `attention.ok:1, waiting_for_songs:1, sync_error:1, frozen:1`, all other keys 0.
  - Review queue: `song_matches` with needs_review and reasons no_match ×2 and close_call ×1 → `reviewQueue.no_match:2, close_call:1`, other keys 0.
  - Syncs: a run inside the period (status partial, trigger manual) with items updated, unchanged and error (`error_kind` spotify_rate_limit), plus one run before the period → only the in-period run counts: `syncs.runs:1, partial:1, manual:1, playlistsUpdated:1, playlistsUnchanged:1, playlistsFailed:1`, `errors {spotify_rate_limit:1}`.
  - An item with a null `error_kind` counts as `other`.
  - Songs: `song_matches` updated in the period, with source auto plus a track, pco_link, manual, and auto with a null track → `songs {auto:1,pcoLink:1,manual:1,unmatched:1}`.
  - **Privacy test:** give a mapping the name `"Secret Church Setlist"` and an error message `"boom Secret Plan"`, then assert `JSON.stringify(report)` contains neither `Secret` nor `boom`.
  - `periodStart(null, now)` → now − 7 d.
  - `periodStart(now−2h, now)` → now − 2 h.
  - `periodStart(now−30d, now)` → now − 7 d.
- [ ] **Step 2:** Run `npx vitest run test/server/reporting/collect.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement with Drizzle `select count` queries.
  - `disabled` = mappings with `enabled = false`.
  - The type counts include disabled mappings.
  - `attention`: `state='ok'` → `ok`; `frozen` → `frozen`; `needs_attention` → its `attentionReason`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(reporting): collect the anonymous daily report`.

### Task 3: Settings, config, install ID, sender and timer

**Files:**
- Modify: `src/server/settings/settings.ts`
  - Add `reportingEnabled: z.boolean()` (default `true`).
  - Add `reportingNoticeSeen: z.boolean()` (default `false`).
  - Add `reportingLastSentAt: z.number().int().nullable()` (default `null`).
  - Add `reportingLastBody: z.string().max(16384).nullable()` (default `null`).
- Modify: `src/server/config.ts`
  - Add `reportingUrl: string`, using `parseUrl` on `REPORTING_URL` but allowing an empty default `DEFAULT_REPORTING_URL`.
  - Add `reportingForcedOff: boolean` (`REPORTING` set to off, 0, false or no; any other non-empty value throws, like `parseBool`).
- Create: `src/server/reporting/installId.ts`
- Create: `src/server/reporting/send.ts` (and add it to the eslint allow-list)
- Create: `src/server/reporting/reporter.ts`
- Modify: `src/server/index.ts` (start and stop the reporter next to the scheduler)
- Modify: `src/server/backup/backup.ts`: the download copy also runs `DELETE FROM settings WHERE key IN ('reportingLastSentAt','reportingLastBody');`
- Modify: `eslint.config.js` (allow `src/server/reporting/send.ts`)
- Test: `test/server/reporting/reporter.test.ts`, `test/server/reporting/installId.test.ts`, `test/server/config.test.ts`, `test/server/backup/*.test.ts`

**Interfaces:**
- Consumes: `collectReport` and `periodStart` (Task 2).
- Produces:
  ```ts
  export const DEFAULT_REPORTING_URL = '';                      // config.ts
  export function loadOrCreateInstallId(dataDir: string): string // installId.ts: <dataDir>/install-id, uuid v4, mode 0600, never overwritten; invalid content → replace with a new uuid
  export const reportFetch: typeof fetch                         // send.ts
  export async function sendReport(url: string, body: ReportV1, fetchImpl?: typeof fetch): Promise<boolean> // POST `${url}/v1/report`, JSON, 10 s timeout; true only on 2xx; never throws
  export function shouldSend(s: { setupComplete: boolean; enabled: boolean; noticeSeen: boolean; forcedOff: boolean; url: string; lastSentAt: number | null; now: number }): boolean
  export function startReporter(o: { db: Db; settings: Settings; config: Config; version: string; dataDir: string;
    now?: () => Date; random?: () => number; fetchImpl?: typeof fetch; log?: { debug(msg: string, meta?: object): void } }): { stop(): void; runNow(): Promise<void> }
  ```

- [ ] **Step 1: Write failing tests.**
  - `shouldSend` is false for each of:
    - `setupComplete` false;
    - `enabled` false;
    - `noticeSeen` false;
    - `forcedOff` true;
    - `url` empty;
    - `lastSentAt` = now − 19 h.
  - It is true when all are set and `lastSentAt` is null or now − 21 h.
  - `runNow()` with a mock fetch returning 200:
    - posts once to `https://r.example/v1/report` with a body that has `schema: 1` and the install ID from the file;
    - sets `reportingLastSentAt` to now;
    - sets `reportingLastBody` to the exact JSON sent.
    - These settings writes must not add audit rows: write them with `settings.set` and actor `{kind:'system'}`, then assert the audit rows if the existing pattern requires it. Otherwise this is the builder's call.
  - `runNow()` with fetch rejecting, or returning 400: no throw, `reportingLastSentAt` unchanged, fetch called exactly once.
  - `loadOrCreateInstallId`: the first call creates the file; the second returns the same value; a file holding garbage gets a new uuid.
  - Config: `REPORTING=off` → `reportingForcedOff: true`; unset → false; `REPORTING=maybe` throws; `REPORTING_URL=ftp://x` throws; unset → `''`.
  - Backup download copy: after setting `reportingLastBody`, the downloaded DB has no `reportingLastBody` row.
  - Timer: with fake timers and `random: () => 0`, no fetch before 10 min, one fetch at 10 min, the next after 24 h.
- [ ] **Step 2:** Run `npx vitest run test/server/reporting`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Read `runtime` as `docker` if `/.dockerenv` exists, otherwise `node`; inject this for tests.
  - Each run computes `periodStart` from `reportingLastSentAt`.
  - Log failures with `log.debug('Usage report not sent', { status | error name })`. Never log the body.
  - In `index.ts`, start the reporter after `listen`, beside `startScheduler`, and stop it in the same shutdown path.
- [ ] **Step 4:** Run `npm test`, `npm run lint` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(reporting): send the daily report when allowed`.

### Task 4: Reporting API, setup choice and diagnostics text

**Files:**
- Create: `src/server/routes/reporting.ts` (register it where the other routes are registered)
- Modify: `src/server/routes/setup.ts`: `POST /api/setup/complete` accepts an optional body `{ reportingEnabled?: boolean }` (strict). When reporting is not forced off, it sets `reportingEnabled` to the given value (default true) and `reportingNoticeSeen` to true.
- Create: `src/server/reporting/diagnostics.ts`
- Test: `test/server/routes/reporting.test.ts`, `test/server/routes/setup.test.ts`, `test/server/reporting/diagnostics.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/reporting` (requireUser) → `{ enabled: boolean; noticeSeen: boolean; forcedOff: boolean; lastSentAt: number | null; lastBody: ReportV1 | null }`
  - `PATCH /api/reporting` (requireUser), strict body `{ enabled?: boolean; noticeSeen?: boolean }`, at least one key → same shape. Writes through `settings.set` with `req.actor` (audited as `settings.changed`). When forced off → 409 `reporting_forced_off`.
  - `GET /api/diagnostics` (requireUser) → `{ text: string }`
  - `buildDiagnostics(db, settings, o: { appVersion; runtime; arch; now }): string`. The output is Markdown:
    - first line: `<!-- Describe what went wrong above this line. -->`;
    - then `**Version:** … (stable|beta), docker|node, arch`;
    - then the playlist counts;
    - then the current Needs review reasons with nonzero counts;
    - then the last 10 failed sync items as `- <ISO time> — <error kind>`.
    It contains no names, messages or titles.

- [ ] **Step 1: Write failing tests.**
  - GET defaults: `{enabled:true, noticeSeen:false, forcedOff:false, lastSentAt:null, lastBody:null}`.
  - PATCH `{noticeSeen:true}` → stored, and an audit row `settings.changed` with targetId `reportingNoticeSeen` is written.
  - PATCH `{}` → 400.
  - PATCH `{x:1}` → 400.
  - Signed out → 401.
  - With config `reportingForcedOff` → GET reports `forcedOff:true`, and PATCH → 409.
  - Setup complete with `{reportingEnabled:false}` → enabled false, noticeSeen true. With no body → enabled true, noticeSeen true.
  - Diagnostics: given a failed item with the message `"boom Secret"` and kind `pco_auth`, the text contains `pco_auth` and does not contain `Secret`.
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep `reportingLastSentAt` and `reportingLastBody` out of the general `/api/settings` EDITABLE list.
- [ ] **Step 4:** Run `npm test`, `npm run lint` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(reporting): reporting settings, setup choice and diagnostics API`.

### Task 5: Web UI — banner, Settings section, setup checkbox, diagnostics

**Files:**
- Modify: `src/web/api.ts` (`reporting()`, `setReporting(patch)`, `diagnostics()`; `completeSetup(body?)`)
- Modify: `src/web/components/PlaylistStatus.tsx` (`Banners`: the reporting notice)
- Modify: `src/web/pages/Settings.tsx` (a "Usage reporting" subhead in the `backups` tab, above "Version and updates")
- Modify: `src/web/pages/Setup.tsx` (`PlaylistsStep`: a checkbox before Finish)
- Modify: `src/web/pages/Logs.tsx` (a Copy diagnostics button)
- Modify: `src/web/components/Footer.tsx` (prefilled issue link when diagnostics are available)
- Test: `test/web/PlaylistsHome.test.tsx`, `test/web/Settings.test.tsx`, `test/web/Setup.test.tsx`, `test/web/Logs.test.tsx`, `test/web/Footer.test.tsx` (create any that are missing, following the existing test patterns)

**Exact copy (from the spec):**
- Banner (shown when `!forcedOff && !noticeSeen`):
  - text: "This version sends anonymous usage counts once a day to help improve the app. No names, songs or plans are sent."
  - a "What's sent?" link to `/settings?tab=backups#usage-reporting`;
  - buttons **OK** (PATCH `{noticeSeen:true}`) and **Turn off** (PATCH `{enabled:false, noticeSeen:true}`).
- Setup checkbox:
  - label: "Send anonymous usage counts to help improve the app";
  - checked by default;
  - a "What's sent?" link to the docs page `https://github.com/jmheist/pco-playlist-sync/blob/main/docs/usage-reporting.md`, opening in a new tab;
  - hidden when `forcedOff`.
- Settings section `id="usage-reporting"`, heading "Usage reporting":
  - a switch labelled "Send anonymous usage counts";
  - the line "Once a day this app sends counts like how many playlists you have and which errors happened, so the developer can see how it's used and what to fix. Never names, songs, plans or your church.";
  - a docs link;
  - a **Show the last report** toggle that renders `lastBody` in a `<pre>` with "Sent <localized time>", or "Nothing has been sent yet."
  - When `forcedOff`, show only "Usage reporting is turned off for this install (REPORTING=off)."
- Logs page:
  - a **Copy diagnostics** button that writes `text` to `navigator.clipboard` and shows "Copied";
  - an "Open a GitHub issue with these details" link to `https://github.com/jmheist/pco-playlist-sync/issues/new?body=<encodeURIComponent(text)>`.
- Footer: when `api.diagnostics()` succeeds (query with `retry:false`), the "Report a problem" link uses that same `issues/new?body=` URL. Otherwise it keeps `REPORT_URL`. Cut the body to 6,000 characters before encoding.

- [ ] **Step 1: Write failing tests.**
  - The banner shows when `noticeSeen:false` and is hidden when it is true or `forcedOff`.
  - OK sends `{noticeSeen:true}`.
  - Turn off sends `{enabled:false,noticeSeen:true}`.
  - The Settings switch sends `{enabled:false}`.
  - Show the last report renders the body JSON.
  - The forced-off text replaces the switch.
  - The setup checkbox is checked by default. Unchecking it, then Finish, posts `{reportingEnabled:false}`.
  - Copy diagnostics calls `clipboard.writeText` with the text.
  - The footer link's href contains `issues/new?body=` when diagnostics resolve, and equals `REPORT_URL` on a 401.
- [ ] **Step 2:** Run `npx vitest run --project web`. Expected: FAIL.
- [ ] **Step 3:** Implement with the existing components, classes and patterns: `banner banner-info`, or the closest existing class; the `ConfirmAction`/mutation helpers; the `useMappingMutation` style for invalidation; invalidate `['reporting']`.
- [ ] **Step 4:** Run `npm test`, `npm run lint` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(web): reporting notice, setting, setup choice and diagnostics`.

### Task 6: The Worker (`reporter/`)

**Files:**
- Create:
  - `reporter/package.json` (private; devDependencies `wrangler`, `vitest`, `typescript`, `@cloudflare/workers-types`; scripts `test`, `typecheck`, `deploy`)
  - `reporter/tsconfig.json`
  - `reporter/wrangler.toml` (name `pco-playlist-sync-reports`, D1 binding `DB`, cron `0 3 * * *`)
  - `reporter/migrations/0001_reports.sql`
  - `reporter/src/validate.ts`
  - `reporter/src/store.ts`
  - `reporter/src/stats.ts`
  - `reporter/src/page.ts`
  - `reporter/src/index.ts`
  - `reporter/test/*.test.ts`
  - `reporter/README.md`
- Modify:
  - `eslint.config.js` (ignore `reporter/`)
  - `.dockerignore` (add `reporter`)
  - `.github/workflows/checks.yml` (new job `reporter`: `npm ci`, `npm test` and `npm run typecheck` with `working-directory: reporter`)
- Test (root): `test/server/reporting/workerContract.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function validateReport(body: unknown): ReportV1 | null // validate.ts — no dependencies; mirrors src/shared/report.ts exactly
  export interface StoredReport { receivedAt: number; installId: string; appVersion: string; body: ReportV1 }
  export interface Store { lastReceivedAt(installId: string): Promise<number | null>; add(r: StoredReport): Promise<void>;
    since(ms: number): Promise<StoredReport[]>; deleteBefore(ms: number): Promise<number> }
  export class D1Store implements Store { constructor(db: D1Database) }
  export class MemoryStore implements Store
  export function computeStats(reports: StoredReport[], now: number): Stats // stats.ts
  export function renderPage(stats: Stats): string                           // page.ts — plain HTML, inline CSS, all values escaped
  export function handle(req: Request, env: { STATS_PASSWORD: string }, store: Store, now: number): Promise<Response> // index.ts
  ```
- D1 table: `reports(id INTEGER PRIMARY KEY, received_at INTEGER NOT NULL, install_id TEXT NOT NULL, app_version TEXT NOT NULL, body TEXT NOT NULL)`, plus an index on `(install_id, received_at)` and an index on `received_at`.
- `computeStats` covers:
  - installs active in 7 d, active in 30 d, and ever;
  - new installs per ISO week for 12 weeks (first seen);
  - versions and channel for installs active in 7 d (latest report each);
  - totals of playlists by type, users and Companion keys over the latest reports;
  - errors by kind summed over 7 d;
  - attention reasons and review reasons from the latest reports;
  - unmatched share = `unmatched / (auto+pcoLink+manual+unmatched)` over 7 d;
  - an installs table: the first 8 characters of the id, version, age, total playlists, last seen, and top problem (the largest error kind in 7 d, else the largest nonzero attention reason, else "—").

- [ ] **Step 1: Write failing tests** (in `reporter/test`, using `MemoryStore`).
  - `validateReport`: accepts the spec example; rejects an unknown top-level key, an unknown nested key, a negative number, 1.5, 1,000,001, `schema: 2`, an `installId` that is not a uuid, an `errors` key not in the kind list, and an `appVersion` longer than 40 characters or not matching `/^[0-9A-Za-z.+-]+$/`.
  - `handle`:
    - POST valid → 204 and stored;
    - a second POST within 20 h → 429;
    - a POST 21 h later → 204;
    - invalid → 400;
    - a body over 8,192 bytes → 413;
    - GET `/` without auth → 401 with a `WWW-Authenticate` header;
    - wrong password → 401;
    - right password → 200 HTML containing "Active installs";
    - any other path → 404.
  - The stored row never contains the request's `CF-Connecting-IP` value.
  - `computeStats`, with 3 installs (one last seen 10 d ago): active7 2, active30 3, the versions map, and the unmatched share.
  - `renderPage` escapes `<` in values.
  - Scheduled: `deleteBefore(now − 400 d)` is called.
  - Root contract test: `validateReport(collectReport(seededDb, …))` is not null. Import from `../../../reporter/src/validate.js`, and add `reporter/src/validate.ts` to the root tsconfig `include` if typecheck requires it.
- [ ] **Step 2:** Run `cd reporter && npm install && npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. The `export default { fetch, scheduled }` in `index.ts` builds a `D1Store` from `env.DB` and calls `handle`.
  - `reporter/README.md` holds the one-time setup:
    1. `npm install`
    2. `npx wrangler login`
    3. `npx wrangler d1 create pco-playlist-sync-reports` (paste the id into `wrangler.toml`)
    4. `npx wrangler d1 migrations apply pco-playlist-sync-reports --remote`
    5. `npx wrangler secret put STATS_PASSWORD`
    6. `npx wrangler deploy`
    7. Copy the printed URL into `DEFAULT_REPORTING_URL`.
  - Commit `reporter/package-lock.json`.
- [ ] **Step 4:** Run `cd reporter && npm test && npm run typecheck`, then `cd .. && npm test && npm run lint && npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(reporter): Cloudflare Worker that stores reports and shows stats`.

### Task 7: Docs and e2e

**Files:**
- Create: `docs/usage-reporting.md`. It covers:
  - what's sent (the spec's example body, with one line per field);
  - what's never sent;
  - how to turn it off (Settings, or `REPORTING=off` in the compose file);
  - where it goes (a Cloudflare Worker run by the app's developer);
  - how long it's kept (400 days);
  - Copy diagnostics.
- Modify: `README.md` (one line plus a link under the features or privacy section), `docs/install-mac.md` and `docs/install-proxmox.md` (mention `REPORTING=off` next to the other environment settings, if those docs list env vars)
- Modify: `e2e/setup.spec.ts` (the checkbox is visible and checked; finishing leaves no reporting banner on Playlists)
- Modify: other e2e specs and `scripts/docs/screenshots.spec.ts` only if the new banner breaks them. Mark the notice as seen in their seed, or click OK.

- [ ] **Step 1:** Update the e2e setup spec as above.
- [ ] **Step 2:** Run `npm run e2e`. Expected: 8 specs pass.
- [ ] **Step 3:** Write the docs.
- [ ] **Step 4:** Run `npm run docs:screenshots` only if the Settings or Playlists screenshots should show the change. Revert any unrelated PNG diffs.
- [ ] **Step 5:** Commit `docs: usage reporting`.
