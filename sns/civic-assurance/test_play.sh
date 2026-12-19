#!/usr/bin/env bash
# Test selection and early exits without starting PocketIC or touching real builds.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
repo="$tmp/fresh checkout"
mkdir -p "$repo/civic-assurance"/{sale,recovery,withdrawal} "$repo/civic/target"
cp play.sh local-build.sh "$repo/civic-assurance/"
for script in sale/play.sh recovery/practice.sh withdrawal/practice.sh; do
    cp "$script" "$repo/civic-assurance/$script"
done
cd "$repo"
source civic-assurance/local-build.sh

expect_exit_2() {
    local expected=$1 status=0
    shift
    bash civic-assurance/play.sh "$@" </dev/null >"$tmp/output" 2>&1 || status=$?
    [[ $status == 2 ]] && grep -Fq "$expected" "$tmp/output" || {
        printf 'Unexpected launcher result for %s (exit %s)\n' "$*" "$status" >&2
        cat "$tmp/output" >&2
        exit 1
    }
}

# An older image must never become the default, even in a checkout with no other build.
old=civic/target/civic-v11-checks/build
mkdir -p "$old"
touch "$old/civic.manifest.json"
bash civic-assurance/play.sh --help >"$tmp/help"
grep -Fq 'scripts/prepare-local.sh' "$tmp/help"
expect_exit_2 'Choose sale' unknown
for mode in sale recovery withdrawals members rewards; do
    expect_exit_2 'scripts/prepare-local.sh' "$mode"
done

for build in verified12/release civic-v12-checks/build local/build; do
    mkdir -p "civic/target/$build"
    touch "civic/target/$build/civic.manifest.json"
    [[ $(local_manifest) == "$civic_dir/target/$build/civic.manifest.json" ]]
done
release=target/verified12/release/civic.manifest.json
[[ $(local_manifest "civic/$release") == "$civic_dir/$release" ]]
[[ $(local_manifest "$release") == "$civic_dir/$release" ]]
[[ $(local_manifest "$civic_dir/target/verified12/release") == "$civic_dir/$release" ]]
for mode in sale recovery withdrawals members rewards; do
    expect_exit_2 'manifest not found' "$mode" missing.json
    expect_exit_2 'interactive terminal' "$mode"
    expect_exit_2 'Choose sale' "$mode" "$release" unexpected
done
echo 'existing log' >civic/target/saved.log
for practice in recovery withdrawal; do
    status=0
    bash "civic-assurance/$practice/practice.sh" target/verified12/release target/saved \
        >"$tmp/output" 2>&1 || status=$?
    [[ $status == 2 && $(<civic/target/saved.log) == 'existing log' ]]
    grep -Fq 'unused output prefix' "$tmp/output"
done
echo 'Local manifest selection and launcher exit checks passed.'
