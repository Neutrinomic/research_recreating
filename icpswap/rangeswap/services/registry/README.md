# RangeSwap registry

This workspace owns the creation wallet, passcodes, pool provisioning and queue and discovery records for [J1, J2, J15, J16, J21 and J22](../../../SPEC.md). It targets local, disposable installations. The app combines the wallet and issuing authority in one private Store owner, so debit and issuance commit together. Returning a passcode likewise restores the original price in one local action. The pool and ICRC ledgers are independent canisters. Rechain records accepted actions, and Reactor schedules history maintenance.

See [V2 capacity, migration and pressure tests](GROWTH.md) for the first indexed registry and its limitations. The [build 11 runbook](BUILD11.md) covers exact peer images, upgrade paths and the required management history. Evidence belongs only to the named builds.

## Rehearse locally

Use the parent project's locked RSX CLI 0.1.5, toolchain, Node 24, Python 3.11 or newer, PocketIC and TLA+ 1.7.4 JAR. Set `TLC_JAR` and `POCKET_IC_BIN` to absolute paths. On the Nix test host also set `POCKET_IC_LIBRARY_PATH=/run/current-system/sw/lib`. Review the [plan](proof/verification.toml) and the [preinstalled](test/rehearse.mjs), [dynamic install](test/provision.mjs), [wallet](test/wallet.mjs), [governance and treasury](test/controls.mjs), [replacement and wallet continuity](test/continuity.mjs), [wallet consent](test/consent.mjs), [retained consent](test/consent-keep.mjs) and [upgrade](test/keep.mjs) scenarios before executing. The registry shares the [ledger codec](../../src/ledger.rs), [chunked PocketIC installer](../../test/chunked.mjs), and [pinned ledger fixture](../../peers/ledger/README.md) with the pool.

From `rangeswap/`, install the test dependencies with lifecycle scripts disabled and prepare the ledger fixture. The full plan also requires the exact historical pool artifacts listed in [build 11](BUILD11.md). Each rotation checks specific digests. Use fresh output paths for evidence and keep previous reports intact.

```sh
set -eu
root=$PWD
out=$(mktemp -d "$root/target/registry-local.XXXXXXXX")
npm ci --ignore-scripts --prefix test
cargo build --manifest-path peers/ledger/Cargo.toml --locked --offline \
  --target-dir target/ledger --release --target wasm32-unknown-unknown
export RANGESWAP_POOL_DIR="$root/target/candidate9"
export RANGESWAP_POOL_FRESH_DIR="$root/target/candidate10"
export RANGESWAP_POOL_SUCCESSOR_DIR="$root/target/upgrade910"
export RANGESWAP_C11="$root/target/candidate11"
export RANGESWAP_U1011="$root/target/upgrade1011"
export RANGESWAP_U911="$root/target/upgrade911"
export CARGO_TARGET_DIR="$out/cargo" CARGO_NET_OFFLINE=true
cd services/registry
npm ci --offline --ignore-scripts --prefix test
cdk-rsx proof doctor --design-only
cdk-rsx proof check --design-only --out-dir "$out/plan"
cdk-rsx proof doctor
cdk-rsx proof check --offline --out-dir "$out/run"
cdk-rsx verify "$out/run/build/registry.manifest.json"
```

All test canisters are freshly installed into PocketIC. Check the registry and ledger digests plus the pool digest printed in the installed log. The scenario verifies the pool Wasm, descriptor and generated client hashes against its supplied build manifest before import. It checks the installed modules against management status. The scenario also exercises authenticated registry-to-pool calls. The initial local pool must support `authorize_registry`, `activate_pool`, `registry_status` and `retire_pool`.

### Recheck prior evidence after source changes

The CLI's `verify` command checks the current files at every recorded path. For a historical build with a source archive, use a trusted report hash recorded when the plan passed. The [archive checker](tools/recheck_archive.py) compares the original report with every linked result, the build outputs, the complete archived source inventory, the plan's inputs and the installed scenarios. It reads no current source files, executes no archive contents, and writes nothing. The SDK's same-image preflight also validates the original compiler policy and completed artifacts. These integrity checks do not rerun code or certify production safety.

