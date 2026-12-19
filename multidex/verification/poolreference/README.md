# How the original MULTI/DEX funds a margin pool

[The ownership and isolation contract](../../MULTIDEX.md#6-margin-pools-and-liquidation) and [the interrupted funding journeys](../../MULTIDEX.md#26-journey-acceptance-checks-for-rsx) depend on three distinct updates. The original actor creates a pool, transfers cash to it, then considers an order. An entry refusal leaves the transfer in place. Sending the same transfer again moves money again.

These are offline observations of the original service at `087d668bfece20ccdc0646e284c55848b8d407ec`. The [Motoko replay](replay.py) checks 101 snapshots in 14 scenarios and 23 deliberate errors. The [form replay](client/README.md) runs the original JavaScript against local test actors in nine scenarios with five comparison edits. They supply examples for J-05, J-14 and M-01. Acceptance in the ledger-backed RSX exchange still requires implementation and installed tests.

## Start with the customer's cash

Alice begins with 250 ICPUSD and creates a cross pool called Markets. A 50 ICPUSD top-up gives her 200 in the wallet and 50 in the pool. The original client asks to buy 1 SOL at a mark of 100 with 5% slippage.

| Observation | Result | What the RSX desk needs to preserve |
|---|---|---|
| The actor refuses the entry | With a stale SOL mark the Motoko actor leaves the pool's entire 50 available. No stage or debt exists. In a separate client test a scripted refusal leaves the cache showing 250 and 0 until refresh. | Reconcile the original wallet, pool and order before offering withdrawal or a corrected entry. |
| A reply goes missing | The client stops if the funding reply disappears. The actor accepts two identical 50 transfers in sequence, leaving 150 in the wallet and 100 in the pool. Two identical 50 withdrawals also both act. | Give each authorized movement its own durable request key. Read its outcome before requesting any further transfer. |
| A different account signs in | The form can request entry from Bo against Alice's pool. The actor refuses foreign entry, funding, withdrawal and cancellation. | Bind each decision to the account and session generation. Stop the sequence on a change, including a switch away and back. |
| The market changes during funding | The form can submit 1 BTC in place of 1 SOL. In an independent actor test with both marks at 100 the BTC request can stage and hold all 50. Neither test assumes the order fills. | Reconfirm the original asset, size, side and price protection after any context change. |
| Pool creation succeeds but the refresh omits the new ID | If Alice has an older pool, the form can fund it instead. With no cached pool the form stops. | Require the exact returned ID and owner before funding. A missing row is inconclusive. |
| Alice explicitly corrects the order | After refreshing the mark, the actor stages 0.5 SOL against the same 50. No loan is taken at admission. In the client test a manual retry after refresh sends no second top-up. | Show the held balance and distinguish staged quantity from a filled position. |

The two harnesses run independently. The matching starting balances and order arguments allow comparison across their observations. The mock actor uses IDs 7 and 3. The Motoko registry starts at 1.

## Read the actor evidence

[The recorded rows](replay.json) use E8 integers, including eight decimal places for the original ICPUSD quote. Pool movement `1+5000000000` means 50 funded into pool 1. A minus sign means a return to the wallet. The transfer list, visible order count and first visible ID and size belong to the current caller. Wallet and pool balances, inventory and debt are internal test observations. Mode 1 means isolated and 2 means cross. The positions counter counts stored rows, including zero-size provisional entries. Each group starts with a fresh actor fixture.

| Group | Boundary checked |
|---|---|
| `names`, `registry` | 64 Unicode characters fit. 65 fail. The actor accepts an empty name and internal punctuation. It rejects leading formula characters and C0, DEL or C1 controls. The 65th pool fails for Alice. Bo still creates his first. |
| `season` | The play registry freezes Alice's pool principal, detaches her old ID and gives Bo the next ID. The reset slice runs on an empty pool only. A production reporting boundary must preserve custody balances. |
| `cash` | A 231 reservation leaves 19 of 250 free. The first 10 can enter. With 9 left, even one atom below 9 fails the minimum. The full 9 qualifies. A season seal blocks creation and funding while allowing a one-atom exit and the remainder. |
| `repeated`, `form`, `context`, `topup` | Duplicate movement, stale quote, different caller and market, leverage refusal, dust refusal, corrected entry, the three-second cancellation boundary and a single full exit. |
| `isolated`, `existing` | A 0.1 BTC bid at 100 holds 10.01 including the maximum buyer fee. ETH is refused while the BTC bid is staged or resting, and separately with nonzero BTC exposure. A foreign caller sees no orders. The staged ID can cancel the resting successor. ETH can enter once the BTC order is gone and exposure is zero. |
| `cross`, `capacity` | A cross pool can stage both BTC and ETH. A second pool retains its own free balance. One owner shares the 32-stage limit across both pools. Cancelling one opens exactly one slot. |
| `debt`, `basket` | With 150 quote and 100 debt, withdrawing 25 leaves health exactly 1.25. One atom more fails. A new top-up leaves that debt unchanged. A BTC loan with its mark one nanosecond past five minutes blocks withdrawal and ETH entry. Withdrawal succeeds at exactly five minutes. |

## Reproduce locally

Use a local Git checkout of the original commit, Python 3.10 or later, Node.js 24 and the cached Motoko compiler 1.9.0 with core 2.5.0. From the workspace root run

```sh
python3 -B verification/poolreference/replay.py --check > /dev/null
node verification/poolreference/client/replay.mjs --check
```

The default checkout is `/tmp/public-multidex`. For another path use `--upstream PATH` for Python and `MULTIDEX_UPSTREAM=PATH` for Node. Set `MOC` and `MOTOKO_CORE` to override the cached compiler and core source directory. Both runners read Git objects with lazy fetching disabled. Each prints its observations without `--check`.

The [fixture](fixture.mo.in) compiles nine unchanged Motoko modules with the actor line ranges listed in the JSON. Actor qualifiers and initialization calls are removed for synchronous interpretation. The replay compares each row with [independent expected values](scenarios.py), then runs each edited program through the targeted observation. A control must keep all preceding snapshots in that group unchanged and produce the specified different value. A crash or missing row fails. The record pins the source blobs, compiler version, core package digest, fixture, runner, expected cases, assembled program and output.

Time and known test identities are supplied locally. Sealing is a flag. The order cap and level checks for ordinary resting orders and the price band are treated as permissive. No price fetch is in progress. Order revalidation, notification, shield handling, dust coalescing and automatic deleveraging are outside this fixture. The resting successor is created directly through the original OrderBook module. A separate test seeds exposure, and the two debt fixtures call BorrowEngine directly. The replay exercises admission, reservation, queries and cancellation. Matching, financing at fill, liquidation, archive continuity, upgrades, ledger transfers and real identity verification require separate evidence.
