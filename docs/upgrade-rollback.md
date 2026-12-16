# Upgrade, roll back and recover

Commands below assume you are in the folder that holds `compose.yaml` and `.env` (`~/pco-playlist-sync` on a Mac, `/opt/pco-playlist-sync` inside a Proxmox container).

## Which version am I running?

The version is set by `PPS_VERSION` in `.env`. If the line is missing, it is `latest`.

| `PPS_VERSION` | You get |
|---|---|
| `latest` | The newest **stable** release. |
| `0.2.0` (an exact version) | Exactly that release. Nothing changes until you edit the line. |
| `0.2` | The newest patch release of 0.2. |
| `0` | The newest release of 0.x. |
| `beta` | The newest **beta** (testing build). |
| `0.3.0-beta.4` | Exactly that beta. |

Stable releases are published as `X.Y.Z`, `X.Y`, `X` and `latest`. Betas are published as `X.Y.Z-beta.N` and `beta`. Use stable for the machine your team depends on. Betas appear every time new work is merged for testing and can have rough edges.

The **Settings** page also has an **update channel** setting, stable or beta, on the **Sync and matching** tab. It only decides which kind of release the app tells you about. The app checks GitHub once a day and shows a notice. It never updates itself.

## Upgrade

1. Read the release notes for the new version on the project's GitHub Releases page.
2. Run:

   ```sh
   docker compose pull && docker compose up -d
   ```

   If you pinned an exact version, first change `PPS_VERSION` in `.env` to the new one.

