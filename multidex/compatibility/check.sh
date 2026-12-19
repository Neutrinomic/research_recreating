#!/usr/bin/env bash
# The reference is always extracted by commit, never built in the user's checkout.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=${1:-/tmp/public-multidex}
commit=087d668bfece20ccdc0646e284c55848b8d407ec
scratch=$(mktemp -d "${TMPDIR:-/tmp}/multidex-compat.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/ref"
git -C "$repo" archive "$commit" | tar -xf - -C "$scratch/ref"
cd "$scratch/ref"
mops install --lock check >&2
moc=${MOC:-"${XDG_CACHE_HOME:-$HOME/.cache}/mops/moc/1.9.0/moc"}
if [[ ! -x "$moc" ]]; then moc=$(command -v moc); fi
"$moc" --version | grep -E '^Motoko compiler 1\.9\.0 ' >&2
didc --version >&2
pic=${POCKET_IC_BIN:-$(command -v pocket-ic)}
"$pic" --version | grep -E '^pocket-ic-server 16\.1\.0$' >&2
# Read mops package names and paths as arguments, never as shell commands.
mops sources --no-install > "$scratch/packages"
args=(--default-persistent-actors --implicit-package=core)
while read -r flag package path; do
  [[ "$flag" == --package && -d "$path" ]]
  args+=(--package "$package" "$path")
done < "$scratch/packages"
for canister in backend bridge archive; do
  didc bind --target js "candid/$canister.did" > "$scratch/$canister.mjs"
done
cp "$here"/../multidex/test/package{,-lock}.json "$here"/journeys.mjs "$scratch/"
npm ci --prefix "$scratch" --ignore-scripts --no-audit --no-fund >&2
# The test library chmods its local binary. Copy to avoid changing the installed file.
cp "$pic" "$scratch/node_modules/@dfinity/pic/pocket-ic"
for mode in play dev; do
  for canister in backend bridge; do
    source=src/$canister/main.mo
    if [[ "$mode" == dev ]]; then
      # In the disposable tree only, select the official development fixtures.
      literal='  transient let DEPLOY_MODE : DeployMode = #play;'
      [[ $(grep -Fxc "$literal" "$source") == 1 ]]
      sed -i 's/^  transient let DEPLOY_MODE : DeployMode = #play;$/  transient let DEPLOY_MODE : DeployMode = #dev;/' "$source"
    fi
    flags=()
    if [[ "$canister" == backend ]]; then
      flags+=(--public-metadata candid:service --max-stable-pages 131072)
    fi
    echo "Compiling upstream $mode $canister" >&2
    if ! "$moc" "${args[@]}" "${flags[@]}" -c "$source" -o "$scratch/$mode-$canister.wasm" > "$scratch/log" 2>&1; then
      cat "$scratch/log" >&2
      exit 1
    fi
  done
done
cd "$scratch"
node journeys.mjs "$commit"