For the expanded6 continuity run, from this service directory, use

```sh
run=../../target/registry/continuity
python3 -I -B tools/recheck_archive.py "$run" 0a8281a78834bcbc8129e9ed103a7dc106e493e467417c28eab6d461de7f56d0
cdk-rsx upgrade preflight --baseline "$run/build/registry.manifest.json" --candidate "$run/build/registry.manifest.json"
```

## Contract

- A controller calls `configure` once with a manager ledger, fee, passcode price and governance principal. Both launch switches start off. Governance or controllers configure `set_token`, approve the exact pool Wasm via `approve_hash`, choose an operator with `set_policy`, and enable creation and code readiness. The operator can change only those two switches. `metadata` and `token_fee` expose the current settings.
- For a preinstalled pool, prepare an empty pool with `authorize_registry`, then assign exactly governance and registry as controllers. Only governance or a controller can `queue_pool` or `remove_candidate`. Both queue admission and activation verify the management canister's module hash and controller set. After the status callback, the actual target and digest must still match. If an empty slot is invalid it can be removed before allocation.
- `wallet` shows spendable manager balance, highest accepted request and the staging subaccount. For `move_funds`, route 1 stages a gross amount and credits gross less fee. Route 2 pulls the requested net value with ICRC-2, requiring allowance for amount plus fee. Route 3 reserves a gross withdrawal before paying net. A conclusive refusal unwinds this withdrawal once. An ambiguous transfer stays pending. `reconcile` uses the peer's receipt lookup. `reconcile_at(request, block)` also accepts an untrusted block index. Both verify the exact ICRC-3 evidence and can follow one exact archive delegation from the configured ledger. No second transfer is submitted.
- Use `growth_capacity()` for admission room and available exit attempts. `growth_review(token0, token1, tier)` returns the caller's pending operations, rights, matching entitlement, funding status, highest accepted request number and revision counters. These advisory reads do not reserve space. Recheck consent at signing.
- `issue` binds caller, current approved price, canonical ledger text order and tier. The supported fee tiers are 500, 3000 and 10000 ppm, with spacing 10, 60 and 200. `return_code` references the issuance ticket. It works while creation is disabled or repriced.
- `create_pool` takes the owner's issuance ticket and a three-word little-endian square root price in Q96, expressed in canonical ledger order. It reserves both the right and pool key before calling the pinned canister. A successful response consumes the code. A definitive refusal restores it. Ambiguity retains the hold until `reconcile` confirms the exact activation. Discovery of an existing active pool leaves the second caller's entitlement unspent. The pool starts with zero liquidity.
- `get_pool` canonicalizes either argument order. `pools(phase, after, limit)` uses the last creation as an exclusive cursor, capped at 32 entries. Phases 2, 3, 4 and 5 mean activating, active, retiring and retired. `retire` is restricted to governance or a controller and invokes the matching pool's exit fence. `reconcile_retirement` accepts a positive status for that exact creation. Only governance or a controller can request retirement reconciliation. A confirmed exit fence frees the canonical key. Old slots and creation IDs are permanent. `get_pool` prefers the current generation, including an activation or retirement in progress. With no current generation it returns the latest retired one. `pool_by_creation` retrieves a specific generation. Exit fences and receipt replays always refer to the original creation. No clearance or sweep is exposed.
- Use strictly increasing nonzero `u64` request numbers per caller, with expiry in IC nanoseconds at most one hour ahead. Repeating an accepted request with identical arguments returns its current receipt, even after expiry. Altered or older IDs conflict. `operations` pages through private IDs and `operation` returns the caller's receipt. Requests expose a ticket scoped to the registry, distinct from the user ID. For returns and creation, the linked issuance supplies the displayed price and pair. An existing-pool receipt carries that price without spending the code.

| Value | Command result code | Receipt state |
|---|---|---|
| 0 | Accepted or exact replay | No receipt |
| 1 | Invalid | Pending evidence |
| 2 | ID conflict | Completed |
| 3 | Unauthorized | Refused by peer |
| 4 | Disabled or unverified | Passcode ready |
| 5 | Insufficient balance | Passcode held |
| 6 | Busy or paused | Passcode spent |
| 7 | Used or duplicate | Passcode returned |
| 8 | Missing | Existing pool returned |
| 9 | Duplicate provisioning, batch or treasury request, no new effect | — |
| 10 | Unknown peer outcome, no automatic retry | — |

