# Receiver payments across a registered pool upgrade

[Open the offline replay](replay.html) · [View the seven results](evidence.json) · [Run the local checks](#reproduce-locally)

A ledger delivered 20 atoms while the pool still reserved 22. These were two observations of **the same withdrawal**. The ledger reply was unreadable. The receiver supplied block 13, the pool verified the original transfer and the reserve cleared. The pool then upgraded. The receiver recorded 20 on its next wake and the ledger charged no second fee. [Payment and recovery record](target/batch-4b0vzruh/checks/unknown/result.json).

The [C14 → C15 maintenance client](maintenance.mjs) corrects a check that excluded a bound receiver and a new LP with no previous requests. The [owner check](owners.mjs) reconstructs assigned accounts from the complete archive, open withdrawals, the configured receiver and the beneficiaries of position transfers. An approval, role or query alone does not count. Someone with more than one reason to be included counts once. With all 4,096 slots assigned, an existing account can still have room for a first request. The [capacity test](maintenance.test.mjs) covers that boundary with synthetic inputs.

The [journey campaign](../journeys15/README.md) exercises the fresh installations. This separate rehearsal uses registry V7, the exact [C14 predecessor and C15 KEEP package](images.mjs), the scheduled V5 receiver and two local ICRC fixtures. KEEP preserves memory across a code upgrade. It runs under PocketIC only.

## Installed outcomes

| Scenario | Observed outcome |
| --- | --- |
| [Before the first operation](target/batch-4b0vzruh/checks/bare/result.json) | Binding alone allocated one account. The pool had no admissions. Two cycles moved no funds. |
| [Credit available](target/batch-4b0vzruh/checks/credit/result.json) | Three accounts were assigned, two had operations. The receiver held 22 and 10 across KEEP. It received 20 and 7 after fees of 2 and 3. |
| [Position transferred](target/batch-4b0vzruh/checks/transfer/result.json) | Four assigned accounts, two with operations. Substituting an observer for the new LP stopped review. After reopening, the former owner could not close. The new LP used request 1 through C14 and received 221,926 and 178,076. A retry through C15 returned the same blocks, 14 and 6. |
| [Dust](target/batch-4b0vzruh/checks/dust/result.json) | The first two atoms equaled the fee. They stayed available with no pool withdrawal. The next 11 raised the available amount to 13. Command 3 used pool request 1 to deliver 11 after fees. |
| [Payment awaiting confirmation](target/batch-4b0vzruh/checks/booking/result.json) | The receiver still had command 1 open when the pool upgraded. Its wallet already held 20. The next timer confirmed block 13 without paying again. |
| [Lost reply](target/batch-4b0vzruh/checks/unknown/result.json) | The operator stopped before fencing. A different command, different pool request and unrelated block all failed. The exact proof resolved the reserve before admission. Repeating the proof failed. |
| [Receiver changed](target/batch-4b0vzruh/checks/drift/result.json) | A later controller call changed the receiver version after backup. Installation stopped at Ready. The disposable C14 pool stayed stopped with one snapshot and the original pin at revision 13. |

Each successful case verified the same account and custody data through 14 observations before, during and after maintenance. The registry advanced once to revision 14. A new review of the current package skipped installation. Only the V5 canister submitted receiver withdrawals. The [timer checks](timer.mjs) confirmed the amount in the pool, the receiver wallet, the command history and the number of ICRC blocks after each step. An empty repeat never moved tokens.

The [offline walkthrough](replay.html) presents selected checkpoints. The lost-reply screen combines the recorded unresolved reserve with the independently observed wallet payment. The replay has no wallet or update access. The [browser checks](target/views-S0sykaDz/browser.json) exercised 44 steps at each of the [desktop](target/views-S0sykaDz/1220.png) and [mobile](target/views-S0sykaDz/375.png) sizes with zero network requests.

## Operator decisions

1. Use the [prior maintenance procedure](../upgrade14/README.md) with the V7 client prepared by [prepare.py](prepare.py). Supply the approved participants, original claims and receiver identity. Check the original registry entry by creation and pair, exact release manifests, both controllers, the ordered ledger pair and the receiver's management version. Retain the original approval independently.
2. Pause receiver dispatch and require zero outstanding callbacks. Check the receiver's active command, routes and settlement history. A paid automatic claim can await bookkeeping. For an unknown outcome, preserve the gross reserve and obtain a matching receipt. Resolve it through the receiver, then review again.
3. Reconcile available and reserved balances with both vaults and the full ledger history. Before registration compare the old and new clients under the business fence. Match the new public credit pages to the approved collections. The [independent replay](target/batch-4b0vzruh/checks/replay.log) also checks the original amounts against canonical actions from genesis.
4. If the receiver or ledger changes after backup, preserve the snapshot. Investigate the changed observation before taking another action. No automated override is provided. Restore the original mode and resume the receiver only after confirming the approved image, authority, custody and registry pin. An existing command may still need its receipt recorded.

## Checks and cost observations

The [design](DESIGN.md) and [TLA+ model](proof/README.md) cover the difference between account allocation and request history, unspent dust, payment uncertainty and duplicate dispatch. The bounded check reached 526 states and 15 witnesses and caught all 20 deliberate faults. Conditional progress depends on the receiver waking. Without that assumption, the model can wait indefinitely. An unknown payment without evidence can stay reserved.

The [RSX report](target/batch-4b0vzruh/checks/report.json) records 39 inputs and 31 passing checks. These include [42 client tests](target/batch-4b0vzruh/checks/client.log), three native restore checks, the seven scenarios and 20 certified history observations. The independent Rust reducer processed 646 action records across overlapping prefixes. The [receipt checker](verify.py) reconciles pool, receiver and journal observations. [Negative tests](test_verify.py) rejected 57 altered copies including journal changes with recomputed checksums.

Across the seven cases the runner captured 75 wake intervals and 137 balance checkpoints. In the [credit run](target/batch-4b0vzruh/checks/credit/result.json), the two 61-second submission windows consumed about 139.3M and 139.5M cycles across five canisters. Confirmation used 56.9M and 57.0M. The raw arrays are ordered receiver, pool, registry, token 0 ledger and token 1 ledger. The [summaries](evidence.json) sum each array. These observations include background charges. In the lost-reply run a registry refresh window after simulated multi-day time jumps included 49.4B cycles. Use the [separate single-operation comparison](../protocol-claims/profile/README.md) for collection cost. The timer samples cannot establish a recurring rate or a traffic target.

## Reproduce locally

Inspect [recheck.sh](recheck.sh), [the runner](run.py), [the staged client generator](prepare.py), [the model checker](models.py), [the scenario](scenario.mjs), [the historical replay](../protocol-claims/history.py) and [the pinned dependencies](dependencies.sha256) before running. The prepared host supplies CDK RSX 0.1.5, the local toolchains, Node 24, Bubblewrap, the four exact releases and the local ledger. All outputs below are local. From this directory use the first command for saved evidence.

```sh
bash recheck.sh
export TLC_JAR=/tmp/icpswap-research.gI7CAjfA/tla2tools-1.7.4.jar
python3 -IB run.py
```

The runner uses a new `target/batch-*` directory, prints its path and runs proof doctor and check offline. Pass that path to `python3 -IB verify.py` and `python3 -IB test_verify.py`. [viewer.py](viewer.py) accepts the same path and writes the standalone HTML to standard output. [browser.sh](browser.sh) runs the optional browser checks on the saved replay in an isolated network namespace.

## Limits

This is a local maintenance client under a single writer with an in-memory approval fixture. The local harness can query as the known owners. Production approval, durable trust roots, controller custody and authorized private inventory collection need separate review. The rehearsal requires a complete short history through the fence, at most 256 records, and a single two-base-token route with up to 32 completed claim commands. It exercises direct transfer. Delegated transfers and overlapping owner roles have unit coverage. Fee conversion and treasury transfer use [separate tests](../fees-v5/market/README.md). The seven runs do not establish support for all versions, ledgers or capacity limits. Universal correspondence between the model and the installed programs remains unresolved.
