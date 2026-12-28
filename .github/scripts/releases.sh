#!/usr/bin/env bash
#
# The two questions every release workflow asks. Keep the answers here.
#
#   releases.sh newest-stable        -> the highest x.y.z stable release
#   releases.sh lacking "<a,b,...>"  -> required files that list does not have
#   releases.sh missing-assets <tag> -> required files that release does not have
#
# env for newest-stable and missing-assets: GH_TOKEN, GH_REPO
set -euo pipefail

# Obsidian installs a plugin from exactly these.
REQUIRED_ASSETS=(main.js manifest.json styles.css)

lacking() {
	local have=",$1," f out=()
	for f in "${REQUIRED_ASSETS[@]}"; do
		[[ "$have" == *",$f,"* ]] || out+=("$f")
	done
	echo "${out[*]-}"
}

case "${1:-}" in
	newest-stable)
		# By numeric version, not publish order or lexical order.
		gh release list --exclude-drafts --exclude-pre-releases --limit 100 --json tagName \
			--jq '[.[].tagName | select(test("^[0-9]+\\.[0-9]+\\.[0-9]+$"))]
			      | sort_by(split(".") | map(tonumber)) | last // empty'
		;;
	lacking) lacking "${2-}" ;;
	missing-assets)
		# Assigned first, so a failed lookup exits instead of reading as "no files".
		names=$(gh release view "${2:?tag required}" --json assets --jq '[.assets[].name] | join(",")')
		lacking "$names"
		;;
	*)
		echo "usage: $0 {newest-stable|lacking <names>|missing-assets <tag>}" >&2
		exit 2
		;;
esac