## Review a creator call before signing

The [wallet adapter](src/consent.rs) exports the Candid query `icrc10_supported_standards` and update `icrc21_canister_call_consent_message`. Use the generated registry Wire client's `encodeRequest` with the exact arguments you intend to sign. Put those bytes and the method name in the Candid request. The response is English text or structured text fields. Amounts are integer atoms identified by ledger. Times are Unix nanoseconds. No trusted-origin delegation is exported.

| Method | What the signer can review |
|---|---|
| `move_funds` | Signed manager fee, route, ledger, source, debit and net credit or recipient. Staging uses the caller's registry subaccount. An allowance pull names the registry as spender. |
| `issue` | Exact signed passcode price, ledger pair, swap fee tier, tick spacing and creation wallet debit. |
| `return_code` | Owner's unused ticket, pair and original price. The return cancels that ticket and restores creation wallet credit even after a price change or creation pause. |
| `create_pool` | Ticket, retained price, creator, signed Q96 square root and its exact square divided by 2^192 in token 1 atoms per token 0 atom. The ticket fixes the pair and tier. Activation spends it permanently. |
| `reconcile` and `reconcile_at` | Owner's pending operation and its original fee or activation details. The optional block number is only a hint for ledger evidence. Recovery never sends a second transfer. |

Anonymous previews for funding, withdrawal and issuance show public terms for a future signing account. They omit the signer-specific staging subaccount. Sign in with the intended principal to review private tickets and pending operations. Other callers cannot distinguish a missing ticket from someone else's. A preview grants no spending authority and makes no ledger or pool calls. It checks local policy and amounts. Ledger balances, allowance and queue availability can change before admission. Pool token transfer fees are estimates, and the registry selects the approved pool at admission. Neither the transfer fee estimates nor the pool address and code are signed by `create_pool`.

Malformed or unsupported methods return `UnsupportedCanisterCall`. Unavailable terms, expired requests and stale signed prices or fees return `ConsentMessageUnavailable`. A used request number can still replay the original operation through its normal endpoint. Inspect the receipt before preparing a new request. The adapter limits the outer Candid frame to 4,096 bytes and the inner Wire arguments to 1,024 bytes. Oversized outer calls can fail before decoding. The adapter re-encodes each supported argument and requires byte equality to reject projected fields that the preview would otherwise hide.

The [consent model](proof/Consent.tla) checks one preview with an owner, an unrelated caller or an anonymous signer. Its controls expose private data, substitute a new price, ignore an unrendered field or send an unauthorized transfer. [Installed checks](test/consent.mjs) use a real registry, pool and ledger fixtures. The [KEEP scenario](test/consent-keep.mjs) reads a ticket and pending transfer through both clients after policy changes and verifies that each can settle once.

## Provision a fresh pool

[The installer scenario](test/provision.mjs) demonstrates the full sequence. Only governance or a registry controller can make these calls. The operator cannot authorize or pay for a release. Provisioning uses registry cycles and never spends a user passcode.

1. Review the pool artifact and its manifest. Call `approve_hash` with its exact SHA-256 digest and `approve_release(version, hash, byte_count, chunk_hashes)` with a strictly increasing nonzero release number. Approve an ordered list of up to eight SHA-256 digests for contiguous 512 KiB chunks. The last may be shorter. Read back the manifest with `release_status()`. The release number identifies a governance decision. It is separate from the IC's runtime canister version.
2. Enable code readiness. Call `provision(id, version, weight)` with the next sequential registry job number, starting at one. This requests one new canister from the management canister and attaches its creation fee plus four trillion local test cycles. The registry also requires a four trillion cycle reserve. The new controllers are exactly governance and the registry. A caller cannot provide a target ID. Replaying a request cannot pay twice.
3. Read `provision_status(id)`. Call `upload_part(id, index, bytes)` once per chunk in zero-based order. The registry validates each length and digest before sending it to the target's management chunk store and confirms the returned digest. It journals the hashes, without storing the Wasm payload in its own history.
4. Call `install_pool(id)`. The registry requires an empty target with the expected controllers and records its IC version before issuing one `install_chunked_code` in install mode. It confirms the module digest, controllers and increased version, pins the registry using `authorize_registry`, then rechecks management status before offering the candidate. A management reply alone cannot publish a pool.
5. Governance and controllers inspect the idle queue with `candidates()`. Selection skips entries with a stale digest and picks the highest `weight`, breaking ties by lowest queue slot. `set_weight(pool, weight)` only changes idle candidates. The usual `create_pool` path rechecks management status and activates that pool for the winning issuance ticket.

