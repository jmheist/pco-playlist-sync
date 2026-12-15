# Change Planning Center and Spotify keys from Settings — design

Approved by Jacob on 2026-12-14 (small change).

## Intent
After setup, the owner can only reach the Planning Center and Spotify credential forms through the dashboard's
"Reconnect" buttons, which only appear when something is broken. Jacob wants to change them from Settings at any
time (for example after rotating a token or moving the Spotify app).

## Goals
- A **Connections** tab in Settings (after "Sync and matching") showing:
  - Planning Center: connected organisation name, with **Change keys** (client ID + secret form).
  - Spotify: app client ID and signed-in account, with **Change app keys** (client ID + secret) and **Sign in again**.
- After saving new Spotify app keys, the panel goes straight into the Spotify sign-in.
- Spotify sign-in started from Settings returns to Settings (`/settings?tab=connections`) in the HTTPS "direct"
  flow, including errors; the "paste the address" flow works inline as in setup.
- Signing in with a **different Spotify account** is refused while any playlist mappings exist; the current
  sign-in is kept and the message says why. (Mirrors the existing Planning Center different-organisation rule.)

## Non-goals / anti-goals
- Never show saved secrets (only org name, Spotify client ID, account name).
- Never write to Planning Center: the key check is the existing GET-only organisation read.
- No DB migrations: the connected Spotify user id is a key/value setting, not in the editable allowlist.

## Approaches
1. **Settings tab reusing the setup step forms (chosen).** The server routes already allow changes at any time
   with all the needed checks; only UI and the Spotify account guard are missing.
2. Link from Settings to the setup wizard. Rejected: Jacob prefers things on the page itself (same call as the
   Appearance tab), and the wizard returns to the wizard.
3. New server endpoints just for Settings. Rejected: duplicates the existing ones.

## Decisions
- Spotify account guard: store `spotifyUserId` (setting) on each successful sign-in; installs without it learn it
  from the `/api/connections` probe (`me()`), like `pcoOrgId`. In `completeAuth`, after reading `/v1/me` and
  before saving tokens: if a known id differs and a mapping exists, throw a distinct error →
  409 `spotify_account_mismatch`; nothing is saved.
- Return destination: `startAuth(redirectUri, returnTo)` keeps `returnTo` (only `'setup' | 'settings'`) with the
  pending state; `/callback` redirects to `/setup` or `/settings?tab=connections`, with `spotifyError=<code>`
  (new code `account` for the mismatch).
- `GET /api/connections` also returns `spotify.clientId` (not secret) so the tab can show it.

## Left to the builder
Exact copy, layout within the panel, sharing vs. extracting the setup form components.
