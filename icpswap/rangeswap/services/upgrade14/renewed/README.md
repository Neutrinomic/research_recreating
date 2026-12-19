# Upgrade after an owner exhausts ordinary withdrawal numbers

**Local rehearsal with registry V6 and C13 → C14.** The previous registered observer could reject a healthy pool when two requests had the same owner and number. A single owner can use request 1 three times. The three histories have separate counters, and ordinary IDs can end at `18446744073709551615`.

The [operator extension](prepare.py) uses the [existing coordinator](../coordinator.mjs). It keeps the original package, governance, controller, snapshot, registration and recovery checks. Only the local client and release selection change. No modification to the canisters or earlier V5 harness is required.

## What happened to the money

The [direct installation](target/batch-gd0mn64x/checks/registered.log) used a newly paid activation, 36 account holders and 33 positions. After filling 32,768 ordinary admissions, the owner received 16 definitive refusals across the two ledgers. Every refusal restored the original 4,000 atoms of credit on that side. The final ordinary number was the unsigned 64-bit maximum.

| Observed request | Admission slot | What the owner saw |
|---|---:|---|
| Ordinary 1 | 6 | Original token 0 funding receipt |
| Token 0 renewal 1 | 32,785 | Paid at block 6 |
| Token 1 renewal 1 | 32,786 | Definitive refusal. Credit restored and cooldown retained |
| Token 1 renewal 2 | 32,787 | Fresh approval after 901 local seconds. Paid at block 13 |
| Another owner's original withdrawal | 5 | 100 atoms stayed reserved until the owner resumed after reopening. Block 14 paid 98 with a fee of 2 |

Seven observations through each Wire client agreed on the financial state. The upgrade was installed once and registered once at revision 10. Repeating the operation skipped the current release. Neither a replay nor governance could spend the owner's hold. Each owner used the old client for their own action after reopening. Both clients agreed on the receipts. No payment remained pending. **All 32,787 records still awaited export acknowledgement.** The last record to settle was slot 5.

## How to interpret an inventory

1. Bind the exact release pair, original pool, creation, registry, owners, roles and both ledger identities. The [staging script](prepare.py) checks 443 prior inputs and produces the V6 modules in `target/client`. Keep private plan approval and journal storage separate as described in the [original procedure](../README.md).
2. The [receipt join](lanes.mjs) keys the two renewal directions separately. It checks consecutive renewal IDs, predecessor releases, physical slots, original terms, expected credit, paid memo and ledger evidence. An open index row has no route. Only a matching ordinary fee hold can pass. An unknown, disputed or unfinished renewal stops this rehearsal.
3. [Capacity validation](room.mjs) recomputes ordinary admission room at the **actual** Rechain height before comparing it across mode changes. A mode change consumes a record. The comparison removes this expected difference while the coordinator checks exact height increments and parent tips separately. Normalized room must never authorize work.
4. The [activity check](feed.mjs) merges ordinary and renewal records by physical slot. It validates both C14 feeds, including empty pending pages and all three cursor heads. Ordinary order history keeps its original cursor.
5. The ledger scan covers every debit and compares the two vaults separately with inventory, available balances and reserved payments. Stop if evidence is missing or changes during maintenance. Request IDs and archive sequence numbers are insufficient to locate a payment by themselves.

## Evidence and bounds

The [RSX report](target/batch-gd0mn64x/checks/report.json) records 24 checks with zero skips. They include the [171-state model](proof/README.md), nine witnesses, 11 weakened controls, [Z3 arithmetic](algebra/README.md), 45 native tests and seven installed scenarios. See the [verified summary](evidence.json). The direct, single, linked, series and chain paths covered six ordinary upgrades. The pressure case was a separate direct upgrade. The inventory fixture also tested 14 inconsistent inputs. [Negative tests](test_verify.py) rejected 29 altered copies of the saved reports.

The 14 large inventory calls used **300.561 seconds** in total. Individual local times ranged from 8.111 to 35.975 seconds, with a median of 21.706. That includes query transport and client processing on a shared host. It excludes setup, separate approval work, snapshot and installation time. These times provide no estimate of IC cycles, guaranteed latency or capacity. The coordinator enumerates all supplied owners and keeps a full inventory in memory. Long, changing histories can repeatedly invalidate it.

The fixture uses complete local ICRC-3 histories, default payout accounts, known participants, no partial acknowledgement past one readable page and no connected activity consumer. Other experiments cover [service delivery](../connected/README.md), [staged returns](../returns/README.md), [order capacity](../orders/README.md) and [interruption recovery](../README.md) separately. This does not qualify arbitrary upgrades or resolve absent ledger evidence. [Release blockers](../../../IMPLEMENTATION.md#release-blockers) still apply.

## Recheck locally

Review the scripts and [plan](target/batch-gd0mn64x/verification.toml) first. Use the prepared offline workspace with the pinned RSX CLI, Node 24, Z3 and local PocketIC. From this directory run the following commands.

```sh
export POCKET_IC_BIN="$HOME/.local/bin/pocket-ic"
export POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
bash recheck.sh
python3 -IB run.py
```

The first command after the exports checks the retained receipts. The last creates a fresh private staging directory and new report folder. Pass the printed output folder to `python3 -IB verify.py` and `python3 -IB test_verify.py`. Wall times and report paths change. RSX leaves universal correspondence between the model and the implementation unresolved.