The status phases are 1 for creation awaiting evidence, 2 for upload or ready to install, 3 for a chunk awaiting evidence, 4 for install awaiting confirmation and 5 for queued. A job remains at phase 5 after its pool is allocated. Consult `pools` for current allocation. `recover_provision(id)` can confirm a stored chunk or finish an already successful installation, including an idempotent registry pin. No recovery path issues a second creation or installation. A lost creation reply, missing chunk evidence or a failed installation can block further provisioning indefinitely. There is no automatic timeout, destination override or rollback. The preinstalled path remains available subject to a reserved slot for the outstanding job.

## Refresh the manager fee and inspect funding

`refresh_manager_fee()` accepts no ledger or quoted amount. Governance or a registry controller requests a fresh `icrc1_fee` observation from the configured payment ledger. The registry checks authority again and rejects a superseded policy revision. The fee applies to future admissions, including future activations if this ledger is an enabled token. Previously accepted wallet and treasury transfers retain their exact amount, fee, timestamp and memo. Existing activated pools have their own fee controls.

Before reserving a wallet slot, the registry reads the exact caller-derived staging balance or the caller's payer balance and ICRC-2 allowance for the registry. A pull needs amount plus fee and a live allowance. These reads cannot credit a wallet. Unfunded attempts consume neither a request row nor an owner slot. One unresolved inbound transfer per owner is allowed. A definitive first refusal releases the owner slot while keeping the request number and receipt. Uncertain outcomes retain their hold. A ledger race can still produce a refusal after preflight. Such a receipt uses a command row, and enough funded users can exhaust the local limits.

## Verify rights and release issuance income

Use `passcodes(owner, after, limit)` and `creations(owner, after, limit)` to read the owner's ticket history. The cursor is the last registry ticket and the maximum page is 32. Only the owner and governance can read those records. Governance may pass the anonymous principal as a wildcard. Governance also has a bounded `balances()` list and aggregate `revenue()` with spendable balances, refundable rights, consumed prices and confirmed gross distributions.

Only the configured governance principal may propose or send a treasury payment. The controller fallback used for administration does not confer this right. `transfer_validate(id, recipient, gross, fee)` produces an advisory result. `transfer_surplus` takes the same arguments and performs the checks again. Treasury IDs are sequential from one. The recipient receives gross less the exact fee. Two independent inequalities protect backing.

- Gross must fit within consumed passcode prices less confirmed gross distributions. Direct donations cannot increase this budget.
- The observed default-account ledger balance less gross must cover all wallet credits and all ready or held passcodes. Any pending wallet or treasury transfer blocks a new treasury payment. A new admission invalidates an earlier balance reading.

The debit is reserved before dispatch. `treasury_status(id)` retains accepted requests, including definitive refusals. `reconcile_surplus(id, block)` verifies the exact saved transfer by an optional ICRC-3 index or peer lookup. An ambiguous payment cannot be sent again. Wallet users can still return their unused rights at the original price during that hold.

## Validate and manage pools

`service_info()` reports the package version, registry principal, IC runtime version, cycle balance, creation cost and active release status. `validate_release` previews a manifest for governance, controllers and validators. `approve_release` always rechecks it. `get_admins()` returns separate administrator and validator lists to authorized reviewers. `validate_admins` checks proposed lists without changing them. Governance or a registry controller can replace both lists with `set_admins`. Empty lists reset delegation. Each list holds up to eight distinct principals.

