#!/usr/bin/env bash
# Fails when a core vendored from engram-app/Engram differs from its canonical
# copy on Engram main, so a server-side change is not left in one client only.
# Shared by every vendored core's nightly drift check (i18n, direct-transfer).
#
#   scripts/check-vendored-core.sh <upstream dir> <local dir> <make target> <file>...
#
# <upstream dir> is the path inside engram-app/Engram, <local dir> the plugin's
# copy, <make target> the workspace target that re-vendors it. A file not on
# Engram main yet only warns.
set -euo pipefail

upstream=$1 local=$2 target=$3
shift 3
tmp=${RUNNER_TEMP:-$(mktemp -d)}

for f in "$@"; do
	out="$tmp/vendored-core-$f"
	code=$(curl -sS --max-time 20 -o "$out" -w '%{http_code}' \
		"https://raw.githubusercontent.com/engram-app/Engram/main/$upstream/$f")
	if [ "$code" = "404" ]; then
		echo "::warning::$f is not on engram-app/Engram main yet; skipping the drift check."
		continue
	fi
	[ "$code" = "200" ] || { echo "::error::fetching upstream $f returned HTTP $code"; exit 1; }
	if ! cmp -s "$out" "$local/$f"; then
		echo "::error::$local/$f differs from engram-app/Engram main. Run 'make $target' from the workspace and commit."
		exit 1
	fi
done
