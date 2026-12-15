# Playlist descriptions, backup download, Connections leftovers — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Per-playlist Spotify descriptions; download a data-only backup and restore one from a file (in Settings and on a fresh install's setup); three small Connections fixes.

**Architecture:** Descriptions add two `mappings` columns (migration 0004) rendered with the existing name placeholder code and written to Spotify only when the rendered text changes. Backups reuse `createBackup` (VACUUM INTO), strip secrets/sessions in the downloaded copy, and feed uploaded files into the existing restore-and-restart path. Leftovers touch the Spotify sign-in callback, the Settings tabs and the audit log.

**Tech Stack:** Node 24, TypeScript strict ESM (`.js` imports), Fastify 5, Drizzle/better-sqlite3, zod v4, React 19, TanStack Query, Vitest + msw, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-15-descriptions-backups-design.md`

## Global Constraints

- Never write to Planning Center. Never send saved secrets to the browser or into a downloaded file.
- Never let an explicit track reach Spotify (existing `assertNoExplicit`; don't weaken it).
- New schema goes through a numbered migration in `migrations/` (next: `0004_...sql`) with `migrations/compat.json` and the migration-compat check kept green; follow how 0002/0003 were added (schema.ts comment names the migration).
- No `planningcenteronline.com` string in `src` outside `src/server/pco/`.
- Do not run prettier (no config; it reformats whole files). Match the surrounding style by hand.
- If docs screenshots are regenerated, revert incidental PNG changes you did not intend.
- Commits: author/committer `Jacob Heisterkamp <jmheist@users.noreply.github.com>`, trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Check `package.json` for the exact test, lint, typecheck, e2e and check-compat script names; run the full suite, lint and typecheck before each commit (e2e for UI tasks).

## Review Focus

- A playlist with a description template whose plan changes gets the new rendered description once, not on every sync; a playlist with no template keeps today's behaviour exactly (fill the default only when Spotify's description is null).
- A description longer than 300 characters after rendering (a long plan title) is cut to 300, never rejected by Spotify mid-sync.
- The downloaded backup file has zero rows in `secrets` and `sessions`; the live database is untouched by the stripping.
- An uploaded file that is not SQLite, lacks `schema_meta`, is over 200 MB, or comes from a newer schema is refused with a clear message and nothing is restored; the setup-screen restore is refused once an owner exists.
- After restoring a stripped backup, the app starts, people can sign in with their old password, and Connections shows Planning Center and Spotify as needing to be reconnected (no crash on missing secrets).

---

### Task 1: Descriptions — server

**Files:** `migrations/0004_playlist_description.sql` (+ `migrations/compat.json` if the pattern needs it), `src/server/db/schema.ts`, `src/shared/playlistName.ts` (or a sibling `src/shared/playlistDescription.ts`), `src/server/spotify/client.ts`, `src/server/routes/mappings.ts`, `src/server/sync/apply.ts` and/or `src/server/sync/runner.ts`, `src/web/api.ts` types only if the API response type lives there. Tests beside the existing ones (`test/server/routes/mappings*.test.ts`, `test/server/sync/*`, `test/shared/*` or wherever playlistName is tested).

**Interfaces (Produces):**
- Columns `mappings.description_template text` (null = default line) and `mappings.description_last_set text` (null = never written by the app). Drizzle fields `descriptionTemplate`, `descriptionLastSet`.
- `export const MAX_PLAYLIST_DESCRIPTION = 300;`
- `descriptionProblem(text: string, type: PlaylistType): string | null` — returns a human message for: over 300 characters (before rendering), placeholders on a songbook, unknown `{...}` placeholder (reuse the name rules where they apply). Empty/whitespace means "use the default" and is not a problem.
- `renderDescription(template: string, plan: NamePlan | null): string` — renders placeholders like `renderName` (no plan → strip placeholders like the name code does), trims, and cuts to 300 characters.
- `SpotifyClient.createPlaylist(name, isPublic, description?)` — uses `description ?? PLAYLIST_DESCRIPTION`.
- Mapping API: create and PATCH accept `description?: string | null` (null or blank clears to default). GET mapping responses include `description: string | null` (the template). Duplicate copies the template.
- Writing rules:
  - Create with a template: render with the plan used for the name, pass it to `createPlaylist`, store `descriptionLastSet`. Linking an existing Spotify playlist with a template: `updatePlaylistDetails({ description })` and store it.
  - PATCH that changes the template: render now (current plan if any) and write it to Spotify immediately if the playlist exists; store `descriptionLastSet`. PATCH to null: set `descriptionTemplate=null`, leave Spotify's text as is, `descriptionLastSet=null`.
  - Sync (per mapping, after a successful apply): if `descriptionTemplate` is set, render with the plan the tracks came from (songbook: no plan); when it differs from `descriptionLastSet`, `updatePlaylistDetails({ description })`, store it, and audit `playlist.description_set` (before/after). A failure to set the description logs a warning and does not fail the sync (same as today's default fill).
  - No template: keep today's `apply.ts` behaviour exactly.

- [ ] **Step 1: Failing tests** — `descriptionProblem` (301 chars → problem; songbook with `{plan-title}` → problem; blank → null); `renderDescription` (placeholders; long plan title cut to 300; no plan strips placeholders); route: create with description passes rendered text to `createPlaylist` and stores both columns; PATCH change writes once to Spotify; PATCH null resets; GET returns `description`; sync: template + new plan → one `updatePlaylistDetails` with the new text, second sync with same plan → none; no template → unchanged behaviour (existing tests still pass); a Spotify error on description does not fail the sync.
- [ ] **Step 2: Run, verify failing.**
- [ ] **Step 3: Implement** (migration first; check-compat must pass).
- [ ] **Step 4: Full suite, lint, typecheck, check-compat.**
- [ ] **Step 5: Commit** `feat(playlists): per-playlist Spotify description with placeholders`

### Task 2: Descriptions — web

**Files:** the shared playlist form used by Add/Edit (find it: `src/web/components/MappingForm*` / `src/web/pages/Playlists.tsx` / Setup's add-playlist step), `src/web/api.ts`, tests `test/web/MappingForm.test.tsx`, `test/web/Playlists.test.tsx`, e2e if a playlist form spec exists, docs (`README.md` feature list if it lists playlist options; the docs page that explains playlist names/placeholders).

**Interfaces (Consumes Task 1):** create/PATCH `description: string | null`, GET `description`, `MAX_PLAYLIST_DESCRIPTION`, `descriptionProblem` from `src/shared`.

- Optional textarea **Description** under the name, placeholder text showing the default line, a live "N / 300" count, the same placeholder hint as the name field (hidden for songbook), inline error from `descriptionProblem`.
- Edit sends `description` only when changed; clearing the box sends `null` and the hint says the default line will be used for new playlists (existing Spotify text stays).

- [ ] **Step 1: Failing tests** — Add sends `description`; Edit pre-fills it and sends only on change; clearing sends null; 301 chars shows the error and disables save; songbook shows the placeholder error for `{plan-title}`.
- [ ] **Step 2–4:** Run failing → implement → full suite, lint, typecheck, e2e.
- [ ] **Step 5: Commit** `feat(web): Description field on Add and Edit playlist`

### Task 3: Backup download and restore from a file — server

**Files:** `src/server/backup/backup.ts`, `src/server/routes/settings.ts` (`registerBackupRoutes`), `src/server/routes/setup.ts`, tests `test/server/restore.test.ts` / `test/server/routes/settings.test.ts` / `test/server/routes/setup.test.ts` (or a new `test/server/routes/backupFile.test.ts`).

**Interfaces (Produces):**
- `createDownloadBackup(dbPath: string, tmpDir: string, meta: BackupMeta): string` — VACUUM INTO a temp file, open it, `DELETE FROM secrets; DELETE FROM sessions;`, VACUUM it, close, return its path. The live DB is never modified.
- `inspectBackupFile(path: string): { schemaVersion: number; appVersion: string }` — throws a typed `BackupFileError(code, message)` when the file is not SQLite or has no `schema_meta` (codes `not_a_backup`).
- `GET /api/backups/download` (owner): streams the stripped copy with `content-type: application/octet-stream` and `content-disposition: attachment; filename="pco-playlist-sync-backup-YYYY-MM-DD.db"` (org-local date), deletes the temp file after sending, audits `backup.downloaded`.
- `POST /api/backups/upload` (owner): raw body `application/octet-stream`, `bodyLimit` 200 MB → 413 `too_large`. Writes to a temp file, `inspectBackupFile`; schema newer than this app's `SCHEMA_VERSION` → 409 `backup_too_new` ("This backup is from a newer version of the app. Update this install first."). Otherwise moves it into the backups folder with a name `listBackups` accepts (`app-<appVersion>-uploaded-s<schema>-<iso>.db`) and returns `{ file }`. Restoring then uses the existing `POST /api/backups/:file/restore` with `{ confirm: true }`.
- `POST /api/setup/restore` (no auth; only while no user exists, else 403 `owner_exists`): same upload checks, then calls `restartApp({ restoreFrom, actor: { kind: 'system' } })` and answers 202 `{ restarting: true }`.
- Register an `application/octet-stream` content-type parser scoped to these routes only.

- [ ] **Step 1: Failing tests** — download: owner gets an attachment whose SQLite has 0 secrets/sessions rows but the mappings/settings rows; live DB still has its secrets; non-owner 403. Upload: random bytes → 400 `not_a_backup`; > limit → 413; newer schema → 409; valid → file listed by `GET /api/backups`. Setup restore: with no users → 202 and `restartApp` called with the saved path (inject a fake `restartApp`); with a user → 403. Restoring a stripped DB then starting services: `pcoConnected()` false and no throw (use the existing restore/startup test helpers).
- [ ] **Step 2–4:** Run failing → implement → full suite, lint, typecheck.
- [ ] **Step 5: Commit** `feat(backups): download a data-only backup and restore one from a file`

### Task 4: Backup download and restore from a file — web and docs

**Files:** `src/web/pages/Settings.tsx` (`Backups` component), `src/web/pages/Setup.tsx` (owner step), `src/web/api.ts`, tests `test/web/Settings.test.tsx`, `test/web/Setup.test.tsx`, e2e `e2e/settings.spec.ts`, docs `docs/upgrade-rollback.md` (new section "Moving to a new machine"), `README.md` if it lists backup features.

**Interfaces (Consumes Task 3):** the three routes above and their error codes.

- Settings → Backups and version (owner only; others see the list as today):
  - **Download backup** button → triggers the file download (plain link/`<a download>` to the GET route is fine). Note under it: "The file holds your playlists, song choices, settings and users. It doesn't include the Planning Center or Spotify keys; you'll reconnect those after restoring."
  - **Restore from a file…** → file picker → upload → then the same confirm dialog the existing Restore uses ("This replaces all current data…") → restore → existing restarting UI.
  - Errors show the server's message.
- Setup, first (owner) step: a secondary link **Moving from another install? Restore a backup** → file picker → upload to `/api/setup/restore` → "Restoring… the app restarts, then sign in with your old email and password" and poll `/api/health` then go to `/login`.
- Docs: "Moving to a new machine" — download on the old install, install fresh, choose Restore a backup on the first setup screen, sign in, then Settings → Connections to reconnect Planning Center and sign in to Spotify (Spotify redirect URI must be added to the Spotify app if the address changed).

- [ ] **Step 1: Failing tests** — download link points at `/api/backups/download` and is owner-only; restore-from-file uploads the chosen file as octet-stream, shows the confirm, then calls restore with `{ confirm: true }`; a 409 `backup_too_new` shows its message; Setup link uploads to `/api/setup/restore` and shows the restarting message.
- [ ] **Step 2–4:** Run failing → implement → full suite, lint, typecheck, e2e.
- [ ] **Step 5: Commit** `feat(web): download a backup and restore one from a file`

### Task 5: Connections leftovers

**Files:** `src/server/spotify/auth.ts`, `src/server/routes/connections.ts`, `src/web/pages/Settings.tsx` and/or `src/web/components/Tabs.tsx` / `src/web/pages/Connections.tsx`, tests `test/server/spotify/auth.test.ts`, `test/server/routes/setup.test.ts`, `test/web/Connections.test.tsx` / `test/web/Settings.test.tsx`.

- **Return destination after time-out:** `POST /api/connections/spotify/start` with `returnTo:'settings'` also sets cookie `pps_spotify_return=settings` (`HttpOnly`, `SameSite=Lax`, `Path=/callback`, `Max-Age=3600`; `Secure` when the request is HTTPS). `/callback` uses the destination from the pending state when known, otherwise this cookie (only the exact values `setup`/`settings`), otherwise `/setup`; it always clears the cookie. With `returnTo:'setup'` or none, clear any existing cookie.
- **Clear the error when leaving the tab:** switching away from the Connections tab removes `spotifyError` from the URL (other params kept).
- **Audit refused switches:** the Spotify account guard writes `connection.spotify_refused` (`targetType 'spotify'`, `after: { attemptedUserId, attemptedDisplayName }`) before throwing; the PCO organization guard in `PUT /api/connections/pco` writes `connection.pco_refused` (`targetType 'pco'`, `targetId` attempted org id, `after: { orgName }`) before throwing. Make sure the Audit log page shows readable labels for both actions if it maps action names to text.

- [ ] **Step 1: Failing tests** — callback with an unknown/expired state and cookie `settings` → `/settings?tab=connections&spotifyError=failed`, cookie cleared; cookie with another value → `/setup…`; start with `returnTo:'settings'` sets the cookie; Settings: open `?tab=connections&spotifyError=failed`, switch to another tab → URL has no `spotifyError`; refused Spotify account and refused PCO org each write one audit row with the fields above.
- [ ] **Step 2–4:** Run failing → implement → full suite, lint, typecheck.
- [ ] **Step 5: Commit** `fix(connections): return to Settings after a sign-in time-out, clear stale errors, audit refused switches`
