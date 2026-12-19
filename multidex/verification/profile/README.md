# Private profiles on local ICP

[ProfileSafety](Profile.tla) checks the boundary between the [D-03 profile journey](../../MULTIDEX.md#private-profile-and-market-preferences) and custody. A visitor can personalize the desk without taking an account seat or changing a balance. Only a confirmed incoming credit protects a profile from expiry and eviction. Withdrawing all funds leaves that protection intact.

The reference rules come from `src/backend/mixins/UserAccount.mo`, `src/backend/lib/PreReg.mo` and the upkeep configuration in `src/backend/main.mo` of public-multidex. The custody design adds a revision check for edits, makes expired drafts invisible before upkeep runs and uses posted receipts for permanent eligibility.

## Scenarios and bounds

| Scenario | Checked outcome |
|---|---|
| First open and login | A nonempty local selection seeds a new profile or one with empty settings. A populated account wins. A plain touch advances the global activity sequence without replacing the revision shown to the customer. |
| Name and preferences | Five regenerations succeed. Losing a reply cannot spend a second change with the old revision. A sixth change fails. A new accepted edit gets the next global revision, even after eviction. |
| Scope | A different principal cannot use Alice's revision. Anonymous requests cannot open a profile. Private reads depend on the caller. An equal display name does not merge Alice and Cy. |
| Market strings | Eight recent strings and a last selection of 32 Unicode scalar values each fit. A ninth entry or a 33-scalar string fails with no change. The three-entry desk fallback is a separate example. |
| Capacity | Three principals compete for two temporary slots. This scales down the 10,000-owner cap. At equal timestamps, a second open moves Alice behind Bo in the eviction queue. Eviction removes name and preferences together. |
| Idle time | At 604,799 seconds the draft is live. At 604,800 a read hides the expired row and a stale edit fails. An open creates a fresh revision. Upkeep removes one eligible oldest draft per pass. A full pass blocks another for two seconds, even if a draft is already due. |
| Funding | A prepared pull or push can take a seat without promoting a draft. An unproved or duplicate receipt cannot credit. Confirmed pull, prepared push and direct credit preserve a live draft. An expired draft is dropped and a credit alone never creates a profile. A customer can first open after a full withdrawal. |
| Atomicity | Trapped edits and trapped or busy credit postings leave the previous image intact. Profile edits leave the financial projection and journal unchanged. Every committed monetary transition replays from the initial financial projection. |

The [exchange reducer](../../exchange/src/profile/reducer.rs) implements activity ordering, eligibility and revision checks. The [Reactor driver](../../exchange/src/profile/timer.rs) schedules cleanup at the next deadline. The model scales the exchange batch of 32 down to one and retains the two-second delay. The original periodic sweep in public-multidex used a 60-second interval and a batch of 1,000.

The IC target uses `ICClock` for one canister, `ICQuery` for ordinary private snapshots, `ICIngress` for profile updates and lost responses, and `ICRules.Commit` for turn rollback. Internal upkeep and monetary operations have no user envelope in the model. `Rechain.Transition` models local Store writes. `Rechain.Dispatch` models one recorded financial turn that also protects the profile on credit. Replay checks only the financial projection because the journal omits cosmetic edits. Protection records the fact of prior credit, independent of the current balance or seat.

## Reactor notifications and cleanup

The model follows `Lease::changed`, scheduler refresh and the profile maintenance driver. It distinguishes the retained queue deadline, a cached alarm and a pending immediate refresh. A deadline is the later of the oldest draft's expiry and the persisted batch limit. `ProfileSafety` requires either a pending refresh or an alarm no later than every live queue deadline. It checks each immediate notification separately from the result of scheduling.

| Event | Required behavior |
|---|---|
| First temporary card | Notify the driver once so a refresh will publish its deadline. |
| Touch with an unchanged or later deadline | Leave the earlier alarm in place and send no immediate notification. |
| Edit with an earlier deadline | Notify the driver. This comparator case is checked independently. A monotonic clock and fixed grace period keep ordinary renewals from moving deadlines earlier. |
| Credit | Send no immediate notification. A promotion can remove only the credited draft. A cached alarm may now point to an empty queue. |
| Alarm delivery | Recompute the real deadline before sweeping. Clear the alarm for an empty queue. Retain a renewed card and publish its new deadline if the original alarm arrived early. |
| Rebind | Recompute from the retained queue and batch delay. Discard the old cached alarm. |

For example, a card opened at second zero has its first alarm at 604,800. Renewal at second one leaves that alarm in place. At 604,800 the driver reads the current queue and schedules 604,801 without sweeping. At 604,801 the card can be removed. The sequence uses one edit-triggered notification in total. The model counts calls to the lease, independent of how the runtime coalesces timer messages.

[AlarmProgress](Progress.cfg) checks that the finite alarm scenarios drain after writes stop. It assumes weak fairness of `Drive`, which advances the clock to the published alarm, refreshes the queue and serves due work. The `stall` control prevents that delivery step. TLC finds a stuttering trace where a due draft remains queued. The model abstracts the local scheduler directly. The SDK's peer-stream frame protocol does not participate in this driver.

## Reproduce locally

From the repository root, use the matching `cdk-rsx-cli 0.1.5` and pinned TLA+ tools 1.7.4 JAR. The evidence directory must be new.

```sh
export TLC_JAR="$(realpath multidex/target/tools/tla2tools.jar)"
python3 verification/profile/check.py /tmp/mdx-profile-evidence --check
```

The [runner](check.py) invokes `cdk-rsx model check --target ic` with [Profile.cfg](Profile.cfg) and [Progress.cfg](Progress.cfg). It checks pinned source hashes, module loading, a drained safety search, reachable witness traces and noninitial counterexamples for every deliberate fault. The [reviewed summary](summary.json) records 215 distinct states in each check, 45 reachable witnesses, 33 safety fault detections and one progress fault detection. In the evidence directory, inspect `none/NeverServer.log` and `clobber/Safety.log` for fallback precedence, `none/NeverRetouch.log` and `lru/Safety.log` for eviction order, or `none/NeverExpiredCredit.log` and `resurrect/Safety.log` for promotion at expiry.

For scheduling evidence, compare `none/NeverLater.log` and `lateWake/Safety.log` for an unnecessary renewal wake, `none/NeverRepublished.log` and `premature/Safety.log` for stale delivery, or `none/NeverRebound.log` and `cached/Safety.log` for rebind. The temporal proof log is `progress/Safety.log` and its negative control is `stall/Safety.log`.

## Limits

The finite paths explore selected orderings, one customer receiving one unit, one receipt and three principals plus an anonymous caller. The model assumes correct caller authentication, valid transfer evidence at the posting boundary, a monotonic clock and an intact record of earlier credits. It represents strings by scalar counts and generated names by opaque draw identifiers. It omits wire decoding, entropy quality, UI rendering, multiple concurrent deposits, counter exhaustion, KEEP migration and response certification. A bounded pass cannot prove Rust correspondence, authorization of a real principal, timer delivery, a throughput bound or eventual service under churn. Ledger correctness and installed-image tests require separate evidence.
