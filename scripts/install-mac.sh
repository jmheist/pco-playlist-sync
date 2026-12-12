#!/usr/bin/env bash
# Installs PCO Playlist Sync with Docker Desktop or OrbStack on a Mac. Never uses sudo.
# Usage: install-mac.sh [--dir <folder>] [--port <port>]
set -euo pipefail

DIR="${HOME}/pco-playlist-sync"
PORT="8888"
OWNER="${PPS_OWNER:-jmheist}"

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dir)
      [ "$#" -ge 2 ] || die "--dir needs a folder"
      DIR="$2"
      shift 2
      ;;
    --port)
      [ "$#" -ge 2 ] || die "--port needs a number"
      PORT="$2"
      shift 2
      ;;
    -h | --help)
      printf 'Usage: %s [--dir <folder>] [--port <port>]\n' "$0"
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
done

case "$PORT" in
  '' | *[!0-9]*) die "Port must be a number" ;;
esac
{ [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ]; } || die "Port must be between 1 and 65535"

command -v docker >/dev/null 2>&1 || die "Docker was not found. Install OrbStack (https://orbstack.dev) or Docker Desktop, start it, then run this again."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start OrbStack or Docker Desktop and run this again."
docker compose version >/dev/null 2>&1 || die "The 'docker compose' plugin was not found. Update OrbStack or Docker Desktop."

port_busy() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  elif command -v nc >/dev/null 2>&1; then
    nc -z 127.0.0.1 "$1" >/dev/null 2>&1
  else
    return 1
  fi
}

ALREADY=0
if [ -f "${DIR}/compose.yaml" ]; then
  ALREADY=1
  printf 'Found an existing install in %s; keeping its compose.yaml and .env.\n' "$DIR"
fi

if [ "$ALREADY" -eq 0 ]; then
  if port_busy "$PORT"; then
    die "Port ${PORT} is already in use. Stop whatever uses it, or run again with --port <another port>."
  fi
  mkdir -p "${DIR}/data"
  # Keep in sync with compose.yaml in the repository.
  cat >"${DIR}/compose.yaml" <<'COMPOSE'
services:
  pco-playlist-sync:
    image: ghcr.io/${PPS_OWNER:-jmheist}/pco-playlist-sync:${PPS_VERSION:-latest}
    container_name: pco-playlist-sync
    ports:
      - "${PPS_PORT:-8888}:8888"
    volumes:
      - ./data:/data
    environment:
      PUBLIC_URL: ${PUBLIC_URL:-}
      PUBLIC_HOSTNAME: ${PUBLIC_HOSTNAME:-}
      TLS_MODE: ${TLS_MODE:-off}
      TRUST_PROXY: ${TRUST_PROXY:-}
      LOG_LEVEL: ${LOG_LEVEL:-info}
    restart: unless-stopped
    stop_grace_period: 2m
COMPOSE
  {
    printf 'PPS_VERSION=latest\n'
    printf 'PPS_OWNER=%s\n' "$OWNER"
    printf 'PPS_PORT=%s\n' "$PORT"
    # The Spotify redirect URI and invite links must match the address you open.
    if [ "$PORT" != "8888" ]; then
      printf 'PUBLIC_URL=http://127.0.0.1:%s\n' "$PORT"
    fi
  } >"${DIR}/.env"
fi

if [ "$ALREADY" -eq 1 ] && [ -f "${DIR}/.env" ]; then
  EXISTING_PORT="$(sed -n 's/^PPS_PORT=//p' "${DIR}/.env" | tail -n 1)"
  if [ -n "$EXISTING_PORT" ] && [ "$EXISTING_PORT" != "$PORT" ]; then
    printf 'Note: this install already uses port %s, so --port %s was ignored.\n' "$EXISTING_PORT" "$PORT"
    printf 'To change the port, edit PPS_PORT (and PUBLIC_URL, if set) in %s/.env and run: docker compose up -d\n' "$DIR"
  fi
  [ -z "$EXISTING_PORT" ] || PORT="$EXISTING_PORT"
fi

cd "$DIR"
docker compose up -d

URL="http://127.0.0.1:${PORT}"
printf 'Waiting for the app to start'
i=0
while [ "$i" -lt 60 ]; do
  if curl -fsS --max-time 2 "${URL}/api/health" >/dev/null 2>&1; then
    printf '\nReady.\n'
    break
  fi
  printf '.'
  sleep 2
  i=$((i + 1))
done
if [ "$i" -ge 60 ]; then
  printf '\nThe app did not answer yet. Check: cd %s && docker compose logs\n' "$DIR"
fi

cat <<INFO

PCO Playlist Sync is at ${URL}
Files and data: ${DIR}

Upgrade:   cd ${DIR} && docker compose pull && docker compose up -d
Roll back: edit ${DIR}/.env, set PPS_VERSION to the previous version tag (for example 1.2.2), then
           cd ${DIR} && docker compose up -d
Logs:      cd ${DIR} && docker compose logs -f
INFO

if command -v open >/dev/null 2>&1; then
  open "$URL" || true
fi
