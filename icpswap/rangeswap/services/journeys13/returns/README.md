# J5 and J22 staged returns

Run from the `rangeswap` directory in the prepared workspace.

```bash
bash services/journeys13/returns/recheck.sh
```

The check uses Node 24, cdk-rsx 0.1.5, the local PocketIC executable and libraries, and the installed dependencies in `test` and `services/registry/test`. Keep both verified artifact directories at their original paths under `target/candidate13` and `target/reg13-strict/final/build`. The fixture ledger under `target/ledger` and the cached DFINITY 2026-03-09 ledger, DID and checksum list under `target/official` are also required. The script runs offline on fresh PocketIC installations. It prints a new directory under this suite's `target` for JSON reports and logs, verifies five RSX reports and compares normalized results with `evidence.json`. Normalization omits run-specific paths and tick counts. The replacement scenario hash covers its generated import. The driver, activation adapter, dependencies, lockfiles and checks are pinned separately in `inputs.sha256`.

## Coverage

- Recovery and ICRC-21 consent replay byte-identical copies of the existing assertions. The release image omits fixture configuration, so the copied scenarios resolve their setup import to `activation.mjs`, which uses ordinary activation with a simulated registry principal. The adapter checks the pinned PocketIC allocation order to retain the original 2 and 3 atom fees.
- Retirement and wallet use their original scripts, also with a simulated registry principal. Coverage includes denied access, pause, revoked trust, rate limits, exact replay, stale reviews, refused and unknown transfers, held credits and late arrivals. Recovery and wallet also verify receipts directly and through an archive on the locally installed DFINITY ledger.
- Replacement installs the actual V4 registry and two candidate13 pools. The same key points to the new pool while the old creation remains discoverable. The old pool has a creditor and its own foreign trust list. Both IDs receive late transfers on both pair ledgers and the foreign fixture. The fresh ID requires its own trust decision.
- For each asset, each pool loses a reply after payment. Six independent ICRC-3 receipts verify the exact staging source, default-account recipient, memo, fee and net. Matching requests on distinct pools reject one another's blocks. Reconciliation and replay leave the ledger height unchanged. Checks cover fee burns, vault balances, another owner's staging and credit, recovery obligations, and dust remaining staged. The retired ID stays uncleared.

These runs cover the pinned local builds and fixture policies. Production ledger configurations, upgrade continuity, capacity and permission to decommission an old ID require separate evidence.