Validators can check a batch but cannot execute one. Registry admins can toggle the two creation switches, change order availability and preview ordinary mode changes (0 and 1). The existing operator can still toggle only the creation switches. Only registry governance or a current registry controller can execute any batch that calls `set_mode`, including a return to normal or withdrawal-only operation. This check runs at admission, after validation calls and again following all the peer checks for each dispatch. Losing controller status while retaining an admin assignment skips the unsent steps. Historical delegated commands keep their original receipts. Replaying a journal record never authorizes or dispatches a new command.

Pool administrators require a separate grant from a pool controller, directly or through an authorized access batch. On candidate9 and its supported successor build, `set_operator_mode` lets them switch between modes 0 and 1 only. They cannot enter or lift mode 2. Earlier pool implementations have independent permissions. Upgrade those pools or remove the pool-local grants before relying on this freeze guarantee. The registry cannot change the permissions enforced by an older installed pool.

Read `metadata().changes` as the policy revision and obtain each active target's creation, digest, IC version and cycle balance through `pool_profile(creation)`. Call `validate_batch(id, revision, kind, value, subject, targets, versions)` to preview a proposal. `execute_batch` accepts the same arguments. Use sequential IDs from one, one to eight distinct creation numbers and the same number of exact IC versions. Unused subjects require the anonymous sentinel.

| Kind | Value | Effect |
|---|---|---|
| 1 | 3 or 0 | Grant pool admin or clear the subject's existing rule using `set_access` |
| 2 | 0, 1 or 2 | Set normal, withdrawal-only or paused mode |
| 3 | 0 or 1 | Disable or enable order execution |
| 4 | 0 | Retire the exact active creation |

The registry checks every target before starting and checks each again immediately before dispatch. On the pool image with Rechain observation enabled, the authenticated history read runs as one replicated call. Dispatch checks the proposed IC version before that read and requires precisely one version increment afterward. Any other delta stops the step. It requires the caller's current authority, the original revision, the currently recorded digest, the proposed version and exactly governance and registry as controllers. A pool update or timer can advance the IC version and invalidate the proposal. Accepted effects can finish after revocation. They remain recorded even if a later target fails.

Read `batch_status(id)` for the immutable proposal and per-target results. The states are 1 waiting, 2 sent and unresolved, 3 accepted, 4 refused and 5 skipped. A failed step stops the batch. An ambiguous sent step locks that creation against further registry changes. Retirement uses `reconcile_retirement` with the exact peer creation. See below for recovering other sent commands. Missing evidence can leave a pool locked indefinitely. A batch never changes IC controllers, replaces a whole remote role list or installs an upgrade. It cannot provide a cross-canister atomic commit.

### Confirm a governance command without sending it again

The [observation adapter](src/observation.rs) recognizes the private Rechain event format on the four early pool images below, plus candidate10, upgrade910, candidate11, upgrade1011 and upgrade911. The [build 11 digest table](BUILD11.md) lists the five later images. A command only resolves against its exact registry-authored event after the captured cursor.

| Pool image | Prepared Wasm SHA-256 |
|---|---|
| expanded6 | `c8ffbfe1c1e76eb1522f1272456a74e618250374d4a820ad648fc74230736015` |
| candidate8, normal unseeded build | `0fc2f50b10f9c48eb95a6cff455ff9c3757e4869046077b1df93739899bdab4b` |
| candidate9, normal unseeded build | `b4104e864987658adf6e81c0fc3d064ceb98a5aad47c6dfc1b52448d0241dd9b` |
| upgrade89, candidate9 built against the original candidate8 release | `e0a9d6906b1bbfb2eee933cb521e9a79104e649c06ed81ff571329e0b70b0b2f` |

The digest at dispatch remains binding for each outstanding command. Switching to a different reviewed digest invalidates the observation. Older direct sends without a saved cursor can never be resolved using history. For role, order and mode changes it captures the authenticated log length after locking that creation and before sending. No other registry batch may dispatch to it while held. The adapter verifies the original record's source, chain, genesis, index, identity contract, opening and exact command bytes, including the registry actor and arguments. Approval of a new pool digest does not reuse this decoding contract.

