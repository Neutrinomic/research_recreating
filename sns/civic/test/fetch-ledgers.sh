#!/usr/bin/env bash
# DFINITY release-2026-12-11_03-25-base. Pins in ledgers.mjs come from
# the published canisters/SHA256SUMS at this exact revision.
set -euo pipefail
cd "$(dirname "$0")"
base=https://download.dfinity.systems/ic/9d7a33f0c51d4e5a6d2cc6832e20944fd85abc24/canisters
mkdir -p ../target/ledgers
pins=$(node --input-type=module -e '
  import {images} from "./ledgers.mjs";
  for (const [file, hash] of Object.entries(images)) console.log(hash, file);
')
cd ../target/ledgers
tmp=$(mktemp -d .fetch.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
while read -r hash file; do
  if [[ ! -f $file ]] || ! printf '%s  %s\n' "$hash" "$file" | sha256sum --check --status; then
    curl -fsSL --retry 3 "$base/$file" --output "$tmp/$file"
    printf '%s  %s\n' "$hash" "$tmp/$file" | sha256sum --check --status
    mv -- "$tmp/$file" "$file"
  fi
  printf '%s  %s\n' "$hash" "$file" | sha256sum --check
done <<< "$pins"
