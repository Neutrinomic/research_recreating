# Recover staged funds across maintenance

**Three ledger replies were unreadable. All three payments reached the owner
exactly once.** The registered pool kept each status as `UNKNOWN` during a
local C13 to C14 upgrade. After the pool reopened, the owner supplied the
three block indices. Reconciliation changed the statuses to `PAID` without
moving funds. The old and new clients agreed.

The [fixture ledger](../../../peers/ledger/src/lib.rs) committed each
transfer, then returned bytes the pool could not decode. A callback
arrived for every transfer. This tests uncertainty after payment. A
transport timeout, a missing callback and an unapplied transfer remain
separate cases.

## What an owner can do

1. Keep the original pool, wallet, ledger and request number. Use
   `staged_return_status` for a pair token or `mistransfer_status` for a
   trusted foreign token. A registered replacement market cannot identify
   the original transfer.
2. If the pool is unavailable during maintenance, keep the same request.
   Sending funds again can create another deposit. A lost reply leaves the
   result uncertain.
3. For an unknown return, check the original wallet's ledger history. Use
   `reconcile_staged_return_at` or `reconcile_mistransfer_at` on the original
   pool with the matching block index. The pool verifies the transfer.
   Another owner's receipt or a different block cannot settle the request.
   Without a matching receipt, leave it unresolved.
4. A refused return leaves the staged balance with its owner. A later
   deposit remains separate from a previous return. A balance equal to the
   fee has no positive payout.

## What reached each account

Two owners used both pool ledgers and one trusted foreign ledger. The first
staged 100 atoms per asset. The second staged 21. The amounts below come
from the [installed run](../target/batch-9yvstbef/checks/returns.log).
The last column shows each owner's remaining staged balance in that order.

| Ledger | Fee | First owner, unreadable reply | Second owner | Still staged |
| --- | ---: | --- | --- | --- |
| Pair 0 | 3 | 97 net at block 4 | Refused | 3 and 21 |
| Pair 1 | 2 | 98 net at block 11 | Refused | 0 and 21 |
| Foreign | 4 | 96 net at block 2 | 17 net at block 3 | 0 and 0 |

The first owner's three atoms on pair 0 arrived **after** the original
return. The test rejected a new return for this fee-sized amount. The
second owner's separately reserved pool withdrawal stayed at 100 during
all three reconciliations. Ledger heights stayed at 6, 12 and 4. Only when
that owner resumed the withdrawal did pair 1 advance to 13. Block 12 paid
98 net. The foreign vault retained its original 2,996 atoms.

## Recovering the two refused returns

The original refusal replies expose no physical slot and created no
ledger memo. At review the slot numbers for those two rows come from
the trusted setup record. In a [separate installation](refused.mjs),
the owner read the staging balances again after reopening and authorized
request 2 for each 21-atom balance. A changed fee was refused. Replaying
request 1 before the new authorization repeated the original refusal.

The [new transfer memos](target/installed.47Xzil/check.log) confirmed
slots 129 and 131 with request ID 2. Pair 0 paid 18 net at block 6.
Pair 1 paid 19 net at block 12. Both clients retrieved the same new
receipt on repeat submission. The old request then returned a conflict.
The LP's unknown transfers could not be replaced. The separate 100-atom
withdrawal and three atoms of staging dust stayed in place. These block
indices belong to a different local ledger history from the run above.

The [additional verifier](refused.py) also checks two earlier ICRC
models, [Foreign](../../../verification/recovery/proof/Foreign.tla) and
[StagedExit](../../../verification/recovery/proof/StagedExit.tla).
Their 825 bounded states and 12 witnesses cover replacement after a
refusal and eligibility for staged exits separately. The installed
test exercises the combination. These additional results are outside
the combined RSX plan.

## What blocks an upgrade

- [Review the enrollment](../return-pin.mjs). Bind the same pool creation,
  controller identities and all three ledger images and versions. Preserve
  the exact request terms and physical slot allocation. The diagnostic
  reader exposes only the current return for each owner and ledger.
- [Inspect all six owner rows](../return-rows.mjs) and compare their counts
  to occupancy. The controller's outstanding page at offset 0 had one row,
  the next three pages were empty and offset 128 had two more rows.
  Every page must have the same management version. The reader also checks
  the trust version, singleton ledger list and membership.
- [Match each debit](../return-blocks.mjs) to a unique ICRC-3 block on the
  correct ledger. Check the original staging address, recipient, gross
  less fee, memo, slot, request ID and transfer time. An unknown result
  requires the exact recorded send time and independent evidence of payment.
  The observer has no authority to settle a return.
- In the [separate refusal case](../target/batch-9yvstbef/checks/return-drift.log)
  the foreign fee changed from 4 to 5 and back to 4 after backup. Although
  ledger heights were unchanged, the ledger version advanced twice.
  Both attempts stopped at `Ready`, with the original snapshot, source
  image and registry revision intact. Zero installations occurred. Keep
  the backup and investigate the change before any further action. A
  retry cannot authorize a different version.

## Evidence and limits

The [design](DESIGN.md) and [bounded model](proof/README.md) cover 996
states, eight witnesses and eight deliberate faults. The model also checks
six unknown results. The installed mixed case uses three. An [independent
calculation](results.py) reconstructs the six outcomes, transfer indices,
remaining staging and final vaults. The [local recheck](../README.md#recheck-locally)
includes both runs and the earlier upgrade evidence.

Retries recreate the local coordinator in the same process. They require
the original in-memory [enrollment](../return-pin.mjs). A process restart
without that enrollment requires a separate recovery procedure.

This is a fixed two-owner, first-request fixture on registry V5. It assumes
no concurrent writers, one trust generation, one reviewed ledger per asset,
complete local block history and recorded enrollment. It does not infer a
prior payment after a newer request replaces its visible row. Unknown
outcomes without matching blocks, ongoing sends, disputed results,
unidentified keys, changing evidence and mixed external delivery and
return workloads remain outside this maintenance path. There is no
automatic retry, refund or destructive restore for a missing transfer.
