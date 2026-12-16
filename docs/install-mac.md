# Install on a Mac

This puts PCO Playlist Sync on a Mac. It takes about 15 minutes the first time, plus the Planning Center and Spotify setup. You will paste one line into an app called Terminal. You do not need to understand it.

## Which Mac to use

Use a Mac that is **normally on and connected to the internet**, such as an office Mac or a Mac mini at church. Your playlists only update while the app is running. If the Mac is asleep, switched off or offline, the playlists stop updating until it is back.

A laptop that is closed most of the week is a poor choice. After you finish the steps below, also read [Keep it running](#6-keep-it-running).

## Install, step by step

### 1. Install Docker

Docker is a free app that runs PCO Playlist Sync for you. Pick one of these. Either works.

- [OrbStack](https://orbstack.dev) is lighter and quicker.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) is the better-known one.

1. Open the link for the one you picked and download it.
2. Open the downloaded file and drag the app into your Applications folder, or follow the installer it shows.
3. Open the app from Applications. You may be asked to click **Open**, to allow it, or to type your Mac password. This is normal for Docker.
4. Click through its welcome screens. You do not need to sign up or sign in to use it.

You will see Docker's window or a small icon at the top of the screen. That means it is running.

### 2. Open Terminal

1. Open Finder, then Applications, then Utilities.
2. Open **Terminal**.

You will see a window with a line of text ending in `%` or `$`, and a blinking cursor. That is where you paste the line in the next step.

### 3. Paste the install line

1. Copy this whole line:

   ```sh
   curl -fsSL https://github.com/jmheist/pco-playlist-sync/releases/latest/download/install-mac.sh | bash
   ```

2. Click in the Terminal window and paste it (Command-V).
3. Press Return.

**Before the first stable release (0.1.0)** that line returns a 404, because only betas exist so far. Run the installer from the `dev` branch and choose the beta instead:

```sh
curl -fsSL https://raw.githubusercontent.com/jmheist/pco-playlist-sync/dev/scripts/install-mac.sh | bash -s -- --version beta
```

### 4. Wait for it to finish

The installer downloads the app, which can take a few minutes. You will see lines of text scroll by, then "Waiting for the app to start" with dots appearing. That is normal.

When it works, you will see "Ready." and a message that starts "PCO Playlist Sync is at". Your web browser then opens by itself on the app.

The installer does not change anything else on your Mac. It never asks for your Mac password.

### 5. Follow the setup wizard

Your browser shows a page called **Set up**, with steps down the side. Go through them in order:

1. **Owner account**: choose an email and a password. This is the login for the app, not for Planning Center or Spotify.
2. **Planning Center**: follow [Set up Planning Center](setup-pco.md).
3. **Spotify app** and **Spotify sign-in**: follow [Set up Spotify](setup-spotify.md).
4. **Playlists**: build your first playlist, then choose **Finish setup**.

When it is done, you will see "Setup is complete". Choose **Go to your playlists**.

### 6. Keep it running

Do this once, so the playlists keep updating without you thinking about it.

**Stop the Mac from sleeping:**

1. Open System Settings.
2. Choose **Energy**. On a laptop, choose **Battery**, then **Options**.
3. Turn on **Prevent automatic sleeping when the display is off**.

The screen can still turn off. Only the Mac itself stays awake.

**Make Docker open when the Mac starts:**

1. Open OrbStack or Docker Desktop.
2. Open its settings (also called preferences).
3. Look for the setting to open or start the app at login and turn it on.

The exact wording is different in each app. With this on, Docker starts after the Mac restarts, and the app starts with it.

### If something goes wrong

- **"Docker was not found" or "Docker is installed but not running".** Open OrbStack or Docker Desktop from Applications and wait until its window or icon shows it is running. Then paste the install line into Terminal again. It is safe to run it again.
- **"Port 8888 is already in use".** Something else on the Mac is using the address the app needs. If you have installed the app before, it may already be running. Open <http://127.0.0.1:8888> in your browser to check. If not, restart the Mac and run the install line again. If it still happens, use a different port, as described under "For technical users" below.
- **The browser did not open.** Open your browser yourself and go to <http://127.0.0.1:8888>.
- **The installer says "The app did not answer yet".** Wait a minute, then try <http://127.0.0.1:8888> in your browser. If the page still does not load, make sure Docker is running and run the install line again.

If you are still stuck, [open an issue on GitHub](https://github.com/jmheist/pco-playlist-sync/issues) and say which step you reached and what you saw.

## For technical users

The installer never uses `sudo`. It checks that Docker is installed and running, writes `compose.yaml` and `.env` into `~/pco-playlist-sync`, starts the app, waits until it answers and opens it in your browser.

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

### Doing it by hand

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

   To turn off the anonymous daily usage counts for good, add `REPORTING=off` on a line of its own. See [Usage reporting](usage-reporting.md).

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

The app restarts by itself after a restart of the Mac, as long as Docker opens at login (see [Keep it running](#6-keep-it-running)).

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
