#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/local-build.sh"
case "${1:-}" in
    -h|--help) local_help; exit 0 ;;
    sale|recovery|withdrawals|members|rewards) mode=$1; shift ;;
    *) local_help >&2; exit 2 ;;
esac
if (( $# > 1 )); then local_help >&2; exit 2; fi
unset CIVIC_REWARDS
case "$mode" in
    sale) exec bash "$here/sale/play.sh" "$@" ;;
    recovery) exec bash "$here/recovery/practice.sh" "$@" ;;
    withdrawals) exec bash "$here/withdrawal/practice.sh" "$@" ;;
    members|rewards)
        prepare_session "$mode" "$@"
        if [[ $mode == rewards ]]; then export CIVIC_REWARDS=1; fi
        exec bash examples/play-local.sh "$manifest"
        ;;
esac
