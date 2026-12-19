//! Private registry action history. No raw action query is exported.
use cdk_rsx_rechain::{Chain, ChainConfig, Limits};

pub(crate) struct Journal;
impl Chain for Journal {
    const ID: u8 = 0;
    type Action = crate::book::Action;
}

pub(crate) fn config(source: cdk_rsx::Principal) -> [ChainConfig<'static>; 1] {
    // Preserve every prior record and reserve full terminal evidence.
    // Algebra and a failing one-slot-short control live in proof/Growth.smt2.
    [ChainConfig::of::<Journal>(
        "rangeswap-registry-v1",
        "Passcodes and pool lifecycle",
        Limits {
            record: true,
            max_payload_bytes: 2048,
            max_local_records: 131_072,
            max_local_bytes: 393_216_000,
        },
    )
    .with_domain(source, [0x71; 32])]
}
