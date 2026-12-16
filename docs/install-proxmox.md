# Install on Proxmox (or any Linux with Docker)

There are three ways to run the app on a server:

1. The installer script creates a small Debian container (LXC) on a Proxmox host. This is the easiest if you use Proxmox.
2. A virtual machine on Proxmox, or any other Linux machine that already has Docker. You use the compose file by hand.
3. Any Raspberry Pi or small server with Docker. The image supports `amd64` and `arm64`.

## Option 1: the Proxmox installer

Run this on the **Proxmox host**, as root (for example in the host's Shell in the web UI):

```sh
curl -fsSL https://github.com/jmheist/pco-playlist-sync/releases/latest/download/install-proxmox.sh | bash
```

It asks four questions. Press Enter to accept the default shown in brackets.

| Question | Default | Meaning |
|---|---|---|
| Container ID | next free ID | The number for the new container. The script stops without changing anything if the ID is already used by a container or VM. |
| Storage for the container disk | `local-lvm` | Where the 8 GB disk goes. |
| Storage holding templates | `local` | Where the Debian template is kept. |
| Network bridge | `vmbr0` | The network the container joins (it uses DHCP). |

To skip the questions, set them as variables: `CTID`, `STORAGE`, `TEMPLATE_STORAGE`, `BRIDGE`.

To start on a specific image tag, add `--version <tag>` (for example `bash -s -- --version 0.1.0`), or set `PPS_VERSION`. The default is `latest`.

**Before the first stable release (0.1.0)** the address above returns a 404, because only betas exist so far. Run the installer from the `dev` branch and choose the beta:

```sh
curl -fsSL https://raw.githubusercontent.com/jmheist/pco-playlist-sync/dev/scripts/install-proxmox.sh | bash -s -- --version beta
```

The script then:

1. Downloads the Debian 12 template if you do not have one.
2. Creates an unprivileged container (1 core, 1 GB memory, 512 MB swap, 8 GB disk) with nesting turned on, which Docker needs, and sets it to start on boot.
3. Installs Docker from Docker's own apt repository inside the container.
4. Puts the compose file, `.env` and the data folder in `/opt/pco-playlist-sync` inside the container, with the data folder owned by user and group 1000.
5. Starts the app, waits until it answers, and prints the address, for example `http://192.168.1.60:8888`.

It never changes or removes anything that already exists. If something fails after the container is created, the script leaves the container in place and prints how to inspect or remove it.

Then follow the setup wizard: [Planning Center](setup-pco.md), then [Spotify](setup-spotify.md).

### Signing in to Spotify from a server

Spotify only accepts a plain-HTTP redirect to `127.0.0.1`. When you open the app at the container's address, use the copy-and-paste sign-in described in [Set up Spotify](setup-spotify.md). If you would rather have a normal redirect, serve the app over HTTPS (see [HTTPS](#https)) and register `https://<your host>/callback` in the Spotify app.

### Daily use

From the Proxmox host (replace `200` with your container ID):

```sh
pct exec 200 -- bash -c 'cd /opt/pco-playlist-sync && docker compose logs --tail 50'
pct exec 200 -- bash -c 'cd /opt/pco-playlist-sync && docker compose ps'
```

Or run `pct enter 200` for a shell in the container.

### Upgrade and roll back

```sh
pct exec 200 -- bash -c 'cd /opt/pco-playlist-sync && docker compose pull && docker compose up -d'
```

To roll back, run `pct enter 200`, edit `/opt/pco-playlist-sync/.env`, set `PPS_VERSION` to the earlier version, then `cd /opt/pco-playlist-sync && docker compose up -d`. More in [Upgrade, roll back and recover](upgrade-rollback.md).

### Back up

Use Proxmox's own backup (Datacenter, Backup) for the container. It covers the app data in `/opt/pco-playlist-sync/data`, including `secret.key`.

## Option 2 and 3: your own Linux machine with Docker

1. Install Docker Engine with the Compose plugin by following Docker's instructions for your system.
2. Make a folder, and a data folder **owned by user 1000**. The app runs as user 1000 inside its container, so on Linux the folder you mount must belong to that user or the app cannot write its database:

   ```sh
   mkdir -p ~/pco-playlist-sync/data && cd ~/pco-playlist-sync
   sudo chown 1000:1000 data
   ```

   (macOS with Docker Desktop or OrbStack does not need this.)

3. Save [`compose.yaml`](../compose.yaml) into that folder.
4. Create `.env` next to it:

   ```
   PPS_OWNER=jmheist
   PPS_VERSION=latest
   ```

   Before the first stable release (0.1.0), use `PPS_VERSION=beta`.

   To turn off the anonymous daily usage counts for good, add `REPORTING=off` on a line of its own. See [Usage reporting](usage-reporting.md).

5. Start it and open `http://<the machine's address>:8888`:

   ```sh
   docker compose up -d
   ```

If the app exits at once with a permission error in `docker compose logs`, the data folder's owner is wrong. Run the `chown` line again.

## HTTPS

Pick one:

- **Your own reverse proxy** (Caddy, Nginx, Traefik, Nginx Proxy Manager). Leave `TLS_MODE=off`, set `TRUST_PROXY=true` (only because the proxy is yours and is the only way in) and set `PUBLIC_URL=https://your.host.name`.
- **Built-in self-signed certificate.** Set `TLS_MODE=selfsigned` and optionally `PUBLIC_HOSTNAME=your.host.name` in `.env`, then `docker compose up -d`. Browsers will warn until you trust the certificate. If the machine's LAN address changes later, delete the `tls` folder inside the data folder and restart to make a new certificate.
- **Your own certificate.** Set `TLS_MODE=files`, copy `cert.pem` and `key.pem` into `data/tls`, then restart.

Whichever you pick, set `PUBLIC_URL` to the address people use (it is used for invite links). If it starts with `https://`, register `<PUBLIC_URL>/callback` in your Spotify app. With plain HTTP the Spotify redirect stays `http://127.0.0.1:8888/callback`.
