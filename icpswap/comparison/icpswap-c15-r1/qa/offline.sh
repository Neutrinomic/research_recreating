#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."
out="$PWD/qa"
file="$(realpath -e "${1:-publish/index.html}")"
/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap \
 --unshare-net --die-with-parent --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp \
 --bind "$out" "$out" --chdir "$PWD" -- env -i HOME=/tmp LANG=C.UTF-8 PATH=/run/current-system/sw/bin \
 node qa/offline.mjs "$file"
