# Registry V7 for pool build 15

This directory contains a five-file overlay on the sealed V6 registry. The staging
tool reads every registry input from the V6 manifest and its reviewed source
snapshot. It adds these replacements, the rotation proof inputs, and a copy of
the V7 staging tool. It checks V6 and the pool receipts before and after the
build. Existing compiler labels refer to private copies inside a network-isolated
namespace.

The registry can observe the exact C15 image whose fresh and C14 KEEP builds
both have SHA-256 `6d3620112ed531fc989da15485dfb9a84f9c99f88033e274dd0659f5c011e069`.
The only new live rotation is C14 → C15. If enrollment happened on C13,
the linked deployment history must include an authenticated C14 upgrade.
Other C14 variants have different digests and lack matching C15 KEEP receipts.
Existing approvals still require governance checks. Earlier direct-only journal
entries on this image retain a zero history cursor on replay.

## Local verification

From this directory with the project's pinned CLI and TLC jar available,
use a fresh output directory for each model check. A first build needs an
unused `target/exact`. For an existing build run only the verification step.

```sh
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline
python3 -IB stage.py
python3 -IB stage.py --verify-only
```

Run the native tests on the verified staged source at its original compiler
path. The copied V6 project imports a ledger file from the shared pool tree.

```sh
set -eu
bubblewrap=/nix/store/1hdv13fdl67zzkjaydylpmnlxvfmcgf2-bubblewrap-0.12.0/bin/bwrap
label=$(realpath ../../registry)
registry=$(realpath ../../../target/registry)
mkdir -p target/native
env -i PATH="$PATH" HOME="$HOME" CARGO_NET_OFFLINE=true CARGO_TARGET_DIR="$registry" \
    RUST_MIN_STACK=16777216 LANG=C.UTF-8 "$bubblewrap" --unshare-net --die-with-parent \
    --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp \
    --ro-bind "$PWD/target/exact/service" "$label" --bind "$PWD/target/native" "$registry" \
    --chdir "$label" cargo test --offline --locked --lib
```

`target/design/report.json` records 2,308 distinct states and thirteen deliberate
faults detected. The bounded model assumes truthful IC evidence and a single
active creation. `target/native.log` records 59 passing Rust tests including
all 17 deployment suffixes and the complete C13 → C14 → C15 transition.
The checks address this approval change only. Full implementation correspondence
and deployed governance behavior remain separate verification tasks.
