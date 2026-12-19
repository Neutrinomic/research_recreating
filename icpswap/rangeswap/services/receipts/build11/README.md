# Candidate 11 official ledger and archive tests

All runs used local PocketIC, the cached March and February DFINITY releases and existing Node modules. The pool in each run was freshly installed. No external deployment or live ledger calls took place.

## Which results apply

| Pool | Suite | Result and RSX receipt |
|---|---|---|
| Plain candidate 11 | Current official scenario | [Stopped at fixture-only setup](fresh-official.json) |
| Plain candidate 11 | Current archived receipt scenario | [Stopped at fixture-only setup](fresh-receipts.json) |
| Fixture-enabled build | Current official scenario | [Passed](seeded-official.json) |
| Fixture-enabled build | Current archived receipt scenario | [Passed](seeded-receipts.json) |
| Plain candidate 11 | [Empty pool activation and official tokens](activated-official.mjs) | [Passed](activated-official.json) |
| Plain candidate 11 | [Empty pool activation and certified recovery](activated-receipts.mjs) | [Passed](activated-receipts.json) |

The two current scenarios both reach the same [setup call](../../../test/official/scenario.mjs#L101). It uses `configure`, an API excluded from the plain build. The initial failures establish that the current suites cannot exercise the plain image without adapting their setup. They did not reach a swap or a recovery. The unchanged certified scenario runs from an identical copy in [current](current/services/receipts/scenario.mjs) to contain its built-in checkpoint path. The local `test` and `peers` links there resolve to the original imports. The [seeded official run](seeded-official.log) and [seeded recovery run](seeded-receipts.log) are separate evidence on the `local-fixtures` image under `target/plan11-integrated/build`.

The activated scenarios explicitly require the plain candidate 11 Wasm and the absence of `configure`. They authorize a simulated registry principal, reject a foreign activation and invoke `activate_pool` with that principal. They assert zero default ledger vault balances and zero pool inventory. Alice transfers 2,999 atoms to a separate maker's staging subaccount. The maker sweeps 2,996 after fees and mints a one-sided position from tick −60 to 0 with liquidity 1,000,215. The independent March balance of 2,996 belongs to the maker's wallet throughout. It never funds the March vault.

The [official log](activated-official.log) covers ICRC-1 staging, ICRC-2 approval and pull, stale and revoked allowance checks, a custom withdrawal, a 4,000-atom partial swap spending 3,015, a 2,992-atom output and a 983-atom refund. A later interrupted withdrawal keeps 198 reserved despite an earlier payment to the same destination. The February output is block 3 because setup now includes staged funding for the maker. The first February checkpoint is therefore at 3 and only one approval is needed before the recovery test.

The [recovery log](activated-receipts.log) covers a real ledger commit at block 5 followed by a simulated 65-second time advance during archive creation. The client verified the saved checkpoint, certificate and links through the archive. The test also checked the February archive module hash and transfer fields separately, rejected a different owner and a wrong block, and exercised 22 controls. After a simulated disconnect the owner recovered 100 atoms exactly once. A replay changed neither balances nor the block count. The other withdrawal stayed reserved. The archive test invokes the complete activated official suite again, so their assertions overlap.

The [first development run](trial1-official.json) supplied an invalid per-token minimum for minting. Its [saved source](trial1-source.mjs) is retained because the original path was then corrected. The passing variant supplies the liquidity minimum accepted by the mint API and independently checks the resulting two-limb position. No application source was changed.

## Verify the bindings

Run from the RangeSwap application directory. The [read-only checker](verify.mjs) independently computes each scenario and report digest, compares the recorded manifest and installed Wasm with local artifacts, and checks expected features, output, checkpoints and input digests. It keeps both the failed and successful results. The [binding record](bindings.json) includes the receipt and scenario digests separately as well as the ledger pins and module hashes. The [pre-run list](pre.sha256) and [post-run check](verified-in-place.log) cover the inputs shared with the existing suites. The [nine value tests](value-tests.log) also passed.

```sh
d=services/receipts/build11
sha256sum --check "$d/pre.sha256"
node "$d/verify.mjs" | cmp - "$d/bindings.json"
```

To repeat the two adapted tests with the cached dependencies, set `POCKET_IC_BIN` to the verified local binary, use the same local dynamic library configuration and choose new output paths.

```sh
set -eu
d=services/receipts/build11
out="$(mktemp -d "$d/recheck-XXXXXX")"
export TMPDIR="$PWD/$out"
for name in activated-official activated-receipts; do
  cdk-rsx test --artifact target/candidate11/rangeswap.manifest.json \
    --scenario "$d/$name.mjs" --output "$out/$name.json"
done
```

These tests use one local subnet, a simulated registry identity and the pool's public activation path. They do not establish deployment through the real registry, mainnet delegation, operator custody, archive retention, throughput, or eventual success of every uncertain transfer. The binding record is an integrity check of local evidence. It does not authenticate the test host or provide a third-party attestation.
