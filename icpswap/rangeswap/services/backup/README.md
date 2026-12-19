# Private continuity copies for J21

A controller can retain the original Rechain actions for a single pool revision, resume an interrupted copy and verify a retained copy with the pool offline. The reader sends only queries to the pool. It never advances an archive checkpoint, changes pool mode, acknowledges activity or dispatches a payment.

Use the [upgrade coordinator](../upgrades/README.md) for fencing, management snapshots, installation and the post-upgrade inventory. **A history copy cannot restore a live Store.** It omits the Takt engines, Reactor queues, other owners, transport state and external ledgers. The [pool replay check](../../AUDIT.md) separately compares a deterministic book projection with observed balances and receipts.

Use the optional [operator manifest](operator/README.md) to enroll selected copies, page through them, verify one revision or preview retention. It preserves all earlier encrypted objects.

## Operator contract

Use [continuity.mjs](continuity.mjs) with an independently verified image and generated client, expected pool principal, trusted network root key, trusted clock in integer milliseconds and a private encrypted storage adapter. Check the installed module and controller authority through an independent management channel. The image must provide the original Wasm bytes, digest, descriptor, payload codec and generated Wire methods. Pool chain 0 uses V3, identity hooks, genesis byte `51` in hex repeated 32 times and original unblinded bodies.

The adapter provides `get(name)` and `create(name, bytes)`. Reads return bytes or `null` for a missing object. Creation must atomically publish a durable immutable object or preserve the previous object. The reader checks the saved bytes after each write. Protect confidentiality, integrity and access to every object and keep the encryption key outside the store. A vault reader has access to private customer actions. The [fixture](fixture.mjs) uses a temporary nonextractable Web Crypto key and encrypted files to test this interface. The key exists only for this rehearsal.

1. Call `pin(peer)` with a controller transport. It exposes the expected `source`, a trusted `moduleHash()` lookup and `query(method, ...args)` returning raw generated Wire response bytes. The [verifier](verify.mjs) checks the IC certificate, time, canister witness, chain state, index and hash. Metadata must agree with the certified revision.
2. Keep the returned **trusted receipt separately** in the operator’s protected records before copying pages. It binds the pool, network key, image, revision, tip, observation time and proof digest. The receipt digest is an identifier. A receipt obtained from the same untrusted store cannot establish which revision the operator intended. Keep an independent latest-revision reference to detect rollback.
3. Call `resume(receipt, peer)`. The reader walks backward from the certified tip in pages of at most eight. Every block must match its index, domain, contract, opening, body commitment and expected hash. Each verified parent authenticates the next earlier page. A retry rechecks saved pages, fetching only absent ones. Completion requires an unbroken path to genesis and a second check of the live revision and image.
4. If the source changes, keep the old receipt and start a new capture. A missing page in an already sealed copy fails verification. Never mask a retained gap with another pool, revision or release. A changing pool may need an independently coordinated quiet period.
5. Call `verify(receipt)` without the peer or clock. This verifies the seal, certificate at the independently retained capture time, and all stored pages. It establishes historical continuity only. Call `verifyExtension(previous, next)` to check two complete copies and the earlier tip at its exact index in the later chain. The later revision must advance within the same pool, network and image.

Verification holds one page at a time. A restart can reread the entire stored suffix. The reader supports nonempty local histories through the current four-million-record limit, with no archive routing, cross-image migration or interpretation of unknown business actions. A protected storage adapter, external receipt custody and a live network trust policy still need deployment-specific review.

## Reproduce the local checks

Review [the plan](proof/verification.toml), [model](proof/Continuity.tla), [installed scenario](rehearse.mjs), [ledger setup](../../test/rehearse.mjs), [chunk installer](../../test/chunked.mjs), validation code and lockfiles. Use CDK RSX 0.1.5, Node 24, Java 21 and the [built fixture ledger](../../peers/ledger/README.md). Set `TLC_JAR` and `POCKET_IC_BIN` to the verified TLA+ 1.7.4 JAR and PocketIC 16.1.0 binary. Install the parent test dependencies with lifecycle scripts disabled. Start in `rangeswap/services/backup` with `POOL_MANIFEST` set to an absolute, verified pool manifest path.

```sh
set -eu
mkdir -p target
run=$(mktemp -d "$PWD/target/check.XXXXXXXX")
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$run/design"
npm ci --ignore-scripts --no-audit --no-fund
cdk-rsx verify "$POOL_MANIFEST"
cdk-rsx test --artifact "$POOL_MANIFEST" --scenario rehearse.mjs --output "$run/installed.json"
```

The finite model uses Rechain and ICRCHistory with two decisions, one block per page and symbolic authentication. It explored 16 states, reached interruption, resumed completion and refusal, and detected both mixed bindings and premature completion. These bounds do not establish universal correspondence or eventual progress.

The expanded6 rehearsal used two actual pool canisters with independent ledger pairs. The first held 2,995 units after an unreadable payment reply. The service retained nine actions, retried an interrupted first write, lost replies after the first page and seal, then reopened the encrypted vault. The page starts were 1, 1 and 0. The repeated start followed the failure before publication. No committed page was fetched again. After receipt zero settled the payment, the verifier checked the eleven-action extension offline.

A second pool at the same revision, a mode change between page reads, a substituted proof, a wrong key, a stale certificate, an altered payload and a missing page all exercised refusal paths. Three complete copies and one unfinished capture used fourteen encrypted objects. The fixture removes them on exit. The CLI report contains hashes and test status only.
