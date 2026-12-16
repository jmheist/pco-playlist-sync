#!/usr/bin/env bash
# Creates a small unprivileged Debian 12 LXC on a Proxmox VE host, installs Docker inside it from Docker's
# official apt repository, and starts PCO Playlist Sync. Run as root on the Proxmox host.
# Nothing existing is modified or removed: it refuses if the container ID is already used.
#
# Usage: install-proxmox.sh [--version <tag>]
#   --version  image tag to run: latest (default), beta, or a version such as 0.1.0. PPS_VERSION sets it too.
# Optional environment overrides (skip the prompts): CTID STORAGE TEMPLATE_STORAGE BRIDGE PPS_OWNER PPS_VERSION
set -euo pipefail

OWNER="${PPS_OWNER:-jmheist}"
VERSION="${PPS_VERSION:-latest}"
HOSTNAME_CT="pco-playlist-sync"

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

ask() { # ask <prompt> <default> -> echoes the answer
  local answer=""
  if [ -t 0 ]; then
    read -r -p "$1 [$2]: " answer || true
  elif [ -r /dev/tty ] && [ -w /dev/tty ]; then
    # Piped (curl | bash): stdin is the script, so ask on the terminal.
    printf '%s [%s]: ' "$1" "$2" >/dev/tty
    read -r answer </dev/tty || true
  fi
  printf '%s' "${answer:-$2}"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "--version needs a tag (latest, beta or a version such as 0.1.0)"
      VERSION="$2"
      shift 2
      ;;
    -h | --help)
      printf 'Usage: %s [--version <tag>]\n' "$0"
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
done
case "$VERSION" in
  '' | *[!A-Za-z0-9._-]*) die "Version must be a tag such as latest, beta or 0.1.0" ;;
esac

[ "$(id -u)" -eq 0 ] || die "Run this as root on the Proxmox host."
command -v pveversion >/dev/null 2>&1 || die "This does not look like a Proxmox VE host (pveversion not found)."
for tool in pct pveam pvesm pvesh; do
  command -v "$tool" >/dev/null 2>&1 || die "Required Proxmox tool not found: ${tool}"
done

DEFAULT_CTID="$(pvesh get /cluster/nextid 2>/dev/null || true)"
[ -n "$DEFAULT_CTID" ] || DEFAULT_CTID="200"
CTID="${CTID:-$(ask "Container ID" "$DEFAULT_CTID")}"
STORAGE="${STORAGE:-$(ask "Storage for the container disk" "local-lvm")}"
TEMPLATE_STORAGE="${TEMPLATE_STORAGE:-$(ask "Storage holding templates" "local")}"
BRIDGE="${BRIDGE:-$(ask "Network bridge" "vmbr0")}"

case "$CTID" in
  '' | *[!0-9]*) die "Container ID must be a number" ;;
esac
[ "$CTID" -ge 100 ] || die "Container ID must be 100 or higher"

if pct status "$CTID" >/dev/null 2>&1 || [ -e "/etc/pve/lxc/${CTID}.conf" ] || [ -e "/etc/pve/qemu-server/${CTID}.conf" ]; then
  die "ID ${CTID} is already used by a container or VM. Nothing was changed; pick another ID."
fi
STORAGES="$(pvesm status 2>/dev/null | awk 'NR>1 {print $1}' || true)"
grep -qx "$STORAGE" <<<"$STORAGES" || die "Storage '${STORAGE}' was not found (see: pvesm status)."
grep -qx "$TEMPLATE_STORAGE" <<<"$STORAGES" || die "Template storage '${TEMPLATE_STORAGE}' was not found (see: pvesm status)."
ip link show "$BRIDGE" >/dev/null 2>&1 || die "Network bridge '${BRIDGE}' was not found."

printf 'Looking for the Debian 12 template...\n'
TEMPLATE="$(pveam list "$TEMPLATE_STORAGE" 2>/dev/null | awk '{print $1}' | sed 's#.*/##' | grep '^debian-12-standard' | sort -V | tail -n 1 || true)"
if [ -z "$TEMPLATE" ]; then
  pveam update >/dev/null
  TEMPLATE="$(pveam available --section system | awk '{print $2}' | grep '^debian-12-standard' | sort -V | tail -n 1 || true)"
  [ -n "$TEMPLATE" ] || die "No Debian 12 template is available from pveam."
  printf 'Downloading %s to %s...\n' "$TEMPLATE" "$TEMPLATE_STORAGE"
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE"
fi

TMP_DIR="$(mktemp -d)"
CREATED=0
on_exit() {
  local status=$?
  rm -rf "$TMP_DIR"
  if [ "$status" -ne 0 ] && [ "$CREATED" -eq 1 ]; then
    printf '\nSetup failed. Container %s was left in place so you can inspect it (pct enter %s).\n' "$CTID" "$CTID" >&2
    printf 'To remove it yourself: pct stop %s; pct destroy %s\n' "$CTID" "$CTID" >&2
  fi
}
trap on_exit EXIT

