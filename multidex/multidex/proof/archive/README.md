# Archive handoff

This model checks the shipping part of [H-02](../../../MULTIDEX.md#96-proposed-rsx-acceptance-checks). The exchange sends a fill and its fee, numbered 100 and 101. An exit numbered 102 can enter the queue while the sender waits. The archive may have committed even when the exchange sees an error or no reply.

The proposed sender checks the season, epoch, segment and **end of the sent batch** before removing an acknowledged prefix. A full segment acknowledges only its stored rows. The successor checks its first predecessor link against the sealed segment. These checks strengthen the reference behavior in §9.2.

## What TLC checks

`ExactArchive` compares the archive and the queue independently with the original events. The sealed and active segments together must form a contiguous prefix. The exchange cursor cannot pass durable storage. The queue must contain the entire unacknowledged suffix, including any rows already stored whose reply was lost.

| Witness | Reachable outcome |
|---|---|
| `NeverRetried` | An error leaves row 100 stored. A retry stores 101 without repeating 100. |
| `NeverRecovered` | Both rows commit, the reply is lost and retry recovers the acknowledgement. |
| `NeverLostFull` | A lost capacity reply is recovered before sealing the one-row segment. |
| `NeverRoll` | All three rows drain across two segments in order. |
| `NeverOvershoot` | The sender refuses an acknowledgement for unsent row 102. |
| `NeverStale` | A response for an old epoch leaves the cursor unchanged. |
| `NeverOldDurable` | Even when both rows are already stored, the old reply cannot advance the cursor. |
| `NeverExactRoll` | Two rows exactly fit the first segment. A full response with zero added rows must seal it, retain the queue and allow row 102 to drain to its successor. |
| `NeverTrap` | An archive trap rolls back the proposed writes through `ICRules.Commit`. |

[GrowingQueue.cfg](GrowingQueue.cfg) deliberately accepts a response up to the current queue end. TLC finds the loss in four transitions. Send rows 100 and 101, capture 102, store only the sent rows, then accept an erroneous next sequence of 103. The queue empties and 102 exists in neither location.

[StaleAfterStore.cfg](StaleAfterStore.cfg) accepts a stale response if the peer already holds the data. [IgnoreFull.cfg](IgnoreFull.cfg) requires cursor advancement to seal an archive. Separate assertions check unchanged state on rejected replies and rotation at exact capacity. Comparing balances or sequence totals alone would miss both errors.

**Bounds.** One sender, one season, one in-flight request, at most two rows per batch and one rollover. The model uses symbolic predecessor identities and trusts matching in-range success responses. An old epoch and a one-row overshoot represent invalid replies. This checks safety and possible recovery. It excludes guaranteed progress, real certificates, deliberate shedding, replay of balances and implementation behavior.