`batch_observation(batch_id, step)` reports the first possible history index and a confirmed index when available. Step numbers start at zero. Governance or a controller can use `reconcile_control(batch_id, step, index)` if unrelated records moved the intended command past the initial index. The index is a hint. The registry reads evidence from the original pinned pool and checks management status again. Confirmation only changes the retained batch receipt. It never writes a role, order flag or mode, so a newer change remains effective. An unchanged value, an unrelated command or another actor's matching change cannot establish success. A no-op with a lost reply may have no history event. Other pool digests use direct responses and retain uncertain steps.

### Record changed pool code after an upgrade

A changed pool Wasm digest blocks normal profile, batch and retirement checks until the registry has verified the upgrade. The registry records witnessed transitions. It never issues an upgrade or changes the pool principal.

1. Before maintenance, check that the creation is active and unlocked. Resolve every waiting or sent registry batch first. Reserve two policy edits within the 4,096-edit budget for approval and recording. Obtain the old digest and principal with `pool_by_creation(creation)`. Qualify the exact predecessor and target separately with RSX, including populated KEEP and rollback.
2. Governance or a registry controller approves the successor with `approve_hash`. The admitted pairs are candidate8 to upgrade89, candidate9 to upgrade910, candidate10 to upgrade1011 and upgrade910 to upgrade911. Two inert test predecessors can upgrade to their matching candidate8 or candidate9 image. The configured governance principal must perform the pool upgrade. Preserve exactly governance and the registry as pool controllers.
3. Governance or a registry controller calls `record_pool_upgrade(creation, pool, from, to, revision)` with the original pool principal, two 32-byte digests and the current `metadata().changes`. A successful call returns 0, updates only the pool pin and policy revision, and records the evidence in the private Rechain journal. If the reply is lost, read `pool_by_creation` before proceeding. Reusing the old revision or digest returns conflict (2) without another write. Obtain new pool versions before proposing controls.

The registry checks the creation receipt and authority before each remote read and at commit. It requests up to 20 changes from the management canister. For a direct upgrade, the predecessor deployment must predate admission. Only earlier controller setup may separate it from the latest deployment, which must be an upgrade by governance after admission. The [linked upgrade path](BUILD11.md) from an originally admitted candidate9 through upgrade910 to upgrade911 additionally requires both contiguous governance-issued upgrades and the original deployment. The registry checks the new module hash and exact controllers before and after the activation probe. The authenticated `registry_status(creation)` reply must be active. A version delta other than the one replicated read fails closed. Missing evidence, controller drift, a reinstall, a later deployment or a snapshot in that interval prevents recording. No override is offered. A pool can remain unavailable to registry controls.

Management deployment records establish the mode and image. They omit the heap persistence option, the pre-upgrade hook setting and proof of application state compatibility. Governance must protect the observed controller set and code through the final local commit and qualify the upgrade independently. The [bounded model](proof/DigestRotation.tla) exercises the race and three deliberately broken checks. The [local rehearsal](test/rotation.mjs) adds one inert custom section to the selected candidate, activates the test-only predecessor and performs a changed-byte KEEP to the exact approved Wasm. The predecessor digests are `28e00e83086b518b7ea3f7908a73ff07c29c48a5a9578c66efa80e955030c58c` for candidate 8 and `2d267e92b28b46c9e20e5d5e1f5068791c04c8fc7825af5d1023a7e373aa524e` for candidate 9. It tests stale approvals, retries, history-backed governance and retirement. The [drift control](test/rotation-drift.mjs) adds a controller and removes it. The history still rules out a valid transition. These inert predecessors exercise the digest change only.

Review the two scripts and run both independently against the built registry from this service directory, with `RANGESWAP_POOL_DIR` pointing to a verified candidate 8 or candidate 9 artifact directory and `registry` set to the absolute registry manifest path. Use a fresh output directory.

```sh
out=$(mktemp -d)
for scenario in rotation rotation-drift; do
  cdk-rsx test --artifact "$registry" --scenario "test/$scenario.mjs" \
    --pocket-ic "$POCKET_IC_BIN" --output "$out/$scenario.json"
done
```