3. Open the app. If a banner or Settings → Logs mentions a problem, see [Recovery](#recovery) below.

On start, the app saves a backup of the database **before** it changes anything. Backups live in `data/backups`, and each file name records the app and database version it holds. A backup is only made when the database actually needs to change.

## Roll back one version

Every release keeps its database compatible with the release before it. That means going back **one** version is safe and loses nothing:

1. Edit `.env` and set `PPS_VERSION` to the previous version (for example `0.1.0`).
2. Run:

   ```sh
   docker compose pull && docker compose up -d
   ```

Anything you did in the newer version (playlists, matches, users, settings) is still there. One exception in behavior: a Plans playlist (one made from several plans) follows only its first plan in the previous release, and skipped plans are ignored, until you upgrade again. Likewise, the app shows the previous release's look, and your custom [themes](themes.md) come back when you upgrade again.

## Rolling back further

If you go back two or more versions, the older app may not understand the database. It will not touch the data. It starts in **recovery mode** instead.

The safe options are, in order of preference:

1. Run the newer version again (set `PPS_VERSION` back).
2. Restore the backup that was taken just before the upgrade (below). Changes made after that backup are lost.

To avoid this, upgrade one version at a time. Before a big jump, and before any restore, stop the app and make a copy of the whole `data` folder (`docker compose stop`, then copy the folder, `secret.key` included). Restoring replaces the current database, so that copy is your way back.

## Recovery

### Recovery mode

If the database is too new for the version you are running, every page shows "This database belongs to a newer version". Nothing has been changed. `/api/health` reports `recovery`.

### Restore a backup

From the command line. This always works, even if nobody can sign in:

1. List the backups (the container must be running):

   ```sh
   docker exec pco-playlist-sync pps list-backups
   ```

   Each line shows the file name, when it was made, and the app and database versions inside it. Pick the one from before the upgrade that caused the trouble.

2. Stop the app and **copy the whole `data` folder somewhere safe** (including `secret.key`). Then restore and start it again:

   ```sh
   docker compose stop
   docker compose run --rm --no-deps pco-playlist-sync pps restore-backup <file name>
   docker compose up -d
   ```

   The restore first saves the current database as a safety copy in `data/backups` (a file with `-pre-restore` in its name) and prints its name. If something goes wrong you can restore that file the same way. The copy of the `data` folder you just made is still the most complete fallback. The rest of the output may include warnings. Read them. In particular, users, sessions and API keys that were removed after that backup was taken come back, so check **People** (the user list) and **Connections** (API keys) in **Settings** afterwards and revoke anything that should stay gone.

3. Make sure `PPS_VERSION` in `.env` names a version that works with the restored database (normally the one you ran when the backup was taken).

If the owner can still sign in while the newer version runs, the **Backups and version** tab in **Settings** also lists the backups and can restore one with a button. The app saves a safety backup of the current data first.

### Forgot the owner's password

```sh
docker exec pco-playlist-sync pps reset-owner
```

It prints a temporary password for the owner and signs that account out everywhere. Sign in with it, then change it right away in **Settings**, then the **People** tab, under **Change your password** (enter the temporary password as the current one). Changing it signs the account out on every other device.

### The commands

| Command | What it does |
|---|---|
| `pps list-backups` | Lists the database backups. |
| `pps restore-backup <file>` | Replaces the database with that backup. The file name is looked up in `data/backups`; a full path also works. Only with the app stopped (see below). |
| `pps reset-owner` | Sets a new temporary password for the owner and prints it. |

`pps list-backups` and `pps reset-owner` can run with `docker exec pco-playlist-sync pps ...` while the container is running. **`pps restore-backup` must be run with the app stopped**: `docker compose stop`, then `docker compose run --rm --no-deps pco-playlist-sync pps restore-backup <file>`, then `docker compose up -d`. Do not run it with `docker exec` inside the running container; the running app still has the database open. If you named your container or service differently, use that name.

### Moving to a new machine

Use this to move the app, with its playlists, song choices, settings and users, to a new computer or server.

1. On the old install, sign in as the owner, open **Settings**, then **Backups and version**, and choose **Download backup**. Keep the file. It doesn't include the Planning Center or Spotify keys.
2. Install the app on the new machine (see [the Mac install guide](install-mac.md) or [the Proxmox install guide](install-proxmox.md)) and open it. Don't create an owner account.
3. On the first setup screen, choose **Moving from another install? Restore a backup** and pick the file. The app restarts.
4. Sign in with your old email and password.
5. Open **Settings**, then **Connections**. The backup has none of your keys, so enter them again. Planning Center: enter the client ID and secret. Spotify: choose **Change app keys**, enter your Spotify app's client ID and secret, then sign in to Spotify.
6. If the new machine's address is different, add the new redirect URI shown under **Connections** to your Spotify app's settings on the Spotify developer dashboard before you sign in to Spotify.

If you already have an owner account on the new install, use **Settings**, **Backups and version**, **Restore from a file…** instead. It replaces all current data, after a confirmation.

### Also keep `secret.key`

This applies if you copy `app.db` by hand or with the command line. The **Download backup** button in the app leaves the credentials out on purpose, so a downloaded file needs no `secret.key`; you re-enter the keys after restoring it, as above. A raw copy of `app.db` still holds the credentials, encrypted. Your Planning Center and Spotify credentials are stored in it **encrypted**, and the key is the file `data/secret.key`. If you move a raw copy to a new machine, copy `secret.key` along with the database. If the file is missing, the app creates a **new** key on the next start. The new key cannot open the old credentials. The app still starts and you can still sign in, but it treats Planning Center and Spotify as disconnected: the dashboard shows **Reconnect** banners, syncing stops, and the log says which stored credentials cannot be decrypted (names only, never values). To fix it, either put the original `secret.key` back and restart, or reconnect both in **Setup** (enter the Planning Center client ID and secret again, then the Spotify app details and sign in again); the app saves them with the new key. Never delete `secret.key` and never paste it anywhere.

### Planning Center says the API version is retired

If the dashboard says Planning Center has retired the version of its API this release uses, [upgrade](#upgrade) to the newest release. You don't need a new Planning Center token, and nothing has to be set up again. Syncing pauses until then and no playlist is changed. Rolling back below the release that moved to a newer Planning Center version brings the message back.

## Pin to avoid surprises

If you do not want to move to new releases without looking, set `PPS_VERSION` to an exact version. Then upgrades happen only when you change the line.
