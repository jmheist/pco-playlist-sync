# PCO Playlist Sync

PCO Playlist Sync keeps Spotify playlists up to date from your Planning Center Services plans. Build the plan in Planning Center, and the playlist your team listens to follows along. You run it yourself, on a Mac or on a small server, with Docker.

![The Playlists page shows each playlist, when it last synced, and how many songs need a look.](docs/images/playlists.png)

## What it does

You pick a Planning Center service type (for example "Sunday Morning"). The app reads its plans and builds a Spotify playlist. It looks every song up on Spotify, and it asks a person to check the ones it is not sure about. It repeats this every hour by default, and you can press **Refresh all**, or the refresh button on a playlist's card, at any time.

There are three kinds of playlist:

| Kind | What it holds |
|---|---|
| **Setlist** | The songs of the current plan of a service type, in plan order. It switches to next week's plan after the last service time of the current plan ends. If that plan has no songs yet, the playlist plays the songs of the most recent past plan (from the last 90 days, skipped plans left out) and its card shows **Waiting for songs** until they're added in Planning Center. You can pin it to one future plan. |
| **Songbook** | Every song used in the plans from the last 8 weeks through the next 4 weeks (you can change both). Each song appears once. A song drops off when no plan in that window uses it. |
| **Plans** | One or more specific plans (up to 20) of a service type, for example Easter or a series of Nights of Worship. The songs are in date order. It stops syncing after the last plan's last service time and stays on Spotify as a keepsake. |

An empty plan never empties a playlist. If next week's plan has no songs yet, the playlist keeps this week's songs until songs are added.

A setlist or Plans playlist's name can include `{plan-title}` and `{plan-date}` (for a Plans playlist they come from its first plan). For example, `{plan-title} – Event Setlist` becomes "Night of Prayer – Event Setlist", and a setlist is renamed on Spotify each time it moves to a new plan. A plan with no title uses its date, for example "Dec 20". Songbooks cover many plans, so they can't use these.

Each playlist can also have its own Spotify **Description** (up to 300 characters, optional) on the Add and Edit forms. It accepts the same `{plan-title}` and `{plan-date}` placeholders (not for songbooks). Left empty, the playlist gets the default line "Updated automatically from Planning Center by PCO Playlist Sync.". The app writes your description when it creates the playlist and again whenever the filled-in text changes; it doesn't overwrite an edit you make on Spotify until then. Clearing the box only affects new playlists; the text already on Spotify stays.

Setlists and songbooks can skip plans. Skip one plan at a time with **Skip** (and **Un-skip**) on the playlist card's plan list. Or skip every plan whose title contains certain words: on a playlist's **Edit** form ("Skip plans whose title contains") or in **Settings** (the **Sync** tab) for every playlist ("Skip plans in every playlist whose title contains"). A pinned plan always plays. A skipped plan is treated as if it weren't in Planning Center.

### Checking songs

The matcher uses the song's title, author and arrangement name (and the artist of an attached video) to find the right Spotify track. **Needs review** lists the songs it is unsure about, with the best candidates. Once you choose one, the song folds down to one line ("Matched to ..."), with **Change** to pick again and **Cancel** to fold it back. If you already chose a version for another arrangement of the same song, it is suggested as a candidate.

### How often Spotify is asked

To keep Spotify's request limits calm, a sync reuses the tracks it already knows and only asks Spotify about songs that are new or changed in Planning Center, so a new song is matched straight away. Known tracks are re-checked with Spotify overnight instead, a little at a time (the oldest first, up to 150 a night, once the time in your organization's time zone is past 03:00). If Spotify later marks a track explicit, it can take a few nights before the app notices and drops it. A track you choose by hand is always checked with Spotify at that moment. Explicit tracks are never added.

### Logs

**Settings** has six tabs: **Sync**, **Connections** (Planning Center, Spotify and API keys), **People** (the user list, invites and changing your own password; the owner can also remove people, reset passwords and hand over ownership), **Appearance**, **Backups and version**, and **Logs**. Logs has two tabs of its own: **Sync runs**, what each sync did, and **Audit log**, who changed what in the app (playlists, users, settings, themes). The address `/settings?tab=logs&log=audit` opens the audit log directly; the old `/logs` and `/users` addresses still work.