For the real candidate8 to upgrade89 transition, run the same two scenarios with `RANGESWAP_POOL_BASELINE_DIR` pointing to the verified original candidate8 directory and `RANGESWAP_POOL_DIR` pointing to the verified upgrade89 directory. This path checks the predecessor and successor hashes, activates the original release, grants a pool operator and freezes the pool. After KEEP it checks both clients still see the role and refuse to release the freeze on the operator’s request. Registry governance can then record the upgrade, release mode 2 and retire the original creation. The registry test supplements the supported pool upgrade rehearsal. It does not check every application state or chart the behavior of an unreviewed release.

The [revocation scenario](test/controller-race.mjs) temporarily grants a delegated admin controller rights in PocketIC, removes them after the batch reservation and checks the skipped call leaves the freeze in place. The [registry KEEP scenario](test/mode-keep.mjs) requires an original registry whose delegated mode command succeeded. Check both manifests first with `cdk-rsx upgrade preflight`. Run `cdk-rsx upgrade rehearse --baseline "$previous_registry" --candidate "$registry" --scenario test/mode-keep.mjs --pocket-ic "$POCKET_IC_BIN" --output "$out/mode-keep.json"` against candidate9. Both clients must read the old accepted receipt and cursor while fresh delegated mode commands fail.

## Evidence and limits

[Creation](proof/Creation.tla) explores two creators, one key and lost or late installation evidence. [Entitlement](proof/Entitlement.tla) models pricing, separate issuing and manager authorities, ambiguous replies and replay. The combined owner removes the external issuer callback in this implementation. [InstallGate](proof/InstallGate.tla) checks binding to the observed candidate, digest and authority after a policy or queue change. [Provision](proof/Provision.tla) explores a two-chunk release with one paid creation, one installation, uncertain evidence and revoked authorization. [Governance](proof/Governance.tla) checks two targets with changed authority, controller observations and versions. [ModeBoundary](proof/ModeBoundary.tla) separates five caller classes, including a revoked controller who still holds a delegated role. Two controls reintroduce the old permission at admission or dispatch. [Treasury](proof/Treasury.tla) protects refundable rights and limits a distribution to one attempt. [Replacement](proof/Replacement.tla) models retirement before reuse. [Admission](proof/Admission.tla) checks first funding, refusal and fee immutability. [Observation](proof/Observation.tla) checks that only a later exact record on the pinned reviewed image can complete a held command without changing a newer mode. Each model includes a deliberate invariant violation and required witnesses. These finite abstract models do not establish universal correspondence to Rust or network liveness.

[Native tests](src/book/tests.rs) exercise reducer behavior with encoded action bytes, duplicate evidence, queue replacement, saturation and stale claims. [Installed tests](test/rehearse.mjs) exercise real transfers, competing users, price changes, conflicting controller configurations, activation and retirement. [Same-image KEEP](test/keep.mjs) exercises an unresolved wallet debit, retained passcode, pause, recovery and a new withdrawal across a populated restore. It also stops a real pool for the initial pin, proves a completed install remains held across KEEP, then recovers that same target without creating or installing again. This version changes the prototype memory layout. It requires a fresh installation. Changed-version migrations require a separate plan and rehearsal.

Dynamic provisioning targets the local management canister. It does not select subnets, upgrade a fleet, rotate controllers, recover cycles or reclaim chunk-store space. An approved release must have the expected RSX unit constructor and pool interface. Governance must maintain approved controllers and code between the management status observation and the peer call. Cached fees and approved ledgers are trusted configuration. The payment ledger must support the relevant balance and allowance reads and provide valid block evidence. There is no independent certified tip verification here. Unprovable requests remain held. Certified balance proofs, production retention, authority rotation, migrations, final retirement inventory and archival evidence remain separate work.

The indexed registry holds 1,024 funded or pending owner wallets, 128 tokens, 128 candidate or historical pools, 128 provisioning jobs with one pending at a time, 16 batches and 16 treasury receipts. The 37,888 wallet and creation slots include 32,768 ordinary admissions, up to 1,024 concurrent rights and room for up to four final full-wallet withdrawal attempts per owner after pending work resolves. Prior V1 exit attempts count. A request number near the 64-bit maximum can limit further admissions. Repeated exit failure or fee-sized balances can strand funds. No committed receipt or funded wallet is silently recycled. Governance actions are finite as well. Use only disposable test assets.
