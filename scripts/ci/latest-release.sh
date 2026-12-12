#!/usr/bin/env bash
# Prints the newest stable release tag (vX.Y.Z, no prerelease suffix) of the current git checkout, or nothing when
# no release exists yet. Optional argument: a tag to ignore (e.g. the release being cut right now).
# Needs tags in the checkout (actions/checkout with fetch-depth: 0). A failing `git tag` fails the script;
# only "no matching tags" yields empty output.
set -euo pipefail

exclude="${1:-}"
tags="$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname)"
printf '%s\n' "$tags" | awk -v ex="$exclude" '/-/ { next } $0 == "" { next } $0 == ex { next } { print; exit }'
