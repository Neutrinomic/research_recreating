# Owner payout queue design

[CompleteQueue](PayoutQueue.tla) checks the read-only projection in [the owner journey](../DESIGN.md). A completed scan reports gross reservations for each ledger. The model retains a private list of leg numbers until both sums agree at exhaustion. A failed scan discards the list.

The longest fixture examines eight physical slots in descending order. Three lanes share request 1. Slot 1 has two open LP legs. Slot 2 has a paid output and reserved refund. Slot 3 has dust and a dispute. Slot 4 contains incoming funding only. Slots 5 and 6 are settled. Slots 7 and 8 contain unknown and in-flight renewals. The six outgoing reservations total 32 and 58 atoms. Each authorized fee is one atom. The shorter tail fixture reaches both totals before an empty intermediate page and a funding-only final page.

The model uses ordinary ICQuery reads, page widths one and two, a budget of one, two or eight calls, and at most one injected discrepancy. The opaque continuation denotes an advancing slice of the signed reader's history. [Owner activity](../../owner-activity/README.md) covers the underlying cursor and receipt checks. These synthetic projections isolate display rules. They do not establish joint reachability through admission, query authenticity, settlement or implementation correctness.

Review [the plan](verification.toml) before running from the payout-queue directory with RSX 0.1.5, Java 21 and the local TLC 1.7.4 JAR. Choose a fresh output directory for each run.

```sh
cdk-rsx proof doctor --design-only --tlc-jar "$TLC_JAR"
cdk-rsx proof check --design-only --offline --tlc-jar "$TLC_JAR" --out-dir target/design
```
