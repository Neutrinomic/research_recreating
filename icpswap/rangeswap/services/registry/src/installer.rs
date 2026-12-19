//! Registry-driven provisioning on the local IC. The management commands
//! never accept an arbitrary destination. Only a create_canister response
//! can establish a target. A pending create or install cannot be reissued.
use crate::{
    book::{provision::*, *},
    management, record, root,
};
use candid::{CandidType, decode_one, encode_one};
use cdk_rsx::{Principal, api, call::Call, wire};
use ic_management_canister_types as ic;
use sha2::{Digest, Sha256};

const START_BALANCE: u128 = 4_000_000_000_000;
const UNKNOWN: u8 = 10;

#[cdk_rsx::dto]
pub struct Candidate {
    pub id: Principal,
    pub weight: u32,
    pub hash: Vec<u8>,
    pub approved: bool,
    pub slot: u8,
}

#[cdk_rsx::dto]
pub struct Manifest {
    pub version: u64,
    pub hash: Vec<u8>,
    pub size: u32,
    pub hashes: Vec<Vec<u8>>,
}

#[cdk_rsx::dto]
pub struct Provision {
    pub id: u64,
    pub version: u64,
    pub requester: Principal,
    pub target: Principal,
    pub hash: Vec<u8>,
    pub cycles: u64,
    pub phase: u8,
    pub next: u8,
    pub weight: u32,
    pub before: u64,
    pub after: u64,
}

fn job(id: u64) -> Option<Job> {
    root::read(|a| a.book().provision_job(id))
}
fn release() -> Release {
    root::read(|a| a.book().release())
}
fn authorized(caller: Principal) -> Option<crate::Config> {
    let config = root::read(|a| a.book().metadata());
    (valid(caller) && (caller == config.governance || api::is_controller(&caller)))
        .then_some(config)
}
fn step(caller: Principal, op: Step) -> u8 {
    record(Action::Provision(
        Authority {
            caller,
            controller: api::is_controller(&caller),
        },
        op,
    ))
}
fn event(e: Event) -> u8 {
    record(Action::Provisioned(e))
}

#[cdk_rsx::query]
fn candidates() -> Vec<Candidate> {
    if authorized(api::msg_caller()).is_none() {
        return Vec::new();
    }
    root::read(|a| a.book().candidates())
}

#[cdk_rsx::query]
fn release_status() -> Option<Manifest> {
    let r = release();
    (r.version != 0).then(|| Manifest {
        version: r.version,
        hash: r.hash.to_vec(),
        size: r.size,
        hashes: r.hashes[..r.parts as usize]
            .iter()
            .map(|h| h.to_vec())
            .collect(),
    })
}

#[cdk_rsx::query]
fn provision_status(id: u64) -> Option<Provision> {
    let j = job(id)?;
    Some(Provision {
        id: j.id,
        version: j.version,
        requester: j.requester,
        target: j.target,
        hash: j.hash.to_vec(),
        cycles: j.cycles,
        phase: j.phase,
        next: j.next,
        weight: j.weight,
        before: j.before,
        after: j.after,
    })
}

fn manifest(version: u64, hash: Vec<u8>, size: u32, parts: Vec<Vec<u8>>) -> Verdict<Release> {
    let Ok(hash) = hash.try_into() else {
        return Err(INVALID);
    };
    if parts.is_empty() || parts.len() > PARTS {
        return Err(INVALID);
    }
    let mut r = Release {
        version,
        hash,
        size,
        parts: parts.len() as u8,
        ..Release::default()
    };
    for (field, input) in r.hashes.iter_mut().zip(parts) {
        let Ok(digest) = input.try_into() else {
            return Err(INVALID);
        };
        *field = digest;
    }
    Ok(r)
}
#[cdk_rsx::query]
fn validate_release(version: u64, hash: Vec<u8>, size: u32, parts: Vec<Vec<u8>>) -> u8 {
    let caller = api::msg_caller();
    let a = Authority {
        caller,
        controller: api::is_controller(&caller),
    };
    match manifest(version, hash, size, parts) {
        Ok(r) => root::read(|app| app.book().validate_release(a, r))
            .err()
            .unwrap_or(0),
        Err(code) => code,
    }
}
#[cdk_rsx::update]
fn approve_release(version: u64, hash: Vec<u8>, size: u32, parts: Vec<Vec<u8>>) -> u8 {
    match manifest(version, hash, size, parts) {
        Ok(r) => step(api::msg_caller(), Step::Release(r)),
        Err(code) => code,
    }
}
#[cdk_rsx::update]
fn set_weight(target: Principal, weight: u32) -> u8 {
    step(api::msg_caller(), Step::Weight { target, weight })
}

