#!/usr/bin/env bash
# Read-only browser and local files. The only output is a fresh folder.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
d=$(mktemp -d "$PWD/target/views-XXXXXXXX")
echo "$d"
/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap --unshare-net --die-with-parent --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --bind "$d" "$d" --chdir "$PWD" -- env -i HOME=/tmp LANG=C.UTF-8 PATH=/run/current-system/sw/bin REPLAY_OUT=$d node browser.mjs
