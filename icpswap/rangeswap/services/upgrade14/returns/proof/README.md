# J5 staged returns during registered maintenance

[StagedContinuity](StagedContinuity.tla) checks the recovery portion of the [local rehearsal](../DESIGN.md). The [registered protocol](../../proof/README.md) supplies the approval, controller pair, stopped snapshot, KEEP and registration. The [pool recovery code](../../../../src/recovery/mod.rs) keeps the current row per owner and ledger. A missing reply can leave that row UNKNOWN even when the ledger completed the transfer.

## What is checked

The model starts after six send attempts. Two signed owners have each used one foreign ledger and both pair ledgers. In the mixed case the first owner's three returns are UNKNOWN. The second owner's foreign transfer is PAID and the two pair attempts are REFUSED without a debit. The other case has six UNKNOWN rows. The initial attempt on each key uses request ID 1.

1. Read the six owner rows and account for occupancy separately on each lane. Scan controller pages at physical offsets 0, 32, 64, 96 and 128. Only the first and last pages have open rows. A different version on an empty page still invalidates the scan. The model repeats this scan on the successor.
2. Admit only reviewed identities and terms. Unknown keys, duplicates, live callbacks, SENT or DISPUTED rows, changed trust and incomplete ledger history prevent acceptance. Compare the observed ledger and staging state with the original inventory. Preserve the two vault balances, available credit and independent 100-atom reserve. The first owner's later fee-sized deposit stays staged.
3. Hold the admitted evidence through KEEP. A transfer with a lost reply needs independent evidence before this exercise permits maintenance. The observer leaves it UNKNOWN. After reopening, only the matching owner's current evidence can resolve the key. A repeat or wrong hint cannot resolve another key, add a transfer or release the ordinary reserve.

The fixture uses illustrative values. Each transfer has a gross amount of 100. Foreign, pair 0 and pair 1 fees are 4, 3 and 2. A receipt binds the ledger, local block, original pool, staging owner, recipient, amount, fee, slot-based memo, request and timestamp. Blocks 0 and 1 belong to different owners on the same ledger. The same number on another ledger is independent. A collision with an ordinary payment on the same ledger is rejected.

## Limits

The pages abstract the active version check. They contain key numbers and join to the full reviewed terms. A single discrepancy can occur on either side of KEEP. The model trusts the authenticated controller and owner interfaces, the enrolled ledgers and the protected record of the original requests. There is one current row per key and a quiet maintenance interval. It excludes later replacements, archive retrieval, quota exhaustion, hidden concurrent transfers, unknown transfers without matching evidence, and implementation correspondence. The [earlier return exercises](../../../journeys14/returns/README.md) separately cover same-pair replacement and other local ledger cases.

## Reproduce locally

Inspect the [manifest](verification.toml), TLA+ module and configurations. From the returns directory use RSX 0.1.5, Java 21 and local TLC 1.7.4. Keep output outside the proof directory.

~~~sh
set -euo pipefail
export CARGO_NET_OFFLINE=true
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
cdk-rsx proof doctor --design-only
out=$(mktemp -d "$PWD/target/review.XXXXXXXX")
cdk-rsx proof check --design-only --offline --out-dir "$out/checked"
~~~

The [combined result](../target/design-confirmed/report.json) requires completion of the safety search, eight positive witnesses and detection of eight deliberate faults. Each control must refute the named invariant.
