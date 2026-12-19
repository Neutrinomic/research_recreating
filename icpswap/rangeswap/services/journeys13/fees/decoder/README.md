# Registry page decoding

The retained fee receiver’s registry call reserves 16 KiB for message bytes and allows 128 KiB for Wire traversal. The 19-entry PocketIC page takes only 1,921 bytes, yet the 64-bit decoder requires a traversal allowance of 136,056. Its error is `Limit(Allocation)`, mapped to code 4 in [pool_page](../../../fees/src/peers.rs).

Run the native check here using the same offline Cargo cache as the services.

```sh
cargo test --locked --offline -- --nocapture
```

[The test](main.rs) compares the declared fields against the fee receiver and registry. It runs the pinned `cdk-rsx-wire 0.1.5` codec and `ic-wire 0.34.10`. It keeps 16 KiB for bytes, 8,192 nodes and the default depth. Each page must decode exactly at the measured minimum, fail one byte below it and round-trip at 256 KiB. The old allowance is tested separately.

| Peer width | Rows | Encoded bytes | Minimum allowance | 128 KiB | 256 KiB |
| --- | ---: | ---: | ---: | --- | --- |
| 10 | 18 | 1,820 | 129,808 | Pass | Pass |
| 10 | 19 | 1,921 | 136,056 | Refused | Pass |
| 10 | 32 | 3,234 | 217,280 | Refused | Pass |
| 29 | 16 | 2,690 | 124,608 | Pass | Pass |
| 29 | 17 | 2,858 | 131,312 | Refused | Pass |
| 29 | 32 | 5,378 | 231,872 | Refused | Pass |

The 3,960 pages combine 0–32 entries, 10–29 bytes each for three peer principals, a 29-byte creator, 32-byte hashes, all three registry tiers and two creation ranges. The larger range exercises the full wire representation of a 64-bit identifier. On this native target, each extra octet of a peer principal adds eight bytes of traversal allowance. That allowance accounts for codec work and depends on type layout. The test does not measure live heap consumption.

A registry-only allowance of 256 KiB leaves 30,272 bytes above this maximum. The installed service must still validate each identity and reject a 33rd entry via pagination. Verify those cases separately on the actual candidate in PocketIC.
