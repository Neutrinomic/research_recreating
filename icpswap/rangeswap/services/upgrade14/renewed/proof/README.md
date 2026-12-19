# Registered KEEP with independent withdrawal histories

[RenewedInventory](RenewedInventory.tla) checks the inventory step of [registered maintenance](../../proof/README.md) for registry V6. A C13 observation joins completed and open transactions to ordinary owner operations and both renewal directions. A successful KEEP preserves this view on C14. The C14 feed must match it in descending physical transaction order, including the hidden rows counted when a pending-only page is empty.

Owner 1 uses request 1 three times. The rights to renew and all earlier ordinary exit attempts are assumed. The value 9 stands for the ordinary u64 maximum. The next ordinary request saturates there while renewal sequences advance independently. A later token 0 renewal follows an earlier release. A paid renewal for each token can use ledger block zero on its own ledger. Owner 2 has a fee hold behind a settled row. Owner 3 has no history. Unknown or otherwise open renewals cannot pass this inventory.

The model uses ordinary ICQuery snapshots, page sizes one, two and 32, one injected inconsistency per history and symbolic receipt fields. It compares each page with a separately ordered list of physical slots. It does not derive ledger history, deployment authority, approval or scheduler semantics. The [surrounding protocol](../../README.md) supplies the broader checks.

Inspect [verification.toml](verification.toml) first. From the renewed directory run the local RSX 0.1.5 design checks with Java 21 and the TLC 1.7.4 JAR. Use a fresh output directory for each run.

```sh
cdk-rsx proof doctor --design-only --tlc-jar "$TLC_JAR"
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir "$(mktemp -d "$PWD/target/replay-XXXXXX")/design"
```
