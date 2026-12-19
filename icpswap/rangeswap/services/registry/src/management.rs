//! Read only the management canister's authenticated controller and
//! module fields. Callers cannot supply a status response or its digest.
use crate::book::Checked;
use candid::{CandidType, DecoderConfig, encode_one};
use cdk_rsx::{Principal, api, call::Call, wire};
use serde::Deserialize;

#[derive(CandidType)]
struct Target {
    canister_id: Principal,
}
#[derive(CandidType, Deserialize)]
struct Settings {
    controllers: Vec<Principal>,
}
#[derive(CandidType, Deserialize)]
pub struct Status {
    pub version: u64,
    pub cycles: candid::Nat,
    pub module_hash: Option<Vec<u8>>,
    settings: Settings,
}

pub async fn status(id: Principal, governance: Principal) -> Option<Status> {
    let bytes = encode_one(Target { canister_id: id }).ok()?;
    let result = Call::bounded_wait(Principal::management_canister(), "canister_status")
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 64 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(bytes)
        .await
        .ok()?;
    let mut limits = DecoderConfig::new();
    limits
        .set_decoding_quota(512 * 1024)
        .set_max_header_len(16 * 1024)
        .set_max_type_len(512)
        .set_skipping_quota(256 * 1024)
        .set_full_error_message(false);
    let status: Status =
        candid::utils::decode_one_with_config(&result.into_bytes(), &limits).ok()?;
    let controllers = &status.settings.controllers;
    let registry = api::canister_self();
    if governance == registry
        || controllers.len() != 2
        || !controllers.contains(&registry)
        || !controllers.contains(&governance)
    {
        return None;
    }
    Some(status)
}

pub async fn inspect(id: Principal, governance: Principal) -> Option<Checked> {
    let status = status(id, governance).await?;
    Some(Checked {
        id,
        governance,
        hash: status.module_hash?.try_into().ok()?,
    })
}
