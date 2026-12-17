# Usage reporting

Once a day, PCO Playlist Sync sends a small report of **anonymous counts** to a service run by the app's developer. It helps him see whether anyone else uses the app, which versions are in use, and where people run into trouble, such as songs that never match. It is on by default, and you can turn it off at any time.

## What is sent

Numbers, and a few fixed words such as the app version. Here is a real example of a report:

```json
{
  "schema": 1,
  "installId": "3f6c1b0e-8a54-4a0b-9d1e-2c7a5e6f9b10",
  "appVersion": "0.1.0",
  "updateChannel": "stable",
  "runtime": "docker",
  "arch": "arm64",
  "installAgeDays": 12,
  "users": 3,
  "companionKeys": 1,
  "playlists": { "setlist": 2, "songbook": 1, "plan": 1, "disabled": 0 },
  "attention": { "ok": 3, "frozen": 0, "choose_plan": 0, "no_upcoming": 0, "waiting_for_songs": 1,
                 "playlist_missing": 0, "connection_broken": 0, "sync_error": 0 },
  "reviewQueue": { "low_confidence": 0, "close_call": 1, "no_match": 2, "explicit": 0,
                   "pco_link_changed": 0, "other_arrangement": 0 },
  "syncs": { "runs": 24, "ok": 23, "partial": 1, "error": 0, "manual": 2, "api": 0,
             "playlistsUpdated": 3, "playlistsUnchanged": 90, "playlistsFailed": 1 },
  "songs": { "auto": 10, "pcoLink": 4, "manual": 1, "unmatched": 2 },
  "errors": { "spotify_rate_limit": 1 },
  "settings": { "syncIntervalMinutes": 60, "skipWords": 2, "customThemes": 0, "themeIsDefault": true }
}
```

In plain words:

- **installId**: a random code made the first time a report is sent. It is not made from anything about you or your church. It is kept in a file named `install-id` in your data folder. A backup does not include it, so a copy restored on a new machine gets a new one.
- **appVersion, updateChannel, runtime, arch**: which version and update channel you run, whether it runs in Docker, and the computer's type (for example `arm64`).
- **installAgeDays**: how many days ago the first user was created.
- **users, companionKeys**: how many people have accounts and how many API keys exist.
- **playlists**: how many playlists of each kind you have.
- **attention**: how many playlists are in each state right now (up to date, waiting for songs, and so on).
- **reviewQueue**: how many songs are waiting on **Needs review**, by reason.
- **syncs**: what syncs did since the last report: how many ran, how many worked, and how many playlists changed.
- **songs**: how songs were matched since the last report (automatically, by a link in Planning Center, by hand, or not at all).
- **errors**: how many things failed since the last report, by a fixed kind such as `spotify_rate_limit`. Only the kind is sent, never the message.
- **settings**: your sync interval, how many skip words and custom themes you have, and whether you use the default theme.

"Since the last report" means the last day, and never more than 7 days.

## What is never sent

- Names or email addresses of any person, and your church's name.
- Anything from Planning Center: your organization, plan titles, people, service types, or song titles and artists.
- Anything from Spotify: your account, or playlist names.
- Error messages, web addresses, passwords, tokens or API keys.
- Your IP address. The service does not store it.

## See exactly what was sent

In the app, open **Settings**, then **Backups and version**, then **Usage reporting**, and choose **Show the last report**. It shows the last report exactly as it was sent, and when.

## Turn it off

- **In the app:** go to **Settings → Backups and version → Usage reporting** and switch it off. This works for the owner and for admins.
- **When you set up:** untick **Send anonymous usage counts to help improve the app** on the last setup step.
- **For good, with Docker:** add this line to the `.env` file next to `compose.yaml`, then run `docker compose up -d`:

  ```
  REPORTING=off
  ```

  This hides the switch in the app too. If your `compose.yaml` is older, replace it with the current one from this repository first. It needs a line that passes `REPORTING` to the app.

If you installed before this feature existed, the top of the **Settings** page shows a one-time notice after you upgrade, with **OK** and **Turn off**. Nothing is sent until an admin has answered it there (or changed the switch under **Usage reporting**).

## Where it goes and how long it is kept

Reports go to a small service run by the app's developer on Cloudflare, at `https://pco-playlist-sync-reports.pco-playlist-sync-reporter.workers.dev`. Only the developer can see the data. He sees totals and a table of installs by the random code, with no way to tell who is behind one. Reports are deleted after 400 days.

The app sends one report a day at most. If it can't reach the service, it just tries again later and never tells you.

## Copy diagnostics

This is separate from the daily report, and it sends nothing by itself. If something goes wrong, open **Settings → Logs** and choose **Copy diagnostics**. It copies a short text with the version, playlist counts, songs waiting on review, and the last few error kinds with times. The footer's **Report a problem** link opens a new GitHub issue with the same text filled in. You see it first and decide whether to post it. Please describe what went wrong in your own words above it.
