# Connections tab in Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner change the Planning Center and Spotify credentials from a Settings tab, and refuse a Spotify sign-in to a different account while playlists exist.

**Architecture:** The server routes for changing credentials already exist (`src/server/routes/connections.ts`). Task 1 adds the Spotify account guard, a return destination for the sign-in redirect, and the client ID in `GET /api/connections`. Task 2 adds a Connections tab to Settings, reusing the setup wizard's form components.

**Tech Stack:** Node 24, TypeScript strict ESM (`.js` imports), Fastify 5, Drizzle/better-sqlite3, zod v4, React 19, TanStack Query, Vitest + msw, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-connections-settings-design.md`

## Global Constraints

- Never write to Planning Center. The only PCO call here is the existing GET organization check.
- No DB migrations. New state is a key/value setting in `SETTING_SCHEMAS`/`SETTING_DEFAULTS` (`src/server/settings/settings.ts`), NOT added to the `/api/settings` editable allowlist.
- No `planningcenteronline.com` string in `src` outside `src/server/pco/` (writeGuard).
- Never send saved secrets to the browser; the client ID is OK to show.
- Do not run prettier (no config exists; it reformats whole files). Match the surrounding style by hand.
- Commits: author/committer `Jacob Heisterkamp <jmheist@users.noreply.github.com>`, trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Suites: `npm test` (all), `npm run lint`, `npx tsc --noEmit -p .` (or the repo's typecheck script), `npm run test:e2e`.

## Review Focus

- Saving new Spotify app keys with a different client ID clears the tokens; the owner then signs in with a *different* account while mappings exist → refused, nothing saved, Spotify stays disconnected and the message says to sign in with the account that owns the playlists.
- An install from before this change has no `spotifyUserId`: the first sign-in (or the `/api/connections` probe) learns it and never refuses.
- With zero mappings, a different account is allowed and `spotifyUserId` is updated.
- The direct (HTTPS) callback with an error started from Settings lands on `/settings?tab=connections&spotifyError=<code>`, and Settings shows that message.
- `returnTo` from the browser is never used as a raw URL: only `'setup' | 'settings'`.

---

### Task 1: Server — Spotify account guard, sign-in return destination, client ID in connections

**Files:**
- Modify: `src/server/settings/settings.ts` (add `spotifyUserId: z.string().min(1).nullable()`, default `null`, doc comment "The Spotify account that owns the playlists. Set by the app, never edited directly.")
- Modify: `src/server/spotify/auth.ts`
- Modify: `src/server/services.ts` (pass `settings` into `createSpotifyAuth`)
- Modify: `src/server/routes/connections.ts`
- Modify: `src/server/routes/errors.ts` only if errors are mapped centrally there
- Test: `test/server/spotify/auth.test.ts`, `test/server/routes/setup.test.ts` (or the route test that covers `/api/connections` and `/callback`)

**Interfaces:**
- Produces:
  - `export class SpotifyAccountMismatchError extends Error` in `auth.ts`, with `readonly displayName: string` (the account that was attempted).
  - `SpotifyAuthDeps.settings?: Settings` (optional so existing tests still compile).
  - `startAuth(redirectUri: string, returnTo?: 'setup' | 'settings')` → `{ authorizeUrl, state }` (unchanged shape).
  - `completeAuth(...)` → `{ userId, displayName, returnTo: 'setup' | 'settings' }` (returnTo defaults to `'setup'`).
  - `POST /api/connections/spotify/start` accepts an optional JSON body `{ returnTo?: 'setup' | 'settings' }` (zod enum).
  - `POST /api/connections/spotify/complete` maps `SpotifyAccountMismatchError` → `ApiError(409, 'spotify_account_mismatch', <message>)`.
  - `GET /api/connections` → `spotify.clientId: string | null` (added; secret never).
  - `/callback` redirects to `/setup` or `/settings?tab=connections`; on error appends `spotifyError=<code>` (`?` or `&` as appropriate), with new code `account` for the mismatch.

Behaviour of the guard, inside `completeAuth`, after reading `/v1/me` and **before** `saveTokens`:
- `known = settings?.get('spotifyUserId')`; if `known && known !== me.id` and at least one row exists in `mappings` → throw `SpotifyAccountMismatchError`. Message: `This is a different Spotify account (<displayName>). Your playlists belong to the account you signed in with before, so nothing was changed. Sign in with that account.`
- On success, if `settings` is given and `spotifyUserId !== me.id`, set it (actor = the given actor).
- In `GET /api/connections`, when connected and `me()` succeeds and `spotifyUserId` is null, set it with `{ kind: 'system' }` (same pattern as `pcoOrgId`). `me()` already returns `id`.

- [ ] **Step 1: Write failing tests** in `test/server/spotify/auth.test.ts` (pass a real settings store built the way other tests build it):
  - `refuses a different Spotify account while playlists exist` — seed `spotifyUserId='old-user'` and one mapping row; mock `/v1/me` returns `id:'new-user'`; `completeAuth` rejects with `SpotifyAccountMismatchError`; `secrets.get('spotify.refreshToken')` is unchanged (null if none before); `spotifyUserId` still `'old-user'`.
  - `allows a different account when there are no playlists` — no mappings; resolves; `spotifyUserId === 'new-user'`.
  - `learns the account on first sign-in` — `spotifyUserId` null; resolves; set to the me id.
  - `returns the returnTo given at start` — `startAuth(REDIRECT, 'settings')` then complete → `returnTo === 'settings'`; without it → `'setup'`.
- [ ] **Step 2: Route tests:** `/callback` for a flow started with `returnTo:'settings'` redirects `302` to `/settings?tab=connections`; a failed one to `/settings?tab=connections&spotifyError=failed`; the mismatch case gives `spotifyError=account`; `POST .../complete` mismatch → 409 `spotify_account_mismatch`; `GET /api/connections` includes `spotify.clientId` and no secret field; start with `{returnTo:'elsewhere'}` → 400.
- [ ] **Step 3: Run them, verify they fail.** `npx vitest run test/server/spotify/auth.test.ts test/server/routes/setup.test.ts`
- [ ] **Step 4: Implement** as specified above. Keep the existing `/setup` behaviour identical when `returnTo` is absent.
- [ ] **Step 5: Run the full suite, lint, typecheck; all pass.**
- [ ] **Step 6: Commit** `feat(connections): refuse a different Spotify account while playlists exist; sign-in can return to Settings`

### Task 2: Web — Connections tab in Settings

**Files:**
- Modify: `src/web/pages/Setup.tsx` — export `PcoStep`, `SpotifyAppStep`, `SpotifySignInStep` (or move them to `src/web/components/ConnectionForms.tsx` and import from both; builder's choice), adding to `SpotifySignInStep` an optional prop `returnTo?: 'setup' | 'settings'` passed to `api.startSpotify`.
- Modify: `src/web/api.ts` — `startSpotify: (returnTo?: 'setup' | 'settings')` sends `{ returnTo }` when given; `Connections['spotify']` gains `clientId: string | null`; friendly message for `spotify_account_mismatch` is the server's message.
- Create: `src/web/pages/Connections.tsx` — the tab body.
- Modify: `src/web/pages/Settings.tsx` — TABS becomes sync, `{ key: 'connections', label: 'Connections' }`, appearance, keys, password, backups; the case renders `<Connections />`.
- Modify: `src/web/pages/Setup.tsx` `spotifyErrorMessage` — add code `account`: "That was a different Spotify account. Your playlists belong to the one you signed in with before, so nothing was changed. Sign in with that account."
- Test: `test/web/Connections.test.tsx` (new), `test/web/Settings.test.tsx` (six tabs), `test/web/Setup.test.tsx` if its imports move; e2e `e2e/settings.spec.ts`.
- Docs: `docs/setup-pco.md` and `docs/setup-spotify.md` — one short paragraph each: "To change these later, open **Settings → Connections**." README only if it lists Settings tabs.

**Interfaces:**
- Consumes (Task 1): `GET /api/connections` (`pco.connected/orgName/needsReconnect`, `spotify.appConfigured/connected/displayName/clientId/needsReconnect/redirectUri/mode`), `PUT /api/connections/pco`, `PUT /api/connections/spotify/app`, `POST /api/connections/spotify/start {returnTo}`, `POST .../complete`, the `spotifyError` query param.

Panel behaviour (`Connections.tsx`), using `className="settings-group"` sections with `h2` like the Appearance tab:
- **Planning Center** section: "Connected to <orgName>." (or the needsReconnect warning). Button **Change keys** toggles the existing PCO form; on save success: collapse, show "Saved. Connected to <orgName>.", invalidate `['connections']`.
- **Spotify** section: "App client ID: <clientId>" and "Signed in as <displayName>" (or "Not signed in" / reconnect warning). Buttons **Change app keys** and **Sign in again**.
  - Change app keys → `SpotifyAppStep` form; on success invalidate `['connections']` and, if the response says `connected: false`, open the sign-in form immediately.
  - Sign in again → `SpotifySignInStep` with `returnTo="settings"`; on done collapse and invalidate.
- If the URL has `spotifyError`, show `spotifyErrorMessage(code)` as `role="alert"` in the Spotify section, and remove only that param (keep `tab=connections`) when a new sign-in starts.
- The forms' setup-only wording ("Enter new credentials only to change them") may stay; the PCO form must not need extra copy.

- [ ] **Step 1: Write failing tests** in `test/web/Connections.test.tsx` (msw, same helpers as `Settings.test.tsx`):
  - shows the org name, the Spotify client ID and the account name; no secret text anywhere.
  - **Change keys** → fill → **Test and save** sends `PUT /api/connections/pco` with the trimmed values and shows the saved message.
  - **Change app keys** → save with response `connected:false` → the **Sign in to Spotify** button appears.
  - **Sign in again** → **Sign in to Spotify** sends `POST /api/connections/spotify/start` with body `{ returnTo: 'settings' }`.
  - a 409 `spotify_account_mismatch` on complete shows the server message.
  - with `?tab=connections&spotifyError=account` the account message is shown.
  - `Settings.test.tsx`: six tabs in the order above.
- [ ] **Step 2: Run, verify failing.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: e2e** — extend `e2e/settings.spec.ts`: open `/settings?tab=connections`, see the Planning Center and Spotify headings.
- [ ] **Step 5: Run full suite, lint, typecheck, e2e; all pass.**
- [ ] **Step 6: Commit** `feat(settings): Connections tab to change Planning Center and Spotify keys`
