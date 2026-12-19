# Sourced by the local PocketIC launchers. Never search historical builds.
civic_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/../civic" && pwd)

local_help() {
    cat <<'HELP'
Run bash civic-assurance/play.sh MODE [MANIFEST] from the repository root.
Choose sale, recovery, withdrawals, members or rewards.
Use an interactive terminal. Each session starts a disposable PocketIC instance
with test assets. Type quit to finish.

Run bash scripts/prepare-local.sh from the repository root to prepare a checkout.
The default search under civic/target is local/build, civic-v12-checks/build,
then verified12/release. Pass a manifest file or its directory to override it.
Relative paths start in your current directory. Paths starting with target/
start in civic/ for compatibility with the original launchers.
HELP
}

local_setup_error() {
    printf '%s\n' "$1" 'Run bash scripts/prepare-local.sh from the repository root.' >&2
    return 2
}

local_manifest() {
    local path
    if (( $# )); then
        path=$1
        case "$path" in
            /*) ;;
            target/*) path="$civic_dir/$path" ;;
            *) path="$PWD/$path" ;;
        esac
        if [[ -d "$path" ]]; then path="$path/civic.manifest.json"; fi
        if [[ -z "$1" || ! -f "$path" ]]; then
            printf 'Civic manifest not found for "%s".\n' "$1" >&2
            return 2
        fi
        printf '%s\n' "$path"
        return
    fi
    for path in "$civic_dir"/target/{local/build,civic-v12-checks/build,verified12/release}/civic.manifest.json; do
        if [[ -f "$path" ]]; then
            printf '%s\n' "$path"
            return
        fi
    done
    local_setup_error 'No current local Civic build found. You can also pass a manifest path.'
}

enter_civic() {
    cd "$civic_dir"
    if [[ -f target/links-env.sh && -z "${POCKET_IC_BIN:-}" ]]; then
        source target/links-env.sh
    fi
}

# Resolve caller-relative paths before entering Civic for the SDK and its fixtures.
prepare_session() {
    local mode=$1 dep
    shift
    if [[ ${1:-} == -h || ${1:-} == --help ]]; then
        local_help
        if [[ $mode == sale ]]; then
            printf '\nRun bash %s [MANIFEST] to start just the sale.\n' "$0"
        fi
        if [[ $mode == recovery || $mode == withdrawals ]]; then
            printf '\nRun bash %s BUILD_DIR OUTPUT_PREFIX for a scripted rehearsal.\n' "$0"
            echo 'Relative output paths start in civic/. Choose an unused prefix.'
        fi
        exit 0
    fi
    if (( $# > 1 )); then local_help >&2; exit 2; fi
    manifest=$(local_manifest "$@")
    if [[ ! -t 0 || ! -t 1 ]]; then
        echo 'Open an interactive terminal with /dev/tty to practice locally.' >&2
        exit 2
    fi
    enter_civic
    command -v cdk-rsx >/dev/null || local_setup_error 'Install the matching cdk-rsx CLI.'
    command -v node >/dev/null || local_setup_error 'Install Node.js 24 or later.'
    [[ -x ${POCKET_IC_BIN:-} ]] || local_setup_error 'Set POCKET_IC_BIN to the PocketIC executable.'
    for dep in test/node_modules/@icp-sdk/core test/fixture/ic-icrc1-index-ng.wasm.gz \
               target/ledgers/{ledger-canister,ic-icrc1-ledger}.wasm.gz \
               target/fixture/{baseline,candidate}/fixture.wasm; do
        [[ -e "$dep" ]] || local_setup_error "Missing civic/$dep."
    done
    if [[ $mode == members || $mode == rewards || $mode == recovery ]]; then
        [[ -d examples/node_modules/@icp-sdk/core ]] || local_setup_error 'Missing Civic example dependencies.'
    fi
    printf 'Using local Civic manifest %s\n' "$manifest" >&2
    # The member launcher verifies the artifact itself before running its test.
    if [[ $mode != members && $mode != rewards ]]; then
        cdk-rsx verify "$manifest" >/dev/null
    fi
    node - "$manifest" <<'JS'
const manifest = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
if (manifest.package !== 'civic' || !Array.isArray(manifest.features) ||
    manifest.features.length || manifest.sourceUnchangedDuringBuild !== true) {
  console.error('Choose an ordinary Civic build with unchanged sources and no test features.');
  process.exit(2);
}
JS
}

# Both practice scripts also accept a build and output prefix for scripted runs.
prepare_practice() {
    local mode=$1 dir=$2 file
    shift 2
    if (( $# == 2 )); then
        manifest=$(local_manifest "$1")
        enter_civic
        for file in "$2".{json,log,sha256}; do
            if [[ -e "$file" || -L "$file" ]]; then
                printf 'Choose an unused output prefix. Found %s.\n' "$file" >&2
                exit 2
            fi
        done
        cdk-rsx verify "$manifest" >/dev/null
    else
        prepare_session "$mode" "$@"
    fi
    # The staged modules import ../../civic/test, so keep them beside the source directory.
    work=$(mktemp -d "$dir/../$mode-batch.XXXXXXXX")
    trap 'rm -f "$work/"{continue.mjs,practice.mjs,node_modules}; rmdir "$work"' EXIT
    ln -s "$PWD/test/node_modules" "$work/node_modules"
    cp "$dir/"{continue.mjs,practice.mjs} "$work/"
}
