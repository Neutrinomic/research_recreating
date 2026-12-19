# Catalog wallet consent

A wallet can inspect a proposed preference change before signing. An already hidden pool stays hidden throughout this process. For example, Alice can preview showing a known pool and Bob can preview hiding that pool. Neither preview changes the caller's public list. Bob must request a new preview as himself. Only submitting the separately signed `follow` update changes his preference. A pending removal, a staged scan and an export receipt remain in progress.

The original `PositionIndex.mo` at lines 47–91 and 219–248 manages preferences and forwards consent requests to a shared helper. The helper in `components/ICRC21.mo` recognizes trading operations. The catalog handles only its own user operations. It supports the ICRC-10 discovery query and ICRC-21 Candid request and response. The transaction argument is the exact IC Wire payload from this catalog's generated client. Unsupported methods, malformed frames, trailing data and unrecognized extensions are refused. Never sign a payload that differs from the preview.

* `follow(pool, true)` pins the pool in the caller's public list. `follow(pool, false)` hides it even with live positions. A cold wallet may preview either using only public identity and pair information. Signing still requires a valid caller.
* `remove_if_empty(pool)` needs an authenticated caller, a visible pool and a new check available now. Successful preview does not contact a peer or consume the one-minute check. Only the subsequent signed update can start that check. The pool must confirm no remaining positions. A later publication can bring the user back. Visibility can change before signing.
* Show the caller or an explicit unsigned placeholder, the catalog and its target pool, both ledger principals in the registered order, the pool fee tier and the exact operation. Use public identity data and fixed strings. Ignore remote labels. A preview never authorizes a transfer, changes approvals or assigns a controller. No wallet origin is trusted or delegated.

The TLA+ model checks requests from two accounts with different visibility, an unsigned wallet, a busy or available check, unknown pools and unsupported frames. One control wrongly consumes the cooldown. The other substitutes the previous caller. The model abstracts Candid and IC Wire decoding, principals, the read-only Store view, message rendering and actual update execution. Native and installed tests cover those boundaries.

## Calling the wallet interface

Use `icrc10_supported_standards()` as a Candid query. It reports ICRC-10 and ICRC-21 only. Call `icrc21_canister_call_consent_message` as a Candid update. Request at most 4,096 bytes and embed at most 1,024 bytes of the catalog client’s IC Wire argument. The wallet request may use a different locale. The reply identifies English and omits the UTC offset. The generic display is the default. The current fields display and the original `ICRCTypes.mo` line display carry the same facts. Legacy dimensions must be positive. The catalog wraps the text without truncating principals.

For example, the following transaction shows a pool that Alice previously hid. The wallet receives a preview only. A later signature must bind the same canister, method and bytes to the same account.

```js
const proposal = {
  method: 'follow',
  arg: wire.follow.encodeRequest([pool.toUint8Array(), true]),
  user_preferences: {
    metadata: {language: 'en', utc_offset_minutes: []},
    device_spec: [{FieldsDisplay: null}],
  },
};
const result = await catalog.icrc21_canister_call_consent_message(proposal);
```

Discard the preview on account change. A refused, unknown or malformed request must never be treated as permission to sign. `UnsupportedCanisterCall` covers unsupported methods, invalid requests and unsupported argument framing. `ConsentMessageUnavailable` covers state-dependent refusals. An oversized outer message may be rejected before the method runs.

## Evidence and bounds

The [wallet scenario](test/consent.mjs) installs the actual registry, two ledger fixtures, a pool through registry activation, and the catalog. It compares current and original Candid displays, checks anonymous and signed callers, contrasts invalid and live requests, and verifies unchanged catalog, pool, ledger and registry observations. Separate updates demonstrate that an actual check starts the cooldown, that another account remains independent and that a pin or hide can still be submitted.

The [KEEP scenario](test/consent-keep.mjs) compares the original and new generated Wire clients while a scan and export remain incomplete. It checks a visible LP, a hidden LP, a rejected removal when the owner still holds a position, and a valid write through the earlier codec. Use the same verified peers as the [catalog gate](README.md) and a fresh output file to rehearse the earlier operator catalog against the new image.

```sh
cdk-rsx upgrade preflight --baseline "$OPERATOR_MANIFEST" --candidate "$CONSENT_MANIFEST"
cdk-rsx upgrade rehearse --baseline "$OPERATOR_MANIFEST" --candidate "$CONSENT_MANIFEST" --scenario test/consent-keep.mjs --output "$CARGO_TARGET_DIR/consent-upgrade.json"
```

The model has finite callers and visibility states. PocketIC tests exercise Candid clients and actual Wasm locally. They do not establish how a third-party wallet displays or signs the request. The package version, persistent layouts, existing Wire methods and administrator rights are unchanged.
