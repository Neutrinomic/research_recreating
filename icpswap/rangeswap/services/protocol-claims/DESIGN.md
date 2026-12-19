# Protocol fee credits on a registered pool

The source [amount view](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L3276) combines inventory, realized protocol fees and the receiver. Its [claim log](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L3611) shows both gross amounts at the collection time in seconds. These are the two J19 reads in scope. Receiver conversions, treasury payments and LP claims have separate accounting.

## Reading a pool

Before C15, a controller could see a protocol collection event with a timestamp. A receiver could see available and reserved funds. Neither observation established how much a past collection credited. Even the current counters reset on collection.

After C15, anyone can read `token_amount_state()` in one pool query. The two ordered inventory balances include the two realized but uncollected amounts. A pinned receiver identifies the beneficiary. This is book inventory. For custody reconciliation, compare the ledger's actual vault with inventory plus all other liabilities. A fee hold can leave money reserved while the previous credit is still in the claim log.

Use `claim_log(null, limit)` to start at the oldest indexed credit. Choose 1 through 16 rows. A continuation binds the pool, creation, unindexed prefix length, exclusive last sequence and inclusive initial high. At most 16 lookups are needed per page. An append during review belongs to the next scan. Dates can tie after retirement. Sequence numbers establish the order. The server validates bounds and identity. The [reader](client.mjs) also requires its own previous continuation and verifies that the page is dense. An ordinary query assumes an authentic response. A cursor confers no authority.

## Financial transition

The LP realization rule still takes one fifth of gross earned fees per asset, rounded down, on realization. Anyone can trigger collection. Only the receiver fixed by policy may benefit. Enforce the existing receiver exit permission, nonempty amount pair, capacity, inventory and remaining exit attempts. Keep the seven-day cooldown unless retired. Reject zero as a live timestamp because zero is the stored sentinel for no prior collection. Preserve earlier action encodings and reducer semantics on replay.

For each asset, move exactly the realized counter out of inventory into receiver credit and clear the counter. In the same synchronous commit append the pair of pre-discharge counters and the timestamp. A refusal, trap or immediate repeated call adds nothing. No transfer, owner request number, settlement row, private export ordinal or worker task is created. Each successful collection consumes one existing Rechain record and requires positive earnings since the preceding collection. Each stored amount pair and time occupies 24 payload bytes before index and allocator costs. The 4,524,288-record ceiling bounds the dense 32-bit sequence. The cumulative total fits 128 bits. The reader uses BigInt.

## Existing work and history

C15 supports a C14 root with V3 book memory and adds a V4 book and root. Keep the original account, request, position, receipt, pending, transaction and worker handles. Keep both Takt workflows, the shared Reactor and Rechain chain 0. Do not recalculate reserves or update the private transaction export checkpoint. A later same-version restore leaves the index intact.

A C14 record stores the receiver and timestamp but omits amounts. For at most 256 records entirely local to the pool, reconstruct the projection from genesis during synchronous restore, in batches of eight. Validate the original domain, canonical payloads, parent links, record counts, tip, realized counters, inventory, receiver account and last collection. A mismatch fails installation. Move only the reconstructed index into the live book. Replaying a historical transfer never authorizes a second ledger call.

Above that limit, or if an older segment is outside local history, avoid an unbounded install. Save the cut height and prior collection time, then index new credits from sequence one. `unindexed_records` counts *all* earlier Rechain actions. It is not a count of lost credits. The wallet reports partial coverage even if the visible list is empty. The private replay tool separately verifies the chain from genesis in these local fixtures. It requires the complete original pages, trusted local certificates, observation times and matching observations. It caps the run at 262,144 records and 256 MiB per capture. It cannot reconstruct an unavailable archive or import rows into the canister. A replay sequence counts all claims since genesis. Public sequence one begins after the marked record height. In the 257-record test, public sequence one equals replay sequence three. Use one view or the other for totals. Adding them would count the suffix twice.

The 256-record threshold bounds restore work for this local candidate. It is a provisional implementation limit, not a measured safe installation budget. The registered transition also requires approval, a reviewed predecessor edge, an uninterrupted deployment history and governance confirmation. The previous registry must refuse an unknown transition. A failed downgrade must preserve the newer pool and its dispatch pause until an explicit resume.

## Checking the agreement

Use [the bounded model](proof/README.md) for collection authorization, atomic credit, refusals, retirement, retry, paging and historical coverage. Check the [integer constraints](arithmetic.py) separately. Compare the [installed fixture](fixture.mjs) with the actual Q128 growth, LP payouts, protocol counter changes, ledger balances and [certified native replay](history.py). Include ordinary and retired collections, both one-sided cases, a populated maximum page, a frozen scan, a reserved receiver withdrawal, both sides of the migration threshold, a prior C13 installation and rollback. These tests assume trusted local release inputs and PocketIC. They cannot establish production readiness.
