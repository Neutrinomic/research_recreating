#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/../local-build.sh"
unset CIVIC_EXIT_PRACTICE
prepare_practice withdrawals "$here" "$@"
if (( $# < 2 )); then
    out=$(mktemp -d "$PWD/target/practice.XXXXXXXX")
    CIVIC_EXIT_PRACTICE=1 cdk-rsx test --artifact "$manifest" --scenario "$work/practice.mjs" --output "$out/session.json"
    exit
fi
set -- "$1" "$(realpath -m "$2")"
(cd "$work"; sha256sum practice.mjs continue.mjs) > "$2.sha256"
cdk-rsx test --artifact "$manifest" --scenario "$work/practice.mjs" --output "$2.json" >"$2.log" 2>&1 || { tail -18 "$2.log"|cut -c1-195;exit 1; }
(cd "$here"; sha256sum -c --quiet "$2.sha256")
tail -2 "$2.log"|cut -c1-172
