# Cost of extra checks during a local upgrade

We measured one registered C13 to C14 KEEP in each of four PocketIC
fixtures. Each run started with a 100-atom reserved withdrawal. The
[driver](maintenance.mjs) checked the original and restored business
state, custody, permissions and mode. Three fresh installations for
each fixture gave identical totals in this simulator.

| Pool workload | Baseline cycles | With additional checks | Increase |
| --- | ---: | ---: | ---: |
| Withdrawal-only, five admissions, one position | 22,378,496,620 | 22,528,878,226 with [six recovery records](../returns/README.md) | 150,381,606 (0.672%) |
| Trading, 20 admissions, three positions, nine fills | 22,378,553,713 | 22,479,697,935 with [Reactor and the catalog](../connected/README.md) | 101,144,222 (0.452%) |

The [results](evidence.json) separate review, admission and execution.
Execution includes stopping, taking the backup, installing, validating,
registering and reopening. The two members of each pair share a mode,
position count, admission count, number of fills and Rechain length.
Both receiver and catalog remained idle during measurement. We measured
the ordinary successful path with no injected registration failure.

We summed cycle balance decreases for the pool, registry, both pool
ledgers and the additional services used in each run. Setup, the
independent before-and-after reads, resolution of missing replies,
post-upgrade trade, exporter catch-up and owner withdrawals were
outside the measurement. The totals exclude host costs and services
outside this list. The local balances do not price mainnet work,
predict latency or establish capacity. In particular these figures
describe a single administrative operation.

## Reproduce with prepared local inputs

Review [the driver](maintenance.mjs) and [the offline verifier](verify.py)
first. From the parent directory, set the same local tools and environment
as the [upgrade checks](../README.md#recheck-locally). Run the retained
comparison with `python3 -IB measure/verify.py | cmp - measure/evidence.json`.

For new measurements use a fresh directory. The script below runs each
fixture in its own local instance and leaves the original files untouched.

```sh
set -euo pipefail
out=$(mktemp -d "$PWD/target/cost.XXXXXXXX")
manifest=$(realpath ../../target/reg14-strict/final/build/registry.manifest.json)
for i in 1 2 3
do
  mkdir "$out/$i"
  for name in plain returns trades connected
  do
    RANGESWAP_MEASURE="$name" cdk-rsx test --artifact "$manifest" \
      --scenario "$PWD/measure/maintenance.mjs" --pocket-ic "$POCKET_IC_BIN" \
      --output "$out/$i/$name.json" >"$out/$i/$name.log" 2>&1
  done
done
python3 -IB measure/verify.py "$out/1" "$out/2" "$out/3"
```
