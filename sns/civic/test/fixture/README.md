# Civic upgrade target

This is a disposable CDK RSX 0.1.5 counter used to check governance-controlled upgrades with a real predecessor and successor. The baseline exposes a count, a controller-only increment and an observation of the dispatch pause. The candidate adds the query `release_marker()` returning 2. Both versions use the same stored counter.

From Civic's root, run `npm ci --ignore-scripts --prefix test`, set `POCKET_IC_BIN` to an absolute PocketIC executable and run `test/fixture/build.sh`. On this NixOS host, set `POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib` for the server's libunwind dependency. Without `POCKET_IC_BIN` the script stops after preflight.

The script builds both images in one temporary source directory. It archives the source in each version's artifacts and runs `cdk-rsx verify` while the matching source snapshot still exists. Rebuild before running a new rehearsal if inputs or SDK versions change. The installed scenarios use the prepared images under `target/fixture/{baseline,candidate}`.

The direct KEEP rehearsal populates the count to 143, checks the controller-only dispatch switch, resumes manually, pauses again and attempts an invalid upgrade. It verifies the old count and pause survived rejection. A successful KEEP must run the old pre-upgrade hook, resume dispatch automatically, preserve the count for the original client, expose the marker and allow a fresh write to 145. The Civic scenario exercises separate governance and root authorization.

The CIV index fixture and its Candid contract are from the local DFINITY IC
tree at 49a94778d9aff90139cadc4f9c14b98b2aae42a4. The gzip SHA-256 is
ae8c1887d0bfdb3d0e162c163941bc8dda0bd5c5223da1a726b7795c1c0b35a2.
This is the default (64-bit) ic-icrc1-index-ng Wasm. Keep it paired with the
approved CIV ledger including its ICRC-3 archive. Check the controller,
module digest and both ledger links independently. A Cargo fallback archive
built without IC_ICRC1_ARCHIVE_WASM_PATH failed the upstream archive test.
