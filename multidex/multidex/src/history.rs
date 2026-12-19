//! The action log stays internal. User queries expose caller-scoped projections.
use cdk_rsx_rechain::{Chain, ChainConfig, Limits, RecordContract};

pub(crate) struct VenueLog;

impl Chain for VenueLog {
    const ID: u8 = 0;
    type Action = crate::Action;
    // The SDK identity hook records block::encode(action) without a transform.
    const CONTRACT: RecordContract = RecordContract {
        schema_id: *b"multidex/exchange/action-wire/v1",
        ..RecordContract::IDENTITY
    };
}

pub(crate) fn config(source: cdk_rsx::Principal) -> [ChainConfig<'static>; 1] {
    [ChainConfig::of::<VenueLog>(
        "venue",
        "Simulated exchange decisions in commit order",
        Limits {
            record: true,
            max_payload_bytes: 4096,
            max_local_records: 4096,
            max_local_bytes: 20 * 1024 * 1024,
        },
    )
    .with_domain(source, *b"multidex/exchange/action-log/v01")]
}

#[cfg(not(target_family = "wasm"))]
mod descriptor {
    use crate::Action;
    use cdk_rsx::{
        interface::{PayloadType, inventory},
        wire::WireType,
    };

    const PACKAGE: &str = concat!(
        env!("CARGO_PKG_NAME"),
        "@",
        env!("CARGO_PKG_VERSION"),
        ":",
        env!("CARGO_MANIFEST_DIR")
    );

    inventory::submit! {
        PayloadType { package: PACKAGE, name: "Action", schema: Action::wire_type }
    }
}