// IC management uses Candid. Mutating operations use guaranteed-response
// calls and do not depend on a local timeout to classify finality.
async fn manage(method: &'static str, arg: impl CandidType, cycles: u128) -> Option<Vec<u8>> {
    let bytes = encode_one(arg).ok()?;
    let result = Call::unbounded_wait(Principal::management_canister(), method)
        .with_cycles(cycles)
        .with_response_limits(wire::Limits {
            bytes: 64 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(bytes)
        .await
        .ok()?;
    Some(result.into_bytes())
}

#[cdk_rsx::update]
async fn provision(id: u64, version: u64, weight: u32) -> u8 {
    let caller = api::msg_caller();
    let Some(c) = authorized(caller) else {
        return UNAUTHORIZED;
    };
    let Some(cycles) = api::cost_create_canister()
        .checked_add(START_BALANCE)
        .and_then(|v| u64::try_from(v).ok())
    else {
        return INVALID;
    };
    if job(id).is_none() && api::canister_cycle_balance() < u128::from(cycles) + START_BALANCE {
        return INSUFFICIENT;
    }
    let code = step(
        caller,
        Step::Create {
            id,
            version,
            weight,
            cycles,
        },
    );
    if code != 0 {
        return code;
    }
    let arg = ic::CreateCanisterArgs {
        settings: Some(ic::CanisterSettings {
            controllers: Some(vec![api::canister_self(), c.governance]),
            ..Default::default()
        }),
        sender_canister_version: Some(api::canister_version()),
    };
    let Some(bytes) = manage("create_canister", arg, cycles.into()).await else {
        return UNKNOWN;
    };
    let Ok(response) = decode_one::<ic::CreateCanisterResult>(&bytes) else {
        return UNKNOWN;
    };
    event(Event::Created {
        id,
        target: response.canister_id,
    })
}

#[cdk_rsx::update]
async fn upload_part(id: u64, index: u8, chunk: ic_wire::ByteBuf) -> u8 {
    let caller = api::msg_caller();
    if authorized(caller).is_none() {
        return UNAUTHORIZED;
    }
    if chunk.is_empty() || chunk.len() > CHUNK as usize {
        return INVALID;
    }
    let hash: [u8; 32] = Sha256::digest(chunk.as_slice()).into();
    let code = step(
        caller,
        Step::Chunk {
            id,
            index,
            hash,
            size: chunk.as_slice().len() as u32,
        },
    );
    if code != 0 {
        return code;
    }
    let target = job(id).expect("marked upload").target;
    let arg = ic::UploadChunkArgs {
        canister_id: target,
        chunk: chunk.into_vec(),
    };
    let Some(bytes) = manage("upload_chunk", arg, 0).await else {
        return UNKNOWN;
    };
    let Ok(reply) = decode_one::<ic::UploadChunkResult>(&bytes) else {
        return UNKNOWN;
    };
    if reply.hash != hash {
        return UNKNOWN;
    }
    event(Event::Uploaded {
        id,
        target,
        index,
        hash,
    })
}

#[cdk_rsx::update]
async fn install_pool(id: u64) -> u8 {
    let caller = api::msg_caller();
    let Some(config) = authorized(caller) else {
        return UNAUTHORIZED;
    };
    let Some(j) = job(id) else { return MISSING };
    let r = release();
    if j.phase != UPLOAD || j.next != r.parts {
        return CONFLICT;
    }
    if !config.ready || config.hash != j.hash {
        return DISABLED;
    }
    let Some(status) = management::status(j.target, config.governance).await else {
        return DISABLED;
    };
    if status.module_hash.is_some() {
        return CONFLICT;
    }
    let code = step(
        caller,
        Step::Install {
            id,
            target: j.target,
            before: status.version,
        },
    );
    if code != 0 {
        return code;
    }
    let chunk_hashes_list = r.hashes[..r.parts as usize]
        .iter()
        .map(|h| ic::ChunkHash { hash: h.to_vec() })
        .collect();
    let arg = ic::InstallChunkedCodeArgs {
        mode: ic::CanisterInstallMode::Install,
        target_canister: j.target,
        store_canister: None,
        chunk_hashes_list,
        wasm_module_hash: j.hash.to_vec(),
        // The approved pool's typed constructor takes one unit argument.
        arg: wire::encode(&((),), wire::DEFAULT_LIMITS).expect("pool constructor"),
        sender_canister_version: Some(api::canister_version()),
    };
    // Never equate the management reply or a transport error with success.
    // Read the exact digest, version and controllers from the management IC.
    let _ = manage("install_chunked_code", arg, 0).await;
    finish(caller, id).await
}

async fn finish(caller: Principal, id: u64) -> u8 {
    let Some(c) = authorized(caller) else {
        return UNAUTHORIZED;
    };
    let Some(j) = job(id) else { return MISSING };
    if j.phase != INSTALL_PENDING {
        return CONFLICT;
    }
    if !c.ready || c.hash != j.hash || cdk_rsx::dispatch::is_paused() {
        return DISABLED;
    }
    let Some(status) = management::status(j.target, c.governance).await else {
        return UNKNOWN;
    };
    if status.module_hash.as_deref() != Some(&j.hash[..]) || status.version <= j.before {
        return UNKNOWN;
    }
    if authorized(caller).is_none_or(|now| !now.ready || now.hash != j.hash)
        || job(id).is_none_or(|now| now.phase != INSTALL_PENDING)
    {
        return DISABLED;
    }
    // The pinned pool admits this exact controller/registry pair once.
    // Repeating the same pin cannot reinstall or activate the pool.
    let pinned = Call::bounded_wait(j.target, "authorize_registry")
        .change_timeout(30)
        .with_arg(api::canister_self())
        .await
        .ok()
        .and_then(|reply| reply.wire::<bool>().ok());
    if pinned != Some(true) {
        return UNKNOWN;
    }
    let Some(after) = management::status(j.target, c.governance).await else {
        return UNKNOWN;
    };
    if after.module_hash.as_deref() != Some(&j.hash[..]) {
        return UNKNOWN;
    }
    let checked = Checked {
        id: j.target,
        hash: j.hash,
        governance: c.governance,
    };
    step(
        caller,
        Step::Finish {
            id,
            checked,
            after: after.version,
        },
    )
}

#[cdk_rsx::update]
async fn recover_provision(id: u64) -> u8 {
    let caller = api::msg_caller();
    if authorized(caller).is_none() {
        return UNAUTHORIZED;
    }
    let Some(j) = job(id) else { return MISSING };
    match j.phase {
        CHUNK_PENDING => {
            let Some(bytes) = manage(
                "stored_chunks",
                ic::CanisterIdRecord {
                    canister_id: j.target,
                },
                0,
            )
            .await
            else {
                return UNKNOWN;
            };
            let Ok(saved) = decode_one::<ic::StoredChunksResult>(&bytes) else {
                return UNKNOWN;
            };
            let hash = release().hashes[j.next as usize];
            if !saved.iter().any(|entry| entry.hash == hash) {
                return UNKNOWN;
            }
            event(Event::Uploaded {
                id,
                target: j.target,
                index: j.next,
                hash,
            })
        }
        INSTALL_PENDING => finish(caller, id).await,
        CREATED_PENDING => UNKNOWN,
        _ => CONFLICT,
    }
}
