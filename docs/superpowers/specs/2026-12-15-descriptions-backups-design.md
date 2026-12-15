# Playlist descriptions, backup download, and Connections leftovers — design

Approved by Jacob on 2026-12-15 (descriptions and leftovers: small change; backups: approach A).

## 1. Playlist descriptions

**Intent.** Every playlist gets the fixed text "Updated automatically from Planning Center by PCO Playlist Sync."
Jacob wants to set each playlist's own Spotify description.

- Optional **Description** field on Add playlist and Edit playlist, up to 300 characters (Spotify's limit).
- Accepts the same `{plan-title}` / `{plan-date}` placeholders as the name (setlist and plan playlists; a
  songbook has no plan, so placeholders are refused there, same rule as names).
- Blank = today's default line, with today's behaviour (filled in only when the Spotify description is empty).
- With text set, the app writes the rendered description when the playlist is created, and whenever the text it
  would write differs from what it last wrote (owner edited it, or a placeholder picked up a new plan). It does
  not rewrite every sync, so an edit made in Spotify stays until the app's own text changes.
- Existing playlists keep their current descriptions until a description is set.
- Storage: migration 0004 adds `mappings.description_template` (null = default) and
  `mappings.description_last_set` (the text the app last wrote; null = never).

## 2. Backup download and restore from a file (approach A: data only)

**Intent.** Moving the app to a new machine or rebuilding a VM. Today backups exist only as automatic
pre-upgrade copies inside the data folder, restorable from Settings → Backups and version.

- **Download backup** (owner, Settings → Backups and version): makes a fresh snapshot right then and downloads it
  as `pco-playlist-sync-backup-<YYYY-MM-DD>.db`. The downloaded copy has the `secrets` table emptied and the
  `sessions` table emptied, so the file never carries Planning Center or Spotify keys or sign-ins (they were
  encrypted with this install's key file anyway).
- **Restore from a file**:
  - Settings → Backups and version (owner, with the same "replaces all current data" confirm as today).
  - On a brand-new install, the first setup screen offers "Moving from another install? Restore a backup" —
    only while no owner exists.
  - Upload limit 200 MB; the file must be an SQLite database this app can read (has `schema_meta`). A backup from
    a newer app version is refused with a clear message; an older one is upgraded by the normal migrations.
  - Uses the existing restore path (safety backup, replace, restart).
- After restoring, people sign in with their old email and password; the dashboard then asks to reconnect
  Planning Center and sign in to Spotify (Settings → Connections).

## 3. Connections leftovers

- A Spotify sign-in started from Settings returns to Settings even after the 10-minute pending time-out or a
  restart (remember the destination in a short-lived cookie set when the sign-in starts, used only when the
  pending state is gone; values `setup` | `settings` only).
- `spotifyError` is removed from the URL when leaving the Connections tab.
- Audit rows for refused switches: `connection.spotify_refused` (different Spotify account) and
  `connection.pco_refused` (different Planning Center organization), with the attempted account/org name.

## Non-goals / anti-goals
- Never write to Planning Center. Never send saved secrets to the browser or into a downloaded file.
- No Google Drive in this round.
- The app rename is a separate piece of work.

## Approaches (backups)
A. Data only, keys re-entered after restore (chosen): harmless file, simple.
B. Everything, password-protected: seamless move, but a password to keep and working keys at risk.
C. Everything, unprotected: rejected — the file would be a working login.

## Left to the builder
Exact copy and layout; how the upload is sent (raw body vs. multipart) as long as the limit and checks hold.
