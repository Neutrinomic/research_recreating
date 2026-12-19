# Cash and return capacity for debt-free pools

This is a proposed extension to the [exchange journal](../../exchange/src/history.rs). The local order recovery build has no pool owner or funded pools. This analysis supplements the two-customer [ICP model](../poolfunding/README.md). It checks integer bounds for arbitrary quantities under the stated constraints. It does not establish that the current Rust gate reserves a pool exit.

## One reserved return per funded pool

Write R for journal entries left before a commit, N for the number of pools with a positive cash balance and P for the existing obligations outside the pool system. The model uses up to 16 owners with [64 pools each](../poolreference/README.md). The journal has 65,536 entries with an ordinary cutoff at 1,024 remaining. Require R ≥ N + P at every committed prefix.

| Action | Admission test | Effect on N |
|---|---|---|
| First transfer into an empty pool | R − N ≥ 1,026 | Add one |
| Create an empty pool, top up a funded pool or return part | R − N ≥ 1,025 | Unchanged |
| Full return of a positive pool balance to the wallet | Uses the existing reservation even at R = N | Subtract one |
| Other ordinary write | R − N ≥ 1,025 | Unchanged |
| Protected existing work | The prior policy must have room for the write and its post-state obligations using R − N | Unchanged |
| Replay of a retained success | Read the exact result before checking room | Unchanged, no new record |

A full return consumes one record and extinguishes exactly one right. The available budget R − N stays the same, even for the final atom. A partial return needs spare space. When all 1,024 possible pools are funded, 2,048 remaining entries stop ordinary work. The original 1,024 can still service protected work. A user who can bring money back to the wallet may still lack space for a new ledger payout.

The protected-write calculation is conditional on the previous subsystem budgeting its own work correctly. For example, an unposted payout may need a callback and additional history pages. The solver does not derive P from concrete transfers, leases or order statuses. The implementation must deduct N before **every** writer's capacity test, keep the count in the same commit, and check it against stored balances on upgrade. Receipt indexes must also admit those exits without allocating an ordinary slot.

## Cash bound

Only free wallet cash may enter a pool. Funding less than 10,000,000 ckUSDC atoms must use all remaining free cash. Any positive free pool balance may return to its owner's wallet. A transfer changes no fee, order hold, withdrawal lock, peer balance or total liability.

The arithmetic assumes that all ckUSDC comes from at most 48 lifetime receipt rows, each worth at most 10²⁵ atoms. A total of 4.8 × 10²⁶ atoms then fits below the wallet trading bound of 10²⁸ and the u128 ceiling. Pool funding cannot create more headroom for incoming credit. This assumption must be replaced if deposit rows recycle, a new inflow is admitted, borrowing starts or the cap changes. Pool refunds must always be possible from the stored aggregate.

## Repeat the checks

Run `python3 -B verification/poolbounds/check.py --check` with Z3 available. Each of the [nine checks](summary.json) requires an unsatisfiable violation, a satisfiable boundary example and a satisfiable deliberate error. The runner reads the current Rust parameters and checks its own digest and the four input files. Approving new values requires a separate review.
