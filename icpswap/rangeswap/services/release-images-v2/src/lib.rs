//! Public, pinned Wasm pages. Governance, code review and provisioning
//! remain separate checks in the registry and release process.
#![feature(arbitrary_self_types_pointers)] // Required by the SDK Tagged derive.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]

mod releases;
mod root;
mod roster;

use cdk_rsx::{Principal, api, wire};
use ic_wire::ByteBuf;
use releases::{Action, Source};

const CONTROL: wire::Limits = wire::Limits {
    bytes: 512,
    allocation: 65536,
    nodes: 256,
    depth: 16,
};
const UPLOAD: wire::Limits = wire::Limits {
    bytes: releases::PART + 512,
    allocation: 32 * 1024 * 1024,
    nodes: 256,
    depth: 16,
};

#[cdk_rsx::dto]
#[derive(PartialEq, Eq)]
pub struct Manifest {
    pub session: u64,
    pub uploader: Principal,
    pub size: u32,
    pub received: u32,
    pub hash: ByteBuf,
    pub sealed: bool,
}

#[cdk_rsx::dto]
pub struct Status {
    pub role: u8,
    pub registry: Principal,
    pub approver: Principal,
    pub high: u64,
    pub cleared: u64,
    pub version: u64,
    pub staged: Option<Manifest>,
    pub active: Option<Manifest>,
    pub limit: u32,
    pub part_size: u32,
}

fn update(action: Action<'_>) -> u8 {
    if cdk_rsx::dispatch::is_paused() {
        return releases::PAUSED;
    }
    root::with(|app| app.releases().update(api::msg_caller(), action))
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller,request_limits=CONTROL)]
fn configure(
    registry: Principal,
    role: u8,
    first: Principal,
    second: Principal,
    approver: Principal,
) -> u8 {
    if [registry, first, second, approver].contains(&api::canister_self()) {
        return releases::INVALID;
    }
    update(Action::Configure {
        registry,
        role,
        uploaders: [first, second],
        approver,
    })
}

#[cdk_rsx::update(request_limits=UPLOAD)]
fn upload_wasm_chunk(session: u64, hash: ByteBuf, size: u32, index: u8, part: ByteBuf) -> u8 {
    let Ok(digest) = hash.as_slice().try_into() else {
        return releases::INVALID;
    };
    update(Action::Upload {
        session,
        digest,
        size,
        index,
        bytes: part.as_slice(),
    })
}

#[cdk_rsx::update(request_limits=CONTROL)]
fn combine_wasm_chunks(session: u64) -> u8 {
    update(Action::Seal(session))
}

#[cdk_rsx::update(request_limits=CONTROL)]
fn clear_chunks(session: u64, received: u32, sealed: bool) -> u8 {
    update(Action::Clear {
        session,
        received,
        sealed,
    })
}

#[cdk_rsx::update(request_limits=CONTROL)]
fn activate_wasm(session: u64, hash: ByteBuf, registry: Principal, role: u8, version: u64) -> u8 {
    let Ok(digest) = hash.as_slice().try_into() else {
        return releases::INVALID;
    };
    update(Action::Activate {
        session,
        digest,
        registry,
        role,
        version,
    })
}

#[cdk_rsx::query(request_limits=CONTROL)]
fn release_state() -> Option<Status> {
    root::read(|app| app.releases().status())
}

fn page(source: Source, index: u8) -> Option<ByteBuf> {
    root::read(|app| app.releases().page(source, index))
}

#[cdk_rsx::query(request_limits=CONTROL)]
fn get_staging_wasm(session: u64, index: u8) -> Option<ByteBuf> {
    page(Source::Staging(session), index)
}

#[cdk_rsx::query(request_limits=CONTROL)]
fn get_active_wasm(version: u64, index: u8) -> Option<ByteBuf> {
    page(Source::Active(version), index)
}

#[cdk_rsx::query(request_limits=CONTROL)]
fn get_release_wasm(version: u64, index: u8) -> Option<ByteBuf> {
    page(Source::Retained(version), index)
}

#[cdk_rsx::query(request_limits=CONTROL)]
fn release_manifest(version: u64) -> Option<Manifest> {
    root::read(|app| app.releases().manifest(version))
}
