# J19 local revenue settlement

[Checked evidence](evidence.json) covers the exact Build13 pool `b0138e92`, V4 registry `c4037ffa`, retained fees service `19b93cba`, catalog `ec2c1463` and two instances of the local ICRC fixture `cfbd117c`. The catalog participates in the market case. The isolated operator case installs only the receiver. The pool exposes registration and activation without a fixture initializer. All tests run on disposable PocketIC replicas.

## Additional boundary finding

The [separate registry pressure test](capacity.mjs) found that this retained receiver stopped importing a valid listing at 19 active pools on the local fixtures. It kept the last 18 routes. This is separate from the 11 receipts above. The [corrected sibling and populated KEEP test](../../fees-v3/README.md) restore 32 active routes and preserve the refusal of an extra route. The original Wasm and receipts remain unchanged.

## Where the money went

[Settlement](settlement.mjs) starts with two competing creators and an empty activated pool. A third creator reserves a refundable right. The LP supplies both assets through ICRC-2 and executes a trade of 2,000,000 input atoms. The receiver gets no mints. The full sequence passes twice on independent installations.

| Step | Observed atoms |
| --- | --- |
| Treasury | 3 earned, 2 ledger fee, 1 paid to receiver. A larger spend is rejected. |
| Protocol | 1,199 realized separately from LP earnings, 2 fee, 1,197 paid to receiver. |
| Conversion funding | 1,198 in wallet, 2 stage fee, 2 held in staging, 2 sweep fee, 1,192 deposited. |
| Protected conversion | 1,123 minimum, 1,183 output, 3 fee, 1,180 received. |
| Governance | 3 fee, 1,177 paid once. No supply reduction inferred. |
| Creator refund | 3 returned at the purchase price. All 21 available wallet atoms remain physically backed. |

The treasury and final governance transfer each commit while losing the reply. A wrong block cannot settle either. The correct ICRC-3 block settles exactly once. The receiver starts without a forced cycle, waits 1,801 simulated seconds after claims, and uses the ordinary protected conversion. A separate market run verifies timer-driven protocol withdrawal and catalog refresh.

## Coverage and limits

The [trace](trace.mjs) records decoded calls on all 27 methods from the retained fee Wire descriptor in one run. It excludes rejected messages and includes decoded business refusals. An unauthorized pause fails. While dispatch is paused the active payment stays intact and work cannot advance. The ordinary recovery and governance assertions run after unpausing.

The remaining scenarios reuse the [fee service tests](../../fees/test) with the pinned peers. They cover discovery, retirement, atomic refusal on route overflow, exits, stale reference rejection, explicit retry, ICRC-1 staging, ICRC-2 approval exhaustion, credit swaps, controller revocation, redacted audit pagination and one same-image KEEP with an unresolved transfer. KEEP uses fixture lookup. The settlement case supplies explicit block indices.

The [upstream J19 comparison](../../../../PARITY.md) still distinguishes 19 locally exercised mappings, 16 partial mappings and two changed configuration methods. Receiver method coverage does not establish exact source history, unrestricted lock reset, mass override, control of token supply, or every schedule combination. Ledger identities and fees come from the installed peers. The bounded receiver stores 32 lifetime route identities. The current registry can retain 128 candidate or historical pools. Plan for that difference before admitting more routes. Local fixtures stand in for ICP and ICS. These runs give no mainnet, production ledger, external audit or load evidence.

## Offline verification

Run from this directory. The first command only reads existing files. It checks dependency pins, manifests, proof inputs, state counts, reachable witnesses, expected faults, actual installation identities, peer logs, both settlement outcomes and all method names. It requires the retained local target directories.

```sh
python3 -I -B recheck.py
```

For a fresh run, keep the same local build paths, installed CLI, Node dependencies and TLC 1.7.4 jar. Set `TLC_JAR`, `POCKET_IC_BIN` and the local `POCKET_IC_LIBRARY_PATH` as needed. The runner checks hashes and uses the existing fee test dependencies. It does not install packages. Fresh runs stay under `target/run.*` and leave retained evidence untouched.

```sh
./run.sh
```

[Verification plan](proof/verification.toml) runs the original five fee models and registry treasury model before 11 installed checks. It exercises 25 witnesses and seven expected counterexamples. These finite models assume trusted local ledgers. The test commands are custom steps because they use prebuilt manifests. Universal correspondence between models and implementation remains unresolved.

## Repeat with the corrected receiver

The [page compatibility exercise](../../fees-v3/README.md) found a separate problem on large registries. On this fixture the original Wire allocation budget stopped decoding at 19 pools. The successor synchronized the full 32-entry page and refused the 33rd identity without partially replacing the old routes.

[Paired receipts](successor.json) cover the same eleven scenarios on the exact new image. The delivered amounts, business log lines and submitted tick counts matched in each pair. The report destination varies. The [comparison](compare.py) verifies both sets of receipts, the earlier digests, the 27-method Wire descriptor, both same-image restart stages and all logged results. See the [receiver plan](../../fees-v3/target/checked/report.json) for the separate populated cross-version tests.

From this directory use the prepared local tools and read the scripts before running. The first three commands inspect saved results. The [fresh runner](compare.sh) creates an additional disposable workspace and prints its path. The last command checks the retained run. Replace its argument with the printed path for a fresh comparison.

```sh
python3 -I -B recheck.py
python3 -I -B compare.py
python3 -I -B ../../fees-v3/recheck.py
bash compare.sh
python3 -I -B compare.py --run target/successor.VOk9iRTo
```
