# Catalog operator contract

A controller can delegate two duties to up to eight named administrators. An administrator can call `refresh` and `ingest` only for pools the controller has already admitted. Every user keeps the same ability to change their own preference. The controller alone registers sources, acknowledges exporter persistence and replaces the administrator list. Catalog roles confer no installation, registry, token, pool, controller or payment privileges.

The controller reads the current policy revision, validates the entire proposed list and submits the same list with that expected revision. Validation grants no permission. Replacement must recheck the caller, revision and complete list atomically. Duplicate, anonymous, management, self and controller entries are refused. An empty list revokes all delegated access. The immutable public journal records accepted revisions, controller, time, target and principals. Read it after a lost reply. A replay carrying an earlier revision cannot apply twice.

A work request captures its authenticated principal, role and policy revision. Before another peer read or a final write the catalog rechecks both the revision and the original authority. If an operator is revoked and then re-added while a page is pending, the first grant cannot publish its old result. A new request may resume from the last committed cursor. Revocation does not unpublish earlier pages.

The V1 layout contains the directory and an empty root. The V2 root adds policy state. Its converter adopts the existing directory and starts with no delegated administrators. Retain the audited version and historical source. A V2 KEEP must retain the full policy, publication state and unexported rows. A failed upgrade must preserve the baseline image and permit a subsequent legitimate change. No remote installation or controller change is part of this design.

## Wire methods

| Method | Caller | Result |
|---|---|---|
| `get_version()` | Public query | Package version from Cargo. Use the build manifest to identify a specific Wasm. |
| `service_info()` | Public query | Catalog principal, package version, IC canister version, current cycle balance and administrator revision. |
| `cycle_info()` | Public update | Balance and cycles available from the current message. Does not accept any cycles. Ingress has zero available. Use the cheaper query for routine balance checks. |
| `get_admins()` | Public query | Current delegated principals in submission order. A grant is public. |
| `admin_changes(after, limit)` | Public query | Up to 32 changes after an exclusive revision cursor, with expected and resulting revision, controller, catalog, IC nanosecond time and the entire replacement list. |
| `validate_admins(expected, admins)` | Controller query | Check the current revision and all proposed principals without mutation. |
| `set_admins(expected, admins)` | Controller update | Repeat validation and append the new list atomically. |

Both proposal methods return `0` for success, `1` for invalid principals or count, `2` for a stale revision and `4` if no further revision can be allocated. Wire may reject a malformed or oversized request before validation. Noncontrollers cannot issue either proposal method. The initial revision is zero. Every successful update advances it, including a replacement with an identical list. A stale response calls for a fresh read and review of intervening changes. In-flight controller registration and maintenance also stop on a policy change. The controller can retry from the last completed page.

The original index exposed separate version, cycle, validation and administrator methods in `PositionIndex.mo` at lines 213–219 and 250–294. Catalog uses the RSX Wire interface. This role cannot set trusted wallet origins. [Consent](CONSENT.md) covers user preferences only. Control the rate of delegated calls and monitor cycle use and the growth of the append-only policy journal. An operator can spend catalog cycles on repeated permitted reads.

## Upgrade checks

Run the [ordinary proof gate](README.md) with matching frozen peers first. Its [operator scenario](test/operators.mjs) installs the current image, tests invalid lists, controller-only actions, concurrent revocation and role replacement, then checks the journal, pending export and scan after a same-image KEEP.

Select an independently verified V1 manifest in `CATALOG_V1_DIR`. The two generations must have matching RSX compiler policy. Set `CATALOG_V2_DIR` to the new build directory. Use fresh output filenames. Run the tests on local PocketIC only.

```sh
baseline="$CATALOG_V1_DIR/catalog.manifest.json"
candidate="$CATALOG_V2_DIR/catalog.manifest.json"
cdk-rsx verify "$baseline"
cdk-rsx verify "$candidate"
cdk-rsx upgrade preflight --baseline "$baseline" --candidate "$candidate"
cdk-rsx upgrade rehearse --baseline "$baseline" --candidate "$candidate" --scenario test/migrate.mjs --output "$CARGO_TARGET_DIR/operators-migrate.json"
cdk-rsx test --artifact "$candidate" --scenario test/rollback.mjs --output "$CARGO_TARGET_DIR/operators-rollback.json"
```

[Migration](test/migrate.mjs) starts with populated V1 state and tests the V1 client after the upgrade, empty V2 grants, resumption and delegation. [Rollback](test/rollback.mjs) intentionally tries to load the predecessor on a populated V2 catalog. V1 must reject the newer root. The test compares the installed module digest before and after the rejection and exercises the surviving V2 policy and directory. This is a failed-upgrade recovery test. It does not support a downgrade or test disaster recovery from a lost canister.
