# Withdrawing after voting runs late

The installed [test](check.mjs) used the ordinary journey release and original generated client, four buyers, separate local ICP and CIV ledgers and a real simulated sale. It jumped the local clock straight to the last unlock with no intermediate timer wakes. The first governance wake decided one proposal. Two stayed open past their deadlines and a third was still building its voting roll.

All three delayed proposers received a refusal on their first withdrawal. No ledger funds moved and no payment was created. Anyone authenticated could finish the expired decisions. The two completed rolls used `finalize`. The unbuilt roll used `continue_roll`. That call reported a timeout, yet the cancellation was committed. Rereading the proposal showed `Cancelled` and released the hold. A client should display the refreshed state after this result.

The four outcomes were rejection, adoption, rejection and cancellation. The two rejected proposers each paid one CIV in gross fees. Each of four members then withdrew their entire remaining stake. The local ledger had six distinct receipt blocks and all staking accounts ended empty. Retrying each exit returned the original execution. The fee proposal was still subject to the timelock after all four members left. It executed once at the permitted time and a second call failed. Council and Funds finished with no outstanding reservations.

See the [SDK receipt](../../target/civic-migration/stale-exit/trial.MItFBXfi/test.json) and [observations](../../target/civic-migration/stale-exit/trial.MItFBXfi/test.log). This test checks a specific interruption and recovery on the existing release. It cannot verify the proposed split, partial exit, mint or automatic payout.

## Reproduce in the original prepared Civic workspace

```sh
dir=target/civic-migration/stale-exit
sha256sum --quiet --check "$dir/trial.MItFBXfi/inputs.sha256"
sha256sum --quiet --check "$dir/trial.MItFBXfi/outputs.sha256"
bash design/stale-exit/run.sh
```

The runner uses CDK RSX 0.1.5, the existing journey release, local fixtures and PocketIC. Each run creates a fresh directory.
