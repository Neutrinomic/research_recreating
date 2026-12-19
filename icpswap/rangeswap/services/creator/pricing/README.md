# Verify token decimals before launching a pool

Use [this headless creator client](client.mjs) for J15 and J16. It checks the wallet's display units against both selected ledgers. The [existing indexed client](../growth/README.md) accepts decimals supplied by the application. Its journal format and the registry methods are unchanged. Reopen any existing request by its original ID. Make a fresh review for a new request.

Pair this client with the [local SQLite journal and recovery client](../recovery/README.md) to reopen a reviewed request or locate a pending manager transfer without knowing its block.

## A reversed price

The creator wants one unit of token 1 to buy 0.25 units of token 0. Both ledgers report eight decimals. The registry sorts token 0 first. Its initial price is four token 1 atoms per token 0 atom, with a square root of `2 × 2^96` in Q96.

The [older authorization exercise](../../journeys13/wallet/README.md) used an illustrative six decimals for token 0. It displayed 25 in the same orientation and produced exactly the same Q96. The raw Wire price alone could not show that the displayed ratio was off by a factor of 100. The guarded client rejected both funding routes. After the application reloaded the correct decimals and the creator reviewed 0.25, the Q96 in ICRC-21 consent matched the update and the resulting pool.

## Connect

Use the [creator options](../README.md#connect), the approved registry's generated `registryWire` and the authenticated `ledger(id, owner)` factory. This factory must expose `icrc1_decimals()` for both token principals, including when a token doubles as the manager ledger. Retain the manager ledger methods. Use an independently verified mapping of ledger IDs and the current network. Supply a durable shared journal. Avoid reusing a client after an owner, network or pair change.

```js
import {creatorClient} from './pricing/client.mjs';

const creator = creatorClient({...options, registryWire, ledger});
const review = await creator.review({action: 'fund', via: 'pull', expires});
// Display the exact pair, units, orientation, initial price, amount and fees.
// Only confirm the original review after the user approves those terms.
```

- A `ledger-required` result is a funding instruction. Handle it in the wallet with separate approval and request a new review. A registry confirmation needs a `review` result.
- Funding, issuance and creation each check both decimals before showing the plan, during confirmation and after saving the journal entry. The adapter uses the existing time validation callback at those boundaries. A slow metadata read consumes the deadline. The wallet session is checked again after the reads. A mismatched or invalid response requires a fresh review. Never silently adjust the price.
- Each review has its own session. An earlier review cannot switch validation rules or become current again. A failure before submission discards only the matching newly inserted entry. A verified empty registry refusal can also clear the entry after the prompt has closed. A malformed response keeps it held. A lost submission reply leaves the entry intact. Use `resume(id)` and the original receipt to recover. A new review invalidates a prior prompt. The application must call `invalidate()` when the session changes.
- A return, manager withdrawal or reconciliation requires no pair decimal reads. Ordinary ledger fee checks, approval, capacity and receipt rules still apply. If the manager is also a pair token, its payment functions must be available to pay a withdrawal.

## Evidence and limits

The [finite model](proof/Scale.tla) explored 120 states and reached six witnesses. It detected a missing check at each of the three boundaries, skipping the quote side and preventing exits during a metadata outage. A [separate prompt model](proof/Session.tla) explored 37 states. It reached five witnesses and detected five deliberate faults around publishing, sending and releasing an entry. The [full RSX report](target/release/report.json) records 17 checks without skips. The [29 Node tests](client.test.mjs) cover expiry, the two client implementations, races and retained journals. In the [local installation](target/release/activation.json), the wallet also rejected an injected change after saving, recovered the original three-atom price when the current price was five, verified a withdrawal after a lost reply and activated the corrected pool. Two independent installations gave identical RSX reports.

The [overlapping prompts test](target/release/overlap.json) delayed two actual V4 replies. When the registry repriced between confirmation and issuance, it returned a definite refusal for request 2. A new withdrawal prompt could reuse that number after the refusal arrived. The next issuance succeeded, and its reply also arrived late. Its entry stayed in the journal and a reconnected client resumed it by ID. The owner returned the right for three atoms and withdrew the eight-atom manager balance, receiving six once after fees. Both registry paths were tested with components in Node. The installed overlap case used V4.

From this directory use the [local prerequisites](../../../README.md#run-the-local-pool), including the exact generated Wire modules and installed locked Node packages. Review [the plan](proof/verification.toml), [test](client.test.mjs) and [scenario](scenario.mjs) first. Use fresh output names.

```sh
sha256sum --check proof/dependencies.sha256
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --offline --out-dir target/new-design
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir target/new-run
```

This is client-side validation. A caller using another client can still submit a raw initial price. The reads rely on the caller's authenticated adapters and can become stale. They do not prove a fair market price, bind a future ledger upgrade or provide a single atomic snapshot of both ledgers. The model assumes a correct clock, journal and session binding. The installed tests used the V4 registry, unseeded build 13 pool, disposable ledgers and an in-memory journal.
