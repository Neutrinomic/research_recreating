# Recovering a lost registration reply

This local PocketIC regression exercises branch 5 at depth 4 in
`verification/rotation14/proof/Rotation.tla`. The reviewed registry fixture
activates a real C9 pool and upgrades that canister through U910, U911,
U91112, U9111213 and U911121314. It confirms each intermediate registration.
The installed V4 registry refuses the last registration. Its V5 successor
then runs the checks below against that same pool.

1. Two simultaneous `record_pool_upgrade` attempts return conflict. The two
   replicated `registry_status` reads advance the pool version from 218 to
   220. The previous registration, missing active profile and revision 21
   remain unchanged.
2. With both conflicts confirmed, the test submits one call and discards
   the ingress ticket. It never requests that call's result. Fresh V4 and V5
   clients check the original creation, exact new hash, active profile and
   revision 22. The pool version reaches 221, accounting for one status read.
3. Only after both readers confirm success, each sends negative controls
   with revisions 21 and 22. All four conflict. The module, controllers,
   pool version, balances, ledger block counts and retained LP rows agree
   with the state before those controls. No extra deployment took place.
4. The C13 and C14 pool clients exercise the retained position, retirement
   and paid exit. Each ledger adds one block. The LP receives 2,996 and
   2,997 net, with gross amounts of 2,999 and respective fees of 3 and 2.
   The retired creation remains discoverable and its active profile clears.

## Reproduce

From this directory, check the retained report in `target/current/` and
compare its regenerated summary with `evidence.json`.

```sh
python3 -I -B run.py | cmp evidence.json -
```

For an independent replay use an unused label.

```sh
python3 -I -B run.py replay --run
python3 -I -B run.py replay
```

The runner checks the installed tools and dependencies, all eight manifest
pins, the corresponding Wasm and generated clients, and the fixture hashes
recorded by V5. It uses existing local packages and writes logs and reports
under `target/<label>/`. The test simulates client-side loss by intentionally
discarding the ticket. It exercises no live network or external wallet.
