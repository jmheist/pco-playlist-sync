# Install on a Mac

This runs PCO Playlist Sync in Docker on a Mac that stays on (a Mac mini works well).

## What you need

- A Mac with [OrbStack](https://orbstack.dev) or Docker Desktop, installed and running.
- Terminal.

The installer never uses `sudo`.

## Option A: the installer

1. Start OrbStack or Docker Desktop.
2. In Terminal, run:

   ```sh
   curl -fsSL https://github.com/jmheist/pco-playlist-sync/releases/latest/download/install-mac.sh | bash
   ```

   The installer checks that Docker is installed and running, writes `compose.yaml` and `.env` into `~/pco-playlist-sync`, starts the app, waits until it answers and opens it in your browser.

3. Follow the setup wizard: [Planning Center](setup-pco.md), then [Spotify](setup-spotify.md).

**Before the first stable release (0.1.0)** the address above returns a 404, because only betas exist so far. Run the installer from the `dev` branch and choose the beta:

```sh
curl -fsSL https://raw.githubusercontent.com/jmheist/pco-playlist-sync/dev/scripts/install-mac.sh | bash -s -- --version beta
```

Options (add them after `bash -s --` when you pipe from curl, or run the downloaded script directly):

| Option | Meaning |
|---|---|
| `--dir <folder>` | Install into this folder instead of `~/pco-playlist-sync`. |
| `--port <number>` | Publish the app on this port instead of 8888. The installer writes `PPS_PORT=<number>` into `.env` (you can edit that line later) and sets `PUBLIC_URL` to `http://127.0.0.1:<number>`. That only affects invite links. It does not change the Spotify redirect (see below). |
| `--version <tag>` | Run this image tag instead of `latest`: `beta`, or a version such as `0.1.0`. The installer writes it into `.env` as `PPS_VERSION` (see [Upgrade, roll back and recover](upgrade-rollback.md)). Setting `PPS_VERSION` in the environment does the same. |
| `--help` | Show the usage line. |

For example, to install on port 9000:

```sh
curl -fsSL https://github.com/jmheist/pco-playlist-sync/releases/latest/download/install-mac.sh | bash -s -- --port 9000
```

If the port is already in use, the installer stops with a message before changing anything. If the image can't be downloaded (for example `latest` before the first stable release), it stops with a message saying what to change. Running the installer again on an existing install keeps your existing `compose.yaml` and `.env`, including the version and port, and just makes sure the app is running.

## Option B: by hand

1. Make a folder and go into it:

   ```sh
   mkdir -p ~/pco-playlist-sync/data && cd ~/pco-playlist-sync
   ```

2. Save [`compose.yaml`](../compose.yaml) from this repository (or from the latest release) into that folder.
3. Create a file named `.env` next to it with (`PPS_PORT=<number>` can also go here to use a port other than 8888):

   ```
   PPS_OWNER=jmheist
   PPS_VERSION=latest
   ```

   Before the first stable release (0.1.0), use `PPS_VERSION=beta`.

4. Start the app:

   ```sh
   docker compose up -d
   ```

5. Open <http://127.0.0.1:8888>.

## Where things are

| What | Where |
|---|---|
| Settings for Docker | `~/pco-playlist-sync/compose.yaml` and `.env` |
| All app data | `~/pco-playlist-sync/data` (database, `secret.key`, `backups`) |

## Daily use

```sh
cd ~/pco-playlist-sync
docker compose logs -f        # watch the log (Ctrl-C to stop watching)
docker compose stop           # stop the app
docker compose up -d          # start it again
```

The app restarts by itself after a reboot, as long as Docker starts at login. In OrbStack or Docker Desktop, turn on "start at login".

## Using the app from other devices

Other devices on your network can open `http://<the Mac's address>:8888`. Two things to know:

- Set `PUBLIC_URL` in `.env` to the address people use, then run `docker compose up -d`. Invite links use it.
- The Spotify redirect is separate. On plain HTTP it is always `http://127.0.0.1:8888/callback`, even if you changed the port or set `PUBLIC_URL`, and you finish sign-in by copy and paste. Only an `https://` `PUBLIC_URL` (or opening the app over HTTPS) changes it, to `https://<host>/callback`. See [Set up Spotify](setup-spotify.md).

For HTTPS, see the settings table in the [README](../README.md#settings-you-can-change).

## Upgrade and roll back

```sh
cd ~/pco-playlist-sync
docker compose pull && docker compose up -d
```

To roll back, set `PPS_VERSION` in `.env` to the earlier version and run `docker compose up -d`. Details: [Upgrade, roll back and recover](upgrade-rollback.md).

## Back up

The app makes a database backup before every upgrade (in `data/backups`). To keep a copy of everything, stop the app and copy the whole `data` folder, including `secret.key`. The Planning Center and Spotify credentials stored in a backup cannot be decrypted without the `secret.key` that goes with it.

## Remove

```sh
cd ~/pco-playlist-sync && docker compose down
```

This removes the container. Your data stays in `~/pco-playlist-sync/data` until you delete that folder.