printf 'Creating container %s (unprivileged, nesting on)...\n' "$CTID"
pct create "$CTID" "${TEMPLATE_STORAGE}:vztmpl/${TEMPLATE}" \
  --hostname "$HOSTNAME_CT" \
  --unprivileged 1 \
  --features nesting=1,keyctl=1 \
  --cores 1 \
  --memory 1024 \
  --swap 512 \
  --rootfs "${STORAGE}:8" \
  --net0 "name=eth0,bridge=${BRIDGE},ip=dhcp" \
  --onboot 1
CREATED=1

pct start "$CTID"

printf 'Waiting for the container network'
i=0
until pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -lt 60 ] || die "The container has no network after 2 minutes (check the bridge and DHCP)."
  printf '.'
  sleep 2
done
printf '\n'

cat >"${TMP_DIR}/compose.yaml" <<'COMPOSE'
services:
  pco-playlist-sync:
    image: ghcr.io/${PPS_OWNER:-jmheist}/pco-playlist-sync:${PPS_VERSION:-latest}
    container_name: pco-playlist-sync
    ports:
      - "8888:8888"
    volumes:
      - ./data:/data
    environment:
      PUBLIC_URL: ${PUBLIC_URL:-}
      PUBLIC_HOSTNAME: ${PUBLIC_HOSTNAME:-}
      TLS_MODE: ${TLS_MODE:-off}
      TRUST_PROXY: ${TRUST_PROXY:-}
      LOG_LEVEL: ${LOG_LEVEL:-info}
      REPORTING: ${REPORTING:-}
    restart: unless-stopped
    stop_grace_period: 2m
COMPOSE
printf 'PPS_VERSION=%s\nPPS_OWNER=%s\n' "$VERSION" "$OWNER" >"${TMP_DIR}/env"

cat >"${TMP_DIR}/setup.sh" <<'SETUP'
#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian %s stable\n' \
  "$(dpkg --print-architecture)" "$VERSION_CODENAME" >/etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-compose-plugin
systemctl enable --now docker
mkdir -p /opt/pco-playlist-sync/data
mv /root/pps-compose.yaml /opt/pco-playlist-sync/compose.yaml
mv /root/pps-env /opt/pco-playlist-sync/.env
# The app runs as uid 1000 inside its container.
chown 1000:1000 /opt/pco-playlist-sync/data
cd /opt/pco-playlist-sync
if ! docker compose pull; then
  printf '\nCould not download the app image (version %s).\n' "$(sed -n 's/^PPS_VERSION=//p' .env)" >&2
  printf 'If there is no stable release yet, run the installer again with --version beta.\n' >&2
  exit 1
fi
docker compose up -d
SETUP

pct push "$CTID" "${TMP_DIR}/compose.yaml" /root/pps-compose.yaml
pct push "$CTID" "${TMP_DIR}/env" /root/pps-env
pct push "$CTID" "${TMP_DIR}/setup.sh" /root/pps-setup.sh
printf 'Installing Docker and starting the app (this takes a few minutes)...\n'
pct exec "$CTID" -- bash /root/pps-setup.sh
pct exec "$CTID" -- rm -f /root/pps-setup.sh

IP=""
i=0
while [ -z "$IP" ] && [ "$i" -lt 30 ]; do
  IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}' || true)"
  [ -n "$IP" ] || sleep 2
  i=$((i + 1))
done
[ -n "$IP" ] || IP="<container-ip>"

printf 'Waiting for the app'
i=0
HEALTHY=0
while [ "$i" -lt 60 ]; do
  if pct exec "$CTID" -- curl -fsS --max-time 2 http://127.0.0.1:8888/api/health >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  i=$((i + 1))
  printf '.'
  sleep 2
done
printf '\n'
if [ "$HEALTHY" -ne 1 ]; then
  printf 'WARNING: the app did not answer on port 8888 within 2 minutes. Container %s was left running.\n' "$CTID" >&2
  printf 'Inspect: pct exec %s -- bash -c "cd /opt/pco-playlist-sync && docker compose ps && docker compose logs --tail 50"\n' "$CTID" >&2
  exit 1
fi

cat <<INFO

PCO Playlist Sync is running in container ${CTID}.
Open: http://${IP}:8888

Note: Spotify only accepts http://127.0.0.1 redirects, or https with a real host name. See the Proxmox install
guide for the paste-back sign-in and for HTTPS options.

Upgrade:   pct exec ${CTID} -- bash -c 'cd /opt/pco-playlist-sync && docker compose pull && docker compose up -d'
Roll back: edit /opt/pco-playlist-sync/.env in the container (pct enter ${CTID}), set PPS_VERSION to the previous
           tag, then: cd /opt/pco-playlist-sync && docker compose up -d
INFO
