# Paired pool instructions

This companion to the timing experiment measures two installed pools in an isolated PocketIC subnet. Only the pool's own executions are counted. The peer ledgers, installation, initial funding, approvals, LP opening and verification snapshots are outside the measured windows. The local fixture implements the ICRC calls in this scenario. It does not represent a production ledger or the cost of the whole DEX.

## Experiment plan

Use one fresh installation of ICPSwap 5975bb2 and RangeSwap C15 per pair. Repeat the same pair twice from fresh state to test reproducibility. Pool code, fixture, runner, scenario and module hashes are pinned in `run.py` and `capture.mjs`. Each pool starts with the same tick 0, spacing 60, 3,000 ppm swap fee, ledger fees of 2 atoms, 1,001,550 active liquidity across [−60, 60), wallet balances and allowances of 50,000 per token, and 6,000 atoms of available credit per token.

Measure one trade of 100 atoms in each direction per route. Always run credit 0→1, credit 1→0, wallet 0→1 and wallet 1→0 in that order. Profile the original first on 0→1 and the rewrite first on 1→0. State carries forward, so these directions are distinct examples. Use equal weight across directions for the displayed mean. Repetitions check repeatability of this script only. No tail latency, capacity or general workload estimates follow from these samples.

1. For the selected pool, start its local profiler just before the quote. Call `swap` or `depositFromAndSwap` on ICPSwap and `submit` on C15. Wallet swaps wait for the output wallet's ledger balance. C15 also polls the operation. Advance five more seconds of simulated time, tick 16 rounds and stop. This includes observed immediate timer and callback work and may include other tasks scheduled in the window. It does not bound delayed tasks.
2. Export the entire summary, require fewer than 64 executions, complete instruction counters, no missing rows, drops or truncation, then clear the stopped trace using generation and sequence guards. Retain all execution rows. The profiler's page charges are included. Source attribution and runtime cycle receipts are outside this check.
3. Count updates, global timers and reply callbacks as replicated executions. Report nonreplicated queries separately, splitting quote and status polling. ICPSwap ingress inspection is also nonreplicated and separate. Never add query or inspection instructions to the replicated instructions used for comparison.
4. Require the exact quoted gross and equal post-trade price, liquidity, tick, credit, physical balances and allowances. Check changes against the 100-atom input, fees and gross output independently. A failed assertion invalidates the run.

## Index and repeats

The index is `pair-nsv4847p`. Fresh repeats `pair-9a1nv0od` and `pair-ee4boc9n` used the same adapter in separate server instances. All three passed with identical component counts and instruction totals, and byte-identical trade receipts. Across 24 measured windows, all 402 executions had complete counters with no drops or truncation. Gross outputs were 98 and 99 atoms from credit, followed by 96 and 99 from wallet. Wallet output fees reduced these to 94 and 97 atoms received.

The excluded pilot `pair-qjgutccx` lacked a trace clear between captures and counted inspection with replicated work. Its accumulated trace triggered a truncation failure. It is retained for diagnosis and never aggregated.

The comparison uses the arithmetic mean across both directions and all accepted pairs. Counts are pool executions per swap. Timers, internal update helpers and callbacks are already in replicated instructions. Quotes and operation polls are already in query instructions. The client polls C15 three times per wallet trade here. Pool status polling therefore affects the query comparison.

| Route and component | ICPSwap instructions | C15 instructions | ICPSwap count | C15 count |
|---|---:|---:|---:|---:|
| Credit, replicated | 187,990,198 | 5,165,433.5 | 8 | 4 |
| Credit, global timer subset | 491,938 | 577,321 | 1 | 1 |
| Credit, queries (quote only) | 85,562,459 | 1,080,283.5 | 1 | 1 |
| Credit, inspection | 338,246 | 0 | 1 | 0 |
| Wallet, replicated | 208,997,921.5 | 20,878,978 | 29 | 17 |
| Wallet, global timer subset | 983,876 | 2,309,202 | 2 | 4 |
| Wallet, queries | 85,576,357.5 | 2,423,035.5 | 1 | 4 |
| Wallet, quote subset | 85,576,357.5 | 1,115,797 | 1 | 1 |
| Wallet, inspection | 330,105 | 0 | 1 | 0 |

## Local recheck

After inspecting the scripts, verify the retained records from this directory. The standard-library checker uses the pinned adapter digest and reads the stopped summaries, deployment receipts and output assertions. It does not need the PocketIC runtime.

```sh
sha256sum --check SHA256SUMS
python3 -IB summarize.py pair-nsv4847p pair-9a1nv0od pair-ee4boc9n | cmp - results.json
```

For new captures, inspect `run.py`, `capture.mjs`, the pinned app adapter and imported helpers before running `python3 -IB run.py` once per fresh pair. It requires the workspace layout, reviewed compiler output, ledger fixture, installed dependencies and exact local binaries referenced in the runner. Set `ICPSWAP_POOL_WASM` to a different local copy of the pinned relative build if needed. The script constructs an adapter from the original test prefix and the capture code. The adapter replaces the scenario only inside a read-only Bubblewrap mount. The subnet and profile APIs communicate over isolated loopback. Only the new capture directory receives persisted outputs. Pass the new directory names in order to `summarize.py`. No upstream scripts, dependency installation or external deployments are used.
