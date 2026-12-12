#!/usr/bin/env bash
# Upgrade and one-version rollback test.
# Usage: upgrade-test.sh <old-tag> <new-image>
#   <old-tag>    a tag of ghcr.io/${PPS_OWNER:-jmheist}/pco-playlist-sync (e.g. 0.9.0), or a full image reference
#   <new-image>  a full image reference (e.g. pps:test or ghcr.io/owner/pco-playlist-sync:1.0.0-beta.1)
# Starts <old-tag> on an empty temp volume, creates the owner, an invite and a settings change, swaps to
# <new-image>, checks sign-in/settings/audit, makes another change, swaps back to <old-tag> and checks again.
# Exits non-zero on any failure. Containers and the temp volume are removed on exit.
set -euo pipefail

[ "$#" -eq 2 ] || {
  printf 'Usage: %s <old-tag> <new-image>\n' "$0" >&2
  exit 2
}

OLD_ARG="$1"
NEW_IMAGE="$2"
REPO="ghcr.io/${PPS_OWNER:-jmheist}/pco-playlist-sync"
case "$OLD_ARG" in
  */* | *:*) OLD_IMAGE="$OLD_ARG" ;;
  *) OLD_IMAGE="${REPO}:${OLD_ARG}" ;;
esac

NAME="pps-upgrade-test-$$"
EMAIL="owner@example.test"
PASSWORD="correct-horse-battery-staple"
WORK="$(mktemp -d)"
DATA="${WORK}/data"
JAR="${WORK}/cookies.txt"
PORT=""
BASE=""
mkdir -p "$DATA"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  docker logs --tail 40 "$NAME" >&2 2>&1 || true
  exit 1
}

step() { printf '\n== %s\n' "$*"; }

start_image() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  # Run as the invoking user so the bind-mounted temp dir is writable on Linux and macOS alike.
  docker run -d --name "$NAME" --user "$(id -u):$(id -g)" \
    -v "${DATA}:/data" -p 127.0.0.1::8888 "$1" >/dev/null || fail "could not start $1"
  PORT="$(docker port "$NAME" 8888/tcp | head -n 1 | sed 's/.*://')"
  [ -n "$PORT" ] || fail "could not find the mapped port for $1"
  BASE="http://127.0.0.1:${PORT}"
  local i=0
  while [ "$i" -lt 60 ]; do
    if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != "true" ]; then
      fail "$1 exited during startup"
    fi
    if curl -fsS --max-time 2 "${BASE}/api/health" >/dev/null 2>&1; then
      printf 'healthy: %s on %s\n' "$1" "$BASE"
      return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  fail "$1 did not become healthy within 60s"
}

# json_call <method> <path> [body] -> prints the response body; fails on HTTP errors. Uses the cookie jar.
json_call() {
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -fsS --max-time 15 -X "$method" -H 'Content-Type: application/json' \
      -b "$JAR" -c "$JAR" --data "$body" "${BASE}${path}"
  else
    curl -fsS --max-time 15 -X "$method" -b "$JAR" -c "$JAR" "${BASE}${path}"
  fi
}

login() {
  rm -f "$JAR"
  json_call POST /api/auth/login "{\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\"}" >/dev/null \
    || fail "owner login failed"
}

expect_setting() {
  local out
  out="$(json_call GET /api/settings)" || fail "could not read settings"
  case "$out" in
    *"\"syncIntervalMinutes\":$1,"* | *"\"syncIntervalMinutes\":$1}"*) printf 'ok: syncIntervalMinutes is %s\n' "$1" ;;
    *) fail "syncIntervalMinutes is not $1 (got: $out)" ;;
  esac
}

AUDIT=""
expect_audit_action() {
  case "$AUDIT" in
    *"\"action\":\"$1\""*) printf 'ok: audit has %s\n' "$1" ;;
    *) fail "audit log is missing $1" ;;
  esac
}

count_action() {
  printf '%s' "$AUDIT" | grep -o "\"action\":\"$1\"" | wc -l | tr -d ' '
}

load_audit() {
  AUDIT="$(json_call GET '/api/logs/audit?limit=500')" || fail "could not read the audit log"
}

verify_state() { # verify_state <expected syncIntervalMinutes> <min settings.changed count>
  login
  printf 'ok: owner login\n'
  expect_setting "$1"
  load_audit
  expect_audit_action user.owner_created
  expect_audit_action user.invite_created
  expect_audit_action settings.changed
  expect_audit_action auth.login
  local n
  n="$(count_action settings.changed)"
  [ "$n" -ge "$2" ] || fail "expected at least $2 settings.changed entries, found $n"
}

step "1. Old version ($OLD_IMAGE) on an empty volume"
docker image inspect "$OLD_IMAGE" >/dev/null 2>&1 || docker pull "$OLD_IMAGE" >/dev/null || fail "cannot pull $OLD_IMAGE"
docker image inspect "$NEW_IMAGE" >/dev/null 2>&1 || docker pull "$NEW_IMAGE" >/dev/null || fail "cannot pull $NEW_IMAGE"
start_image "$OLD_IMAGE"
json_call POST /api/setup/owner "{\"email\":\"${EMAIL}\",\"password\":\"${PASSWORD}\"}" >/dev/null || fail "owner setup failed"
json_call POST /api/users/invites '{}' >/dev/null || fail "creating an invite failed"
json_call PATCH /api/settings '{"syncIntervalMinutes":30}' >/dev/null || fail "settings change failed"
verify_state 30 1

step "2. Upgrade to $NEW_IMAGE"
start_image "$NEW_IMAGE"
verify_state 30 1
json_call PATCH /api/settings '{"syncIntervalMinutes":45}' >/dev/null || fail "settings change on the new version failed"
verify_state 45 2

step "3. Roll back to $OLD_IMAGE"
start_image "$OLD_IMAGE"
verify_state 45 2

printf '\nPASS: owner login, settings and audit entries survived upgrade and rollback.\n'
