#!/usr/bin/env bash
# Usage: beta-version.sh <run_number>
# Prints the beta version for this dev build: the latest stable release with its patch number bumped, plus
# -beta.<run_number> (v0.1.0 -> 0.1.1-beta.7). With no stable release yet, uses package.json's version.
# Run from the repository root (needs tags and package.json).
set -euo pipefail

[ "$#" -eq 1 ] || {
  printf 'Usage: %s <run_number>\n' "$0" >&2
  exit 2
}
run="$1"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

tag="$("${here}/latest-release.sh")"
if [ -n "$tag" ]; then
  ver="${tag#v}"
  IFS=. read -r major minor patch <<<"$ver"
  base="${major}.${minor}.$((patch + 1))"
else
  base="$(node -p "require('./package.json').version")"
fi
printf '%s-beta.%s\n' "$base" "$run"
