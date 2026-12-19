//! Bounded, owned records in each service's private, typed Nyxus indexes.
use cdk_rsx_collections::nyxus::Vec as Retained;
use serde::{Serialize, de::DeserializeOwned};

pub fn pack(value: &impl Serialize) -> Retained<u8> {
    Retained::from_transient(postcard::to_allocvec(value).expect("record encoding"))
}

pub fn unpack<T: DeserializeOwned>(record: &[u8]) -> T {
    let (result, extra) = postcard::take_from_bytes(record).expect("invalid V1 record");
    assert!(extra.is_empty(), "unexpected bytes after V1 record");
    result
}