## Our promises

- **Planning Center is read-only.** The app only reads from Planning Center. It never creates, changes or deletes anything there. This is built into the code and checked by tests.
- **Never explicit.** The app never adds a track that Spotify marks as explicit. If a song only exists in an explicit version, the song is left off and flagged for review.
- **The app owns its playlists.** The playlists the app manages are replaced to match the plan. If you add or remove a track by hand in Spotify, the app removes your change the next time the plan changes. Use a separate playlist for your own tracks.
- **Your data stays with you.** Everything is stored in one folder on your machine. Your Planning Center token and Spotify credentials are stored encrypted there (see [SECURITY.md](SECURITY.md)). The only thing that leaves is an optional, anonymous daily count, which you can turn off ([details](docs/usage-reporting.md)).

## Screenshots

| | |
|---|---|
| ![Review screen: pick the right Spotify version of a song.](docs/images/review.png) | ![Settings, Appearance: pick a theme.](docs/images/appearance.png) |
| ![Setup: connect Planning Center.](docs/images/setup-pco.png) | ![Setup: Spotify sign-in by paste-back.](docs/images/setup-spotify-paste-back.png) |

The screenshots use made-up demo data.

## What you need

- **A Mac that is normally on and connected to the internet**, such as an office Mac or a Mac mini at church. The app only updates your playlists while it is running, so it should not be on a laptop that is closed or switched off all week. (A Linux machine or a home server also works, see Proxmox below.)
- **Docker**, a free app that runs this app for you. On a Mac, use [OrbStack](https://orbstack.dev) or [Docker Desktop](https://www.docker.com/products/docker-desktop/). Either works. OrbStack is lighter, and Docker Desktop is the better-known one.
- A Planning Center account that can see the service types you want. You create a Personal Access Token ([guide](docs/setup-pco.md)).
- A Spotify **Premium** account to own the Spotify developer app ([guide](docs/setup-spotify.md)). Spotify requires Premium for developer apps. The app cannot check this for you, so it shows a reminder.

## Quick start

### Mac

New to this? The [step-by-step Mac guide](docs/install-mac.md) walks through every click. The short version:

1. Install [OrbStack](https://orbstack.dev) or [Docker Desktop](https://www.docker.com/products/docker-desktop/) (either works) and open it once.
2. Open Terminal (an app already on your Mac, in Applications → Utilities), paste this line and press Return. It writes a small setup folder in `~/pco-playlist-sync`, starts the app and opens it in your browser:

   ```sh
   curl -fsSL https://github.com/jmheist/pco-playlist-sync/releases/latest/download/install-mac.sh | bash
   ```

3. Follow the setup wizard in your browser. You will need your [Planning Center token](docs/setup-pco.md) and a [Spotify developer app](docs/setup-spotify.md).
4. Keep the Mac awake and Docker opening at login, so the playlists keep updating. The [Mac guide](docs/install-mac.md#6-keep-it-running) shows how.

More detail, including options and doing it by hand: [docs/install-mac.md](docs/install-mac.md).

> **Before the first stable release (0.1.0)** the command above returns a 404, because only betas exist so far. Install the beta instead:
>
> ```sh
> curl -fsSL https://raw.githubusercontent.com/jmheist/pco-playlist-sync/dev/scripts/install-mac.sh | bash -s -- --version beta
> ```

### Proxmox (for people who already run a home server)

Skip this unless you already run a Proxmox server at home or at church. Most people should use the Mac steps above.

On the Proxmox host, as root:

```sh
curl -fsSL https://github.com/jmheist/pco-playlist-sync/releases/latest/download/install-proxmox.sh | bash
```

Before the first stable release (0.1.0), use the beta instead: `curl -fsSL https://raw.githubusercontent.com/jmheist/pco-playlist-sync/dev/scripts/install-proxmox.sh | bash -s -- --version beta`.

It creates a small Debian container, installs Docker in it and starts the app. It asks four questions and offers a default for each. See [docs/install-proxmox.md](docs/install-proxmox.md). If you already have a Linux machine with Docker, that guide also shows the plain compose route.

## Documentation

- [Set up Planning Center](docs/setup-pco.md)
- [Set up Spotify](docs/setup-spotify.md)
- [Install on a Mac](docs/install-mac.md)
- [Install on Proxmox or Linux](docs/install-proxmox.md)
- [Themes](docs/themes.md)
- [Usage reporting](docs/usage-reporting.md)
- [Upgrade, roll back and recover](docs/upgrade-rollback.md)
- [Companion and scripting API](docs/companion-api.md)
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)

## Themes

Choose the look of the app, including the sign-in page: **Default**, **Cornerstone Worship**, or your own colours, fonts and logo. Everyone can pick light or dark for themselves. See [Themes](docs/themes.md).

## Settings you can change

These are environment variables in the `.env` file next to `compose.yaml`. Most people change none of them.

| Variable | Default | What it does |
|---|---|---|
| `PPS_VERSION` | `latest` | Which image version to run. See [upgrade and rollback](docs/upgrade-rollback.md). |
| `PPS_PORT` | `8888` | The port on your machine that the app is published on. |
| `PUBLIC_URL` | empty | The address people type to reach the app, for example `https://playlists.example.org`. Used for invite links. If it starts with `https://`, it also sets the Spotify redirect address (`<PUBLIC_URL>/callback`). With plain HTTP the Spotify redirect is always `http://127.0.0.1:8888/callback`, whatever port or `PUBLIC_URL` you use. |
| `TLS_MODE` | `off` | `off` is plain HTTP. `selfsigned` makes the app serve HTTPS with a certificate it generates. `files` serves HTTPS with your own certificate. |
| `PUBLIC_HOSTNAME` | empty | A host name to put in the self-signed certificate (in addition to `localhost` and the machine's LAN addresses). |
| `TRUST_PROXY` | off | Set to `true` only if the app sits behind your own reverse proxy. It makes the app believe the proxy's `X-Forwarded-*` headers about client address, protocol and host. It trusts every hop, so never turn it on when people can reach the app directly. |
| `LOG_LEVEL` | `info` | How much the app writes to its log. |
| `REPORTING` | on | Set to `off` to turn off the anonymous daily usage counts for good. See [Usage reporting](docs/usage-reporting.md). |
| `PORT` | `8888` | The port **inside** the container. Leave this alone and use `PPS_PORT`. |
| `DATA_DIR` | `/data` | Where the app keeps its data inside the container. Leave this alone. |

Sync interval, match strictness, log retention and the update channel are changed in the app under **Settings**, on the **Sync** tab. The Planning Center and Spotify keys are under **Settings → Connections**.

### HTTPS

- `TLS_MODE=selfsigned`: the app generates a certificate once and keeps it in `<data folder>/tls`. Browsers will warn about it until you trust it. The certificate lists `localhost`, `PUBLIC_HOSTNAME` and the machine's LAN addresses **as they were when it was made**. If the machine's address changes, the certificate is not remade by itself. Delete the `tls` folder inside your data folder and restart the app to make a new one.
- `TLS_MODE=files`: put `cert.pem` and `key.pem` in `<data folder>/tls` and restart.
- Behind a reverse proxy, leave `TLS_MODE=off`, set `TRUST_PROXY=true` and set `PUBLIC_URL` to the public address.

## Network calls the app makes

Besides Planning Center and Spotify, the app makes two small calls. It asks GitHub once a day whether a newer release exists (it only shows a notice and never updates itself). It asks YouTube's public oEmbed service (`www.youtube.com/oembed`) for the titles of videos linked in a song's Planning Center attachments, to help match songs; only the video link is sent. Once a day it also sends a small report of anonymous counts (no names, songs or plans) to help the developer see how the app is used. You can see exactly what was sent and turn it off in **Settings**. See [Usage reporting](docs/usage-reporting.md). Nothing else leaves your machine.

## Licence and trademarks

MIT licence, see [LICENSE](LICENSE). Spotify and Planning Center are trademarks of their owners. This project is not affiliated with, endorsed by or sponsored by either company.
