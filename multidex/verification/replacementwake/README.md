# Retain the existing wake for untimed replacements

The [v12 replacement model](../replacementic/Replacement.tla) checks the IC commit boundary, including Rechain refusal, failed application and loss of a reply. The [disconnect model](../disconnect/Disconnect.tla) checks maker renewal and expiry. This [Z3 check](check.py) isolates the timing argument between them. It concerns a single order update after due expiry work and the stage barrier, with a working Reactor registration and an empty stage queue. The [dispatch guard](../../exchange/src/venue/mod.rs) keeps the Reactor notification whenever the request has a deadline or any stage is waiting.

## Why an earlier alarm is safe

Represent a missing deadline by one more than the maximum u64 value. Rust uses zero and filters it out before computing the minimum. The symbol `before` is the minimum over the original parent, all other timed tickets, the owner's lease and unaffected clocks. An existing scheduled wake can already be earlier than this minimum.

* Cancelling the parent removes its deadline. Matching can retire other orders. Every surviving ticket keeps its existing deadline. An untimed successor contributes no new deadline. A business refusal leaves no successor.
* Under a nondecreasing IC clock, renewal adds the same duration to a later or equal start. A disarmed maker stays disarmed. Overflow prevents commit. A trap leaves the original image, including the parent's deadline.
* Consequently the earlier scheduled wake covers the new minimum too. On delivery [the Reactor driver](../../exchange/src/venue/timer.rs) reads the live [wake time](../../exchange/src/venue/release.rs). Even if another account is due, [the maker reducer](../../exchange/src/maker/mod.rs) recomputes the due mask from the current cutoffs. The old cutoff cannot fire a renewed lease. Delivery at the renewed cutoff is due.
* A timed successor can shorten the minimum. A previously idle book can gain a first deadline. Keep the notification path for timed replacements.

For example, the [native regression](../../exchange/src/venue/timer.rs) arms a five-second lease at time one. Alice replaces a timed order with an untimed order at time three. Delivery at four reads the renewed cutoff of eight and preserves the reservation. A new timed replacement can preempt this wake.

## Check locally

From the repository root, with Z3 available on PATH, run the following command.

```sh
python3 -B verification/replacementwake/check.py --check
```

The current check includes separate committed cancellation witnesses for an overly high limit (24), an overly low limit (25) and a crossing price outside the mark band (26). These business refusals all leave the cancelled parent closed.

Each of twelve obligations requires an unsatisfiable violation, a satisfiable boundary witness and a satisfiable fault control. The [summary](summary.json) binds the solver version, exact formulas, reviewed Rust sources and two TLA+ inputs. Use `--write` after reviewing changed inputs.

The arithmetic abstracts a complete book by minima. It assumes no new timed ticket other than the approved successor, no clock regression and an existing wake covering all finite obligations. It cannot certify delivery, a parked driver after an earlier journal failure, timer scheduling across arbitrary other actions or correspondence between the Rust and SMT terms. An upgrade reattaches the driver from persisted deadlines. This calculation makes no delivery guarantee during dispatch pause.
