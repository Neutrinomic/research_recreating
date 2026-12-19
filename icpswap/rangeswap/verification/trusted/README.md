# Public trust and cycle reads

Before staging a foreign token, check the exact ledger principal against the original pool. A visitor can do this without a balance probe or recovery quota charge. The returned list is a point-in-time view. The pool rechecks trust, caller permissions and the generation at dispatch. A ledger can be revoked while a wallet is open.

| Method | Access | Meaning |
|---|---|---|
| `trusted_ledgers()` | Public query | Original pool ID, trust revision in `version`, capacity 16 and the active foreign ledger IDs. The list excludes empty slots. Treat it as a set because revoked slots may be reused. |
| `is_canister_trusted(ledger)` | Public query | Exact membership in this pool's foreign ledger list. Pair tokens have their own return route. |
| `version()` | Existing public query | Package version. The build manifest identifies a specific binary. |
| `cycle_info()` | Public update | Two unsigned 128-bit amounts. `balance` is this pool's current cycle balance. `available` is the offer attached to this message. The method accepts no cycles. Ingress offers zero. |

[TrustedCanisterManager.mo](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/TrustedCanisterManager.mo#L16-L58) exposes membership, list and cycle reads publicly. The [original pool](https://github.com/ICPSwap-Labs/icpswap-v3-service/blob/5975bb2b3467c08d3e6efff057cc0582ca0342f8/src/SwapPool.mo#L3383-L3388) exposes the same cycle amounts. In this application each pool owns its own recovery policy. Both read journeys report the same canister balance. No separate trust manager is installed.

## Boundaries

- The [public view](../../src/recovery/discovery.rs) reads the existing fixed array and trust revision without changing persistent state. Neither query calls a listed ledger. A listed principal indicates controller approval only. It does not attest to ledger code, token quality or current availability.
- `trust_foreign` remains controller-only. A pool admin, registry principal or ordinary user cannot modify this list. The service treats requests for the current membership as successful no-ops. Effective changes advance the trust revision. The IC canister version and package version have separate meanings.
- The cycle update reports message availability in the IC update context. The pool's liquid cycles and detailed operator health remain in the controller view. Public responses omit balances of individual accounts, recovery rows, caller quota windows and open obligations. A cycle offer is refunded independently of normal IC call execution fees.
- These local observations are advisory. Ordinary queries do not attest to state freshness. Clients should retain the original pool ID and use the authenticated service checks before any transfer. No registration policy, recovery account, ledger transfer or stored layout is changed.

## Rehearse locally

Use the pool's pinned SDK, TLC, Rust toolchain, Node dependencies, fixture ledger and PocketIC. Review [the plan](proof/verification.toml), [the installed scenario](../../test/trusted.mjs) and [the one-shot caller](../../test/trusted_cycles.wat). Run from the pool root with unused report paths and a prepared default-feature manifest in `POOL_MANIFEST`.

```sh
(cd verification/trusted && cdk-rsx proof doctor --design-only && cdk-rsx proof check --design-only --out-dir ../../target/trusted-design)
cargo test --locked --offline --lib
wat2wasm test/trusted_cycles.wat -o target/trusted_cycles.wasm
wasm-validate target/trusted_cycles.wasm
cdk-rsx verify "$POOL_MANIFEST"
cdk-rsx test --artifact "$POOL_MANIFEST" --scenario test/trusted.mjs --output target/trusted-run.json
```

[TrustView](proof/TrustView.tla) explored 96 states, with two slots, three eligible principals and four effective changes. Five witnesses exercised an empty list, full list, revocation, reuse and paused reads. Four controls exposed an empty slot, ignored revocation, permitted a non-controller change or accepted offered cycles. The bounded model abstracts authentication, cycle accounting, encoding and query certification. The native test checks the actual slot count and revision overflow. The installed test uses a real fixture ledger plus empty local canister IDs for capacity checks. The cycle probe is confined to the local test and pinned to the pool at installation. It only calls `cycle_info` once.
