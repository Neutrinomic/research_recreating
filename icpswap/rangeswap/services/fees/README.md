# Protocol fee receiver

This RSX canister implements [J19](../../../SPEC.md#9-operate-the-service) with its own principal, controller, balances, schedule and evidence. It is a local integration candidate. The owner is a versioned Nyxus Store. Pool settlement runs through the pool's Takt, Reactor and Rechain services. All amounts are raw token atoms.

## First use

1. Install with the unit constructor. The controller calls `configure(icp, ics, governance)` once. Set the receiver principal at each pool with `set_fee_receiver`.
2. Call `bind_registry(id)` for a registry-managed installation. Starting a cycle reads the active pools, checks IDs and merges the complete set atomically. Newly discovered routes default to ICRC-1 staging. An unavailable or malformed registry stops the cycle. Pools removed from the registry cannot be selected automatically. Route numbering remains stable.
3. For standalone pools call `register(pool, token0, token1, fee_ppm, allowance0, allowance1, active)`. The same call changes the ICRC-2 flags on existing routes. Peer reads confirm the exact pair, fee tier, mode and available history before depositing. Pin only trusted canisters. The receiver relies on the configured registry and replicated peer responses.
4. Call `start(false)` when the ICP collection interval is due. Use `start(true)` to include all pools immediately. Drive the cycle with `advance()`, or enable the minute timer with `set_policy` and `automatic = true`. The timer checks daily eligibility and processes one step at a time until the cycle finishes. Defaults are 30 days for ICP pairs and 180 days for other pools on an eligible ICP cycle. A claim attempt can advance the date even after a refusal. Read the actual net receipt in `logs`.
5. Use `status()` to inspect registry and token IDs, schedule, policy, last checks, work cursor, generation, lease and the active command. Claim intervals have a one-hour minimum. `info()` reports the receiver's own ID, whether the caller is a controller, cycles as two 64-bit limbs, dispatch pause, expiry and cancellation eligibility, earliest retained log ID and disabled burn capability. The receiver derives its ID from the IC. It never accepts a supplied self ID.
6. `routes()` lists every route in index order including delisted pools. `tokens()` lists distinct active, listed tokens. `route(index)` returns a single route. Controllers can call `base_balances()` for ICP balance, ICS balance, ICP fee and ICS fee in that order. `balances(index, side)` returns wallet, stage, available pool balance and ledger fee. These reads sample the ledgers at separate instants. Fees are read live. No caller-supplied fee cache can authorize a transfer.

The receiver snapshots eligible prices even when the pool has no revenue. It asks a configured pool to discharge accrued fees, then checks the available balance. The pool enforces the seven-day cadence and immutable recipient of that collection. Wait 1,800 seconds after scanning, then convert one distinct non-ICP, non-ICS token at a time on a direct ICP pair at 3,000 ppm. The receiver requires more than ten ledger fees and a full quote. Default reference age is at most 86,400 seconds. A quote must reach 90% of fee-adjusted spot output. The minimum is 95% of the quote rounded down, then scaled down to the actual deposit. A zero scaled minimum refuses protected execution. Both protection parameters are capped at 5,000 basis points and maximum age must exceed the delay.

ICRC-1 with wallet 100 and fee 2 sends 98 to staging, requests 96, credits 94 and leaves 2 staged. The next identical operation leaves 4. The record carries forward existing dust observed before sending. Check live balances for independent incoming transfers. The ICRC-2 path budgets four fees and approves only one deposit plus its pull fee. It requires a zero prior allowance and a ten-minute expiry. The last two flags, `to_ics` and `to_governance`, default to false. The first converts ICP to ICS under the same price protection. The second sends available ICS net of the transfer fee to governance. A governance transfer does not demonstrate a reduction in total supply. There is no burn operation.

Use `logs(after, limit)` or `events(group, after, limit)` with an exclusive command ID, starting at zero. Groups select all commands (0), claims (1), swaps (2), confirmed ICS payments to governance (3), all transfer attempts (4), staging recoveries (5) or unsuccessful commands (6). A missing or malformed reply cannot produce a governance receipt. Both views share one bounded log. Use the last returned ID as the next cursor and check `info().earliest_log` for gaps.

## Route capacity and exits

The pinned registry has 32 pool slots. It can discard an unactivated candidate, but it retains every retired pool. A receiver dedicated to that single registry with no other routes can therefore store all 32 distinct activated IDs. Manual registrations, including disabled ones, and past registries share the receiver's same 32 lifetime keys. A replacement pool uses a new identity. Retirement and disabled routes never release a key.

Controllers can call `route_capacity()` to inspect used, remaining and listed counts, whether the snapshot is ready, the last successful synchronization time and the latest retained sync result. A full table can still refresh when every offered identity is already known. Event 7 in `debug_log` reports success (0), rejected data (4), peer failure (5), capacity exceeded (7) or a stale callback (9). The capacity query omits a previous event if it aged out, the registry changed, or discovery has never completed. Stale callbacks cannot replace the last refresh outcome.

If even one offered identity cannot fit, discovery commits none of that snapshot. It stops the cycle, marks `status().sync_failed`, and leaves the previous complete routes and their last success time readable. Treat any retained `listed` flags as historical while `ready` is false. In this state `tokens()` returns no trading inventory. Neither a manual override nor a skipped-token retry can convert through this stale snapshot. Inspect `balances` and use request 1 to withdraw existing pool credit, including from an exit-enabled retired market. A later successful complete refresh resumes normal processing. If the set remains too large, automatic processing remains stopped. Preserving old custody and history requires a separately rehearsed migration before adding more lifetime slots.

## Operator reads

`init_args()` is empty until configuration. It returns the immutable ICP, ICS and governance principals plus the first successfully bound registry. The registry is optional for standalone installations. Later rebinding changes `status().registry` only. A receiver upgraded from V1 never recorded the first registry. In that case the first value observed at upgrade is marked `legacy_binding = true`. `version()` returns this Rust package's version. `cycle_info()` reports canister balance and cycles available in the current call as unsigned low and high 64-bit limbs. It accepts no cycles.

`debug_log(before, count)` requires an authenticated current controller on every page. Start with `before = 0` for the latest rows. Use the first returned sequence number as the next exclusive upper bound for older rows. Each page contains at most 32 entries in chronological order. Zero count returns an empty page. The journal stores the latest 1,000 entries. The entry schema permits only sequence number, nanosecond timestamp, event type, cycle phase, operation kind, stage and result code. The existing public command reports remain separate. The private journal excludes addresses, transaction identifiers, amounts, arbitrary text and peer error bodies.

| Event | Meaning |
|---|---|
| 1 | Restored or upgraded a receiver |
| 2–5 | Configured principals, bound a registry, registered a route or set policy |
| 6–8 | Started a cycle, refreshed discovery or changed cycle phase |
| 9–12 | Issued a request, retried a skip, recovered a lease or cancelled a cycle |
| 13 | Wallet reply inconclusive, pending evidence |
| 14 | Command completed, with the terminal code below |

Administrative attempts returning false carry code 4. Denials at the controller guard never enter the journal. This diagnostic history begins on V2 installation or migration. No old events are reconstructed. V2 adopts the existing payment owner without changing its layout. A pending transfer still requires confirmation after KEEP.

## Recovery

`request(nonce, kind, index, side, amount, choice, value, recipient)` starts one controller operation when idle. Nonces increase strictly. Supply token side 0 or 1. Amount zero selects the full available source balance. Call `advance` for manual work. Only a controller may initiate or advance requests. The current command and terminal record retain the actor and override.

| Kind | Source and outcome |
|---|---|
| 1 | Withdraw a missed claim from pool credit |
| 2 | Convert from wallet through the registered route |
| 3 | Swap already deposited credit and request withdrawal |
| 4 | Transfer gross minus the ledger fee to the recipient |
| 5 | Sweep leftover staging to available pool credit |

Choice 0 requires the reference and delay even for an existing pool credit. The pool admission deadline cannot exceed the reference window. Choice 1 uses the supplied quote slippage in basis points. Choice 2 enforces an absolute minimum on the actual swap. An explicit fixed zero removes price protection. Both swap kinds require a 3,000 ppm route. A controller can withdraw available balances on a delisted route but cannot trade through it. Staging recovery still requires a pool that allows deposits.

Use `transfer_all(nonce, index, side, recipient)` to request kind 4 for the entire wallet sampled at preparation. This is available for registered tokens even if the pool is unavailable. Use `retry_skipped(id, nonce, choice, value)` to retry a logged conversion with fresh authorization. It takes one command at a time and retains the previous requested gross amount, with zero selecting all. It refuses already funded work, prior successes, superseded attempts for the same input token and overlapping commands. For failed work after funding, inspect staging and pool balances first. Use kind 5 for staging, kind 1 for credit or kind 3 to swap credit directly.

The active command records the original send before awaiting the ledger. An unanswered transfer stays at stage 2. `confirm_transfer(id, block)` treats an index as a hint and reads the exact authenticated ICRC-3 transfer including accounts, memo, fee and timestamp. The shared ledger adapter follows one precise archive delegation. A local fixture also supports a lookup on `advance`. A missing reply to approval can proceed only on a matching live grant. A missing pool submission reply is resolved against the original owner-scoped operation and its admission deadline. A stale helper cannot finish a successor's command. There is no administrative unlock that infers failure from elapsed time.

For unresolved pool funding or withdrawal, use `confirm_pool(id, pool_id, block)`. The receiver derives the leg from the retained command. The pool verifies its ledger receipt. A subsequent `advance()` still requires the exact settled operation before accounting for payment.

Previously an interrupted worker could be replaced only on the next regular step. A controller can now use `recover_worker(generation, phase, id, false)` after the 240-second lease expires. Copy all three identifiers from `status()`. This invalidates callbacks from the old helper and preserves the exact pending work and receipt requirements. Resume with `advance()`. To stop a cycle between commands use `recover_worker(generation, phase, 0, true)` with no live lease. It clears price samples and disables trading through a stale snapshot if discovery was interrupted. Past receipts and the claim schedule survive. A delayed reset cannot cancel a different run.

| Field | Values |
|---|---|
| Cycle phase | 0 idle, 1 claiming, 2 waiting, 3 converting to ICP, 4 converting to ICS, 5 transferring to governance, 6 refreshing the registry |
| Command stage | 1 preparing, 2 transfer or approval unresolved, 3 depositing, 4 trading, 5 withdrawing, 6 terminal |
| Terminal code | 0 success, 1 empty or amount too high, 2 restricted mode, 3 price guard, 4 refusal, 5 peer read failed, 6 dust, 7 capacity, 8 fee mismatch, 9 admission expired without a retained operation |

## Verification

Use CDK RSX 0.1.5, the pinned toolchain, Node 24, Java 21, the pinned TLC JAR and local PocketIC. Build the [pool](../../README.md), [fixture ledger](../../peers/ledger/README.md), [registry](../registry/README.md) and [catalog](../index/README.md) first. Use a fresh output directory for each run. Review the [plan](proof/verification.toml) and the [scenarios](test/) before running them.

```sh
# Run from rangeswap/services/fees with TLC_JAR and POCKET_IC_BIN exported.
export CARGO_TARGET_DIR="$(realpath ../../target)/fees/cargo"
export RANGESWAP_POOL_DIR="$(realpath -e ../../target/candidate9)"
export RANGESWAP_REGISTRY_DIR="$(realpath -e ../../target/registry/main9/build)"
export RANGESWAP_CATALOG_DIR="$(realpath -e ../../target/index/operators/build)"
npm ci --ignore-scripts --prefix ../../test
npm ci --ignore-scripts --prefix ../registry/test
npm ci --ignore-scripts --prefix test
cdk-rsx proof doctor
cdk-rsx proof check --design-only --out-dir ../../target/fees/local-design
cdk-rsx proof check --offline --out-dir ../../target/fees/local-run
cdk-rsx verify ../../target/fees/local-run/build/fees.manifest.json
```

Each scenario that uses a pool starts with a new market activated by the registry. The normal pool image has no fixture setup method. LP funding uses ICRC-2 deposits and a public position mint. The tests read the next ICRC-3 block before a fault, reject an unrelated earlier block and require the exact transfer or sweep receipt. Pool, registry and catalog directories are explicit. The scenarios check the prepared images, generated clients and installed module hashes. Each pool scenario records `FEE_RECEIVER_PEERS` with the image digests and whether the pool exports a fixture method. The market scenario also records the catalog digest.

[Protection](proof/Protection.tla) covers 270 states and five witnesses. [Receipt](proof/Receipt.tla) loads the IC rules and ICRC ledger and covers 22 states and four witnesses. [FeeRecovery](proof/FeeRecovery.tla) covers 63 states and five witnesses. The mutation checks require counterexamples for a scaled zero, reissuing after timeout, and reopening an unresolved payment after lease expiry. The installed scenarios exercise generated clients, independent ledger balances, pooled credit, stale price refusal, explicit retry, eligibility, retirement and a governance transfer with a lost reply. The standard KEEP check uses the same prepared image and recovers an unresolved transfer after restore. Native tests exercise lease takeover and stale callback rejection.

[OperatorReads](proof/OperatorReads.tla) covers 8,833 states and four witnesses with a two-entry ring and four events. The disclosure control catches a guest receiving one row. Native tests exercise the real 1,000-entry ring and the V1 owner conversion. [Operator tests](test/operator.mjs) exercise the zero-cycle ingress case, revocation between pages, rebinding and redaction. [Market tests](test/market.mjs) install the receiver, registry, catalog, pool and two ICRC ledger fixtures together. They fund the LP through public deposits, execute a trade and check the receiver's timed net withdrawal against the ledger. The catalog publishes the LP and counts a single trade across repeated ingestion and acknowledgements. Those reads and acknowledgements leave pool metadata and the receiver's receipt unchanged.

[RouteBudget](proof/RouteBudget.tla) checks 64 states and four witnesses for three identities competing for two slots. A deliberate partial import violates the invariant. Native tests cover 31 occupied slots plus two offers and a full 32-row refresh. [The overflow scenario](test/overflow.mjs) uses a live registry-created market and 31 disabled synthetic recovery addresses. A replacement pool triggers the lifetime limit. A real withdrawal from the retired market succeeds while trading is fenced. When the replacement retires, a complete smaller snapshot fits again.

Limits include 32 non-recycled routes, a ring of the latest 128 terminal records, one active command and 32 entries per log page. Bulk skipped-token retries require individual commands. Only registered token routes are supported. An unknown payment without accessible evidence can stall later actions. The registry and peer schemas are pinned to this workspace. The test ledgers have no independently certified tip, historical retention guarantee or external production validation. Pool capacity observed before funding can change before deposit. An interrupted or expired approval without conclusive evidence requires further investigation. The local runs cover finite histories. They do not establish unconditional implementation safety, liveness, production performance or external ledger compatibility.
