#!/usr/bin/env bash
# With the installed app open, the installer stops before it fetches anything, says how to quit, and leaves the app open.
#   bash scripts/check-installer.sh [the installer]
set -euo pipefail
began=$SECONDS
if told=$(bash <"${1:-install.sh}" 2>&1); then echo "It went on: $told"; exit 1; fi
printf '%s\n' "$told"
case "$told" in *Fetching*) echo "It fetched something first."; exit 1 ;; esac
case "$told" in *"SkyPlanDL is open"*"+Q"*) ;; *) echo "It did not say that the app is open."; exit 1 ;; esac
[ $((SECONDS - began)) -lt 10 ] || { echo "It took $((SECONDS - began)) s to say so."; exit 1; }
