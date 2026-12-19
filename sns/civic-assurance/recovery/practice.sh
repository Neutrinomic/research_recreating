#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/../local-build.sh"
unset CIVIC_PRACTICE
prepare_practice recovery "$here" "$@"
if (( $# < 2 )); then
    out=$(mktemp -d "$PWD/target/practice.XXXXXXXX")
    CIVIC_PRACTICE=1 cdk-rsx test --artifact "$manifest" --scenario "$work/practice.mjs" --output "$out/session.json"
    exit
fi
cdk-rsx test --artifact "$manifest" --scenario "$work/practice.mjs" --output "$2.json" >"$2.log" 2>&1 || { tail -18 "$2.log"|cut -c1-195;exit 1; }
tail -2 "$2.log"|cut -c1-172
