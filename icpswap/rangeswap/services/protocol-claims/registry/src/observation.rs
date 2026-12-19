//! One history vocabulary on twenty-three independently pinned pool images. Reading a mode, an order flag or
//! a caller's role alone cannot identify the registry command. Only the
//! original identity record appended after our exclusive lock can do so.
use crate::{
    book::{governance::*, *},
    management, record, root,
};
use cdk_rsx::{Principal, api, call::Call, wire};
use cdk_rsx_rechain::{GetBlocksResult, LibraryError, RecordContract, block};
use serde::{Deserialize, Serialize};

// Verified using the precise Action/Control declarations for each image.
// A different module cannot opt in by claiming a version.
pub(crate) const EXPANDED6: [u8; 32] = [
    0xc8, 0xff, 0xbf, 0xe1, 0xc1, 0xe7, 0x6e, 0xb1, 0x52, 0x2f, 0x12, 0x72, 0x45, 0x6a, 0x74, 0xe6,
    0x18, 0x25, 0x03, 0x74, 0xd4, 0xa8, 0x20, 0xad, 0x64, 0x8f, 0xc7, 0x42, 0x30, 0x73, 0x60, 0x15,
];

pub(crate) const CANDIDATE8: [u8; 32] = [
    0x0f, 0xc2, 0xf5, 0x0b, 0x10, 0xf9, 0xc4, 0x8e, 0xb9, 0x5a, 0x6c, 0xff, 0x45, 0x5f, 0xf9, 0xc3,
    0x75, 0x7e, 0x48, 0x69, 0x04, 0x60, 0x77, 0xb1, 0xdf, 0x93, 0x73, 0x98, 0x99, 0xbd, 0xab, 0x4b,
];
pub(crate) const CANDIDATE9: [u8; 32] = [
    0xb4, 0x10, 0x4e, 0x86, 0x49, 0x87, 0x65, 0x8a, 0xdf, 0x6e, 0x81, 0xc0, 0xfc, 0x3d, 0x06, 0x4c,
    0xeb, 0x98, 0xa5, 0xaa, 0xd4, 0x7c, 0x6d, 0xfc, 0x1b, 0x52, 0x44, 0x8d, 0x02, 0x41, 0xdd, 0x9b,
];

// Build prepared with --upgrade-from the original candidate8 manifest.
pub(crate) const UPGRADE89: [u8; 32] = [
    0xe0, 0xa9, 0xd6, 0x90, 0x6b, 0x1b, 0xbf, 0xb2, 0xee, 0xe9, 0x33, 0xcb, 0x52, 0x1e, 0x9a, 0x79,
    0x10, 0x4e, 0x64, 0x9c, 0x06, 0xed, 0x81, 0xff, 0x57, 0x13, 0x29, 0xe0, 0xb7, 0x0b, 0x0b, 0x2f,
];

// Same source, separately prepared images. Only UPGRADE910 carries
// an upgrade receipt against the original candidate9 build.
pub(crate) const CANDIDATE10: [u8; 32] = [
    0x56, 0x2c, 0x6c, 0x26, 0xd8, 0xb8, 0x07, 0x83, 0x07, 0xdd, 0xc8, 0xec, 0xa8, 0x34, 0xab, 0xe6,
    0x39, 0x3d, 0xa2, 0x5e, 0x9e, 0x5f, 0x45, 0xed, 0xd9, 0x9f, 0x40, 0x2e, 0x8a, 0x92, 0x4b, 0xa1,
];
pub(crate) const UPGRADE910: [u8; 32] = [
    0xc1, 0xf8, 0x08, 0x24, 0xe0, 0x10, 0xaf, 0xd5, 0x9b, 0xe5, 0xaa, 0x6b, 0xb0, 0x9d, 0x99, 0x23,
    0xdf, 0x60, 0x14, 0xdf, 0x43, 0xbc, 0xe3, 0x7c, 0x3f, 0xd0, 0x06, 0xc6, 0x5a, 0xd1, 0x55, 0x88,
];

// Independent builds against the exact supported tenth-build predecessors.
pub(crate) const CANDIDATE11: [u8; 32] = [
    0x68, 0x8a, 0xb8, 0xd9, 0x62, 0x8f, 0x03, 0xc4, 0xc0, 0x90, 0xcf, 0x2c, 0xbb, 0xdf, 0xa8, 0xc2,
    0x55, 0x9d, 0xd5, 0xc3, 0x36, 0x7b, 0x92, 0x5d, 0xad, 0x6e, 0x57, 0xe0, 0xc9, 0xdc, 0x22, 0xc0,
];
pub(crate) const UPGRADE1011: [u8; 32] = [
    0x92, 0x51, 0xec, 0x42, 0x52, 0x60, 0xa4, 0x7f, 0x4a, 0xee, 0x34, 0x94, 0x6e, 0x59, 0xc9, 0xf2,
    0x4f, 0x9b, 0x3d, 0xf5, 0xe9, 0xfe, 0xfd, 0xd0, 0xd2, 0xcd, 0x2e, 0x95, 0x25, 0xf5, 0xe1, 0xfd,
];
pub(crate) const UPGRADE911: [u8; 32] = [
    0x02, 0x0c, 0x8a, 0x34, 0x7d, 0x05, 0x51, 0xc0, 0x4c, 0x84, 0x0f, 0x77, 0x03, 0x9c, 0xd0, 0x0b,
    0x4f, 0x20, 0x64, 0xa0, 0x79, 0x8f, 0x37, 0xc6, 0xf9, 0xf8, 0x4a, 0xaf, 0x30, 0x0f, 0x5b, 0xa5,
];

// Distinct approved build 12 images, each prepared against one predecessor.
pub(crate) const CANDIDATE12: [u8; 32] = [
    0x14, 0xc1, 0xf5, 0x8b, 0x19, 0x1a, 0x7f, 0xe7, 0x28, 0x18, 0x97, 0xd0, 0x70, 0x12, 0xe1, 0xe8,
    0x44, 0xfc, 0x5c, 0xb3, 0x90, 0x47, 0x50, 0x37, 0xbd, 0xdb, 0x1e, 0xbb, 0x17, 0x33, 0x09, 0x6a,
];
pub(crate) const UPGRADE1112: [u8; 32] = [
    0xe8, 0x15, 0x2a, 0x64, 0x9c, 0xa1, 0x22, 0xa5, 0x50, 0x19, 0x23, 0xff, 0xf5, 0x52, 0xb5, 0x1d,
    0x77, 0x3d, 0x3d, 0xe4, 0x43, 0x2f, 0xef, 0xac, 0xe2, 0xb7, 0xac, 0x38, 0xc0, 0x77, 0x5f, 0x25,
];
pub(crate) const UPGRADE101112: [u8; 32] = [
    0xbb, 0x9f, 0xa5, 0x63, 0x4c, 0xac, 0x3d, 0xdc, 0xca, 0xda, 0x8f, 0x21, 0xfd, 0x37, 0x49, 0x58,
    0x6f, 0xfd, 0x27, 0x3d, 0x06, 0x10, 0x99, 0xd4, 0x5f, 0x45, 0xc5, 0x18, 0x27, 0x74, 0x12, 0x70,
];
pub(crate) const UPGRADE91112: [u8; 32] = [
    0x47, 0x07, 0xdf, 0xfe, 0xd1, 0x1b, 0x9b, 0x03, 0x06, 0xca, 0x79, 0x15, 0xff, 0xc8, 0x49, 0xf0,
    0x21, 0x2a, 0x12, 0x67, 0xfc, 0x88, 0x33, 0x18, 0x69, 0x8b, 0x5b, 0xfa, 0xbd, 0xfa, 0x87, 0x3e,
];

// Distinct approved build 13 images, each prepared against one predecessor.
pub(crate) const CANDIDATE13: [u8; 32] = [
    0xb0, 0x13, 0x8e, 0x92, 0x89, 0xf0, 0xba, 0x4e, 0xa0, 0x6e, 0xd9, 0xfb, 0x55, 0x35, 0xa6, 0xa2,
    0xab, 0x43, 0xe9, 0x89, 0xa9, 0xc6, 0x65, 0xe6, 0x33, 0x60, 0x06, 0xfa, 0x34, 0x15, 0x07, 0x11,
];
pub(crate) const UPGRADE1213: [u8; 32] = [
    0xf5, 0x4b, 0x24, 0x7e, 0x3f, 0x65, 0xcc, 0x3b, 0xc3, 0x97, 0xfd, 0xe6, 0x18, 0x21, 0x0c, 0x7d,
    0xec, 0xa5, 0x3d, 0xd3, 0x02, 0x6a, 0x33, 0x73, 0xa2, 0xfe, 0x6c, 0xdd, 0x97, 0x0c, 0xfc, 0x8b,
];
pub(crate) const UPGRADE111213: [u8; 32] = [
    0x4a, 0x17, 0x79, 0x50, 0x3c, 0xf0, 0x39, 0x30, 0x85, 0x7e, 0xee, 0x7c, 0x17, 0x11, 0x28, 0xf6,
    0xe5, 0xe4, 0x99, 0x39, 0xab, 0x38, 0xa7, 0xa0, 0xa1, 0xc3, 0x42, 0xfb, 0x1f, 0x02, 0xc3, 0x65,
];
pub(crate) const UPGRADE10111213: [u8; 32] = [
    0x78, 0x94, 0x72, 0x8e, 0x3c, 0x82, 0x08, 0xe5, 0x35, 0xde, 0xc7, 0x4a, 0xad, 0x1c, 0x47, 0xc2,
    0x22, 0xa7, 0x8c, 0xb5, 0x50, 0x29, 0x7c, 0xe1, 0xb1, 0x99, 0xc8, 0x6a, 0xaf, 0x6c, 0x43, 0x93,
];
pub(crate) const UPGRADE9111213: [u8; 32] = [
    0xcf, 0x91, 0x14, 0xe3, 0x97, 0x07, 0xad, 0x1c, 0xce, 0x04, 0xfc, 0x8f, 0x1f, 0x45, 0x16, 0x9a,
    0xdb, 0x13, 0xd2, 0xa8, 0xe9, 0x08, 0x5e, 0x6b, 0xc0, 0x23, 0x09, 0xfb, 0xab, 0x03, 0x64, 0x14,
];

// Build 14 fresh and direct KEEP are byte-identical. Every live change still requires Upgrade mode.
pub(crate) const CANDIDATE14: [u8; 32] = [
    0xab, 0x4d, 0x59, 0x3b, 0xed, 0x33, 0x30, 0x27, 0x74, 0x38, 0x6b, 0x24, 0x9e, 0x35, 0xf2, 0x17,
    0x5e, 0x1c, 0x48, 0xed, 0xf7, 0xac, 0xfa, 0x6c, 0xee, 0x01, 0xa4, 0xc9, 0xc1, 0xb8, 0x13, 0x69,
];
pub(crate) const UPGRADE121314: [u8; 32] = [
    0xc1, 0x4d, 0x69, 0x3c, 0xcb, 0xe8, 0x7c, 0x07, 0x97, 0xd2, 0xc3, 0xad, 0x08, 0x8a, 0xbb, 0xe9,
    0xeb, 0x74, 0xc9, 0x8b, 0xfe, 0x2c, 0xff, 0xa6, 0x72, 0x93, 0x18, 0x95, 0xc2, 0xf9, 0x20, 0x57,
];
pub(crate) const UPGRADE11121314: [u8; 32] = [
    0xb1, 0xc5, 0x60, 0x11, 0x1f, 0x42, 0xe7, 0xdc, 0x96, 0x9f, 0xef, 0x93, 0x76, 0x40, 0xbd, 0xb7,
    0xab, 0xa9, 0x45, 0xa0, 0x88, 0xd5, 0xd2, 0x93, 0xcf, 0x15, 0x8a, 0x44, 0xc4, 0x68, 0xc6, 0xc3,
];
pub(crate) const UPGRADE1011121314: [u8; 32] = [
    0x02, 0x1d, 0x5b, 0x73, 0x93, 0x8f, 0xcc, 0x65, 0xdd, 0xd3, 0xce, 0xb9, 0xee, 0xda, 0x34, 0x3c,
    0x68, 0x8b, 0x5c, 0x37, 0x23, 0x1c, 0xa5, 0x21, 0xe7, 0xfe, 0x88, 0x83, 0x59, 0x98, 0xbb, 0x80,
];
pub(crate) const UPGRADE911121314: [u8; 32] = [
    0x04, 0xe9, 0x3e, 0x79, 0xe5, 0xa9, 0xcc, 0xa7, 0x01, 0xa4, 0xc4, 0x37, 0xef, 0x95, 0x2b, 0xad,
    0x31, 0xbe, 0xd4, 0x46, 0x71, 0x62, 0x5d, 0xc6, 0x9d, 0x5f, 0xf4, 0xe1, 0x06, 0xa4, 0xff, 0xdf,
];
// Build 15 fresh and C14 KEEP share one digest. Only C14 may rotate to it.
pub(crate) const CANDIDATE15: [u8; 32] = [
    0x6d, 0x36, 0x20, 0x11, 0x2e, 0xd5, 0x31, 0xfc, 0x98, 0x9d, 0xa1, 0x54, 0x85, 0xdf, 0xb9, 0xa8,
    0x4f, 0x9c, 0x99, 0xf8, 0x80, 0x33, 0xe2, 0x74, 0xdd, 0x06, 0x59, 0xf5, 0xc0, 0x11, 0xe0, 0x69,
];

// Reviewed inert predecessors used by the original local rehearsal.
// Neither of these images receives history observation privileges.
pub(crate) const FIXTURE8: [u8; 32] = [
    0x28, 0xe0, 0x0e, 0x83, 0x08, 0x6b, 0x51, 0x8b, 0x7e, 0xa3, 0xf7, 0x90, 0x8a, 0x73, 0xff, 0x07,
    0xc2, 0x9c, 0x48, 0xa5, 0xa9, 0x57, 0x8c, 0x66, 0xef, 0xa8, 0x0e, 0x95, 0x50, 0x30, 0xc5, 0x8c,
];
pub(crate) const FIXTURE9: [u8; 32] = [
    0x2d, 0x26, 0x7e, 0x92, 0xb2, 0x8b, 0x46, 0xc9, 0xe2, 0x0e, 0x5d, 0x5e, 0x1f, 0x50, 0x68, 0x79,
    0x1c, 0x04, 0xc8, 0xfc, 0x78, 0x25, 0xaf, 0x5d, 0x10, 0x23, 0xa7, 0xe3, 0x73, 0xaa, 0x52, 0x4e,
];

pub(crate) fn supports(hash: [u8; 32]) -> bool {
    matches!(
        hash,
        EXPANDED6
            | CANDIDATE8
            | CANDIDATE9
            | UPGRADE89
            | CANDIDATE10
            | UPGRADE910
            | CANDIDATE11
            | UPGRADE1011
            | UPGRADE911
            | CANDIDATE12
            | UPGRADE1112
            | UPGRADE101112
            | UPGRADE91112
            | CANDIDATE13
            | UPGRADE1213
            | UPGRADE111213
            | UPGRADE10111213
            | UPGRADE9111213
            | CANDIDATE14
            | CANDIDATE15
            | UPGRADE121314
            | UPGRADE11121314
            | UPGRADE1011121314
            | UPGRADE911121314
    )
}

// Exact admission rule. A witnessed fresh release cannot substitute for
// a KEEP artifact or for the predecessor used to prepare that artifact.
pub(crate) fn live_pair(from: [u8; 32], to: [u8; 32]) -> bool {
    matches!(
        (from, to),
        (FIXTURE8, CANDIDATE8)
            | (FIXTURE9, CANDIDATE9)
            | (CANDIDATE8, UPGRADE89)
            | (CANDIDATE9, UPGRADE910)
            | (CANDIDATE10, UPGRADE1011)
            | (UPGRADE910, UPGRADE911)
            | (CANDIDATE11, UPGRADE1112)
            | (UPGRADE1011, UPGRADE101112)
            | (UPGRADE911, UPGRADE91112)
            | (CANDIDATE12, UPGRADE1213)
            | (UPGRADE1112, UPGRADE111213)
            | (UPGRADE101112, UPGRADE10111213)
            | (UPGRADE91112, UPGRADE9111213)
            | (CANDIDATE13, CANDIDATE14)
            | (CANDIDATE14, CANDIDATE15)
            | (UPGRADE1213, UPGRADE121314)
            | (UPGRADE111213, UPGRADE11121314)
            | (UPGRADE10111213, UPGRADE1011121314)
            | (UPGRADE9111213, UPGRADE911121314)
    )
}

// The original journal accepted broader candidate8/9 source classes.
// Preserve those facts on replay only.
pub(crate) fn upgrade_target(from: [u8; 32], to: [u8; 32]) -> bool {
    matches!(to, CANDIDATE8 | CANDIDATE9) || live_pair(from, to)
}

#[derive(cdk_rsx::WireType, Serialize, Deserialize)]
enum HistoryError {
    InvalidPageSize,
    History(LibraryError),
}

#[allow(dead_code)]
#[derive(Serialize)]
enum PoolAction {
    Configure,
    Mode(Principal, u8),
    Refresh,
    ReturnRefused,
    Govern { actor: Principal, change: Control },
}
#[allow(dead_code)]
#[derive(Serialize)]
enum Control {
    Pin,
    Activate,
    Retire,
    Rule { principal: Principal, role: u8 },
    Receiver,
    Orders(bool),
}

fn expected(p: Proposal, registry: Principal) -> Option<Vec<u8>> {
    let command = match p.op {
        MODE => PoolAction::Mode(registry, p.value),
        ACCESS => PoolAction::Govern {
            actor: registry,
            change: Control::Rule {
                principal: p.subject,
                role: p.value,
            },
        },
        ORDERS => PoolAction::Govern {
            actor: registry,
            change: Control::Orders(p.value == 1),
        },
        _ => return None,
    };
    block::encode(&command).ok()
}

async fn page(target: Principal, start: u64) -> Option<GetBlocksResult> {
    let reply = Call::bounded_wait(target, "history_page")
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 16 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .with_args(&(start, 1u8))
        .await
        .ok()?;
    let result = reply
        .wire::<Result<GetBlocksResult, HistoryError>>()
        .ok()?
        .ok()?;
    (result.chain == 0).then_some(result)
}
pub(super) async fn cursor(pool: Principal) -> Option<u64> {
    let result = page(pool, u64::MAX).await?;
    (result.blocks.is_empty() && result.log_length > 0 && result.log_length < 4_000_000)
        .then_some(result.log_length)
}

fn extract(
    result: GetBlocksResult,
    target: Principal,
    index: u64,
    command: &[u8],
) -> Option<[u8; 32]> {
    if result.chain != 0 || result.blocks.len() != 1 || index >= result.log_length {
        return None;
    }
    let service = result.blocks.into_iter().next()?;
    let block = service.block.into_original().ok()?;
    let c = &block.header.context;
    if service.id != index
        || c.index != index
        || c.source != target
        || c.genesis != [0x51; 32]
        || c.chain != 0
        || c.contract != RecordContract::IDENTITY
        || !block.header.read_policy.is_empty()
        || block.payload != command
    {
        return None;
    }
    Some(block.hash())
}

pub(super) async fn confirm(
    caller: Principal,
    p: Proposal,
    i: usize,
    pinned: Checked,
    index: u64,
) -> bool {
    if !supports(pinned.hash) {
        return false;
    }
    let target = pinned.id;
    let Some(command) = expected(p, api::canister_self()) else {
        return false;
    };
    let Some(result) = page(target, index).await else {
        return false;
    };
    let Some(digest) = extract(result, target, index, &command) else {
        return false;
    };
    let owner = root::read(|a| a.book().metadata()).governance;
    let Some(checked) = management::inspect(target, owner).await else {
        return false;
    };
    if checked.hash != pinned.hash || checked.governance != pinned.governance {
        return false;
    }
    record(Action::BatchObserved {
        auth: Authority {
            caller,
            controller: api::is_controller(&caller),
        },
        id: p.id,
        step: i as u8,
        checked,
        index,
        digest,
    }) == 0
}

#[cdk_rsx::dto]
pub struct Observation {
    pub floor: u64,
    pub observed: Option<u64>,
}

#[cdk_rsx::query]
fn batch_observation(id: u64, step: u8) -> Option<Observation> {
    let caller = api::msg_caller();
    let b = root::read(|a| {
        a.book().batch(
            Authority {
                caller,
                controller: api::is_controller(&caller),
            },
            id,
        )
    })?;
    let i = step as usize;
    if i >= b.plan.n as usize || b.floor[i] == 0 {
        return None;
    }
    Some(Observation {
        floor: b.floor[i],
        observed: (b.observed[i] != 0).then_some(b.observed[i]),
    })
}

#[cdk_rsx::update]
async fn reconcile_control(id: u64, step: u8, index: u64) -> bool {
    let caller = api::msg_caller();
    let auth = Authority {
        caller,
        controller: api::is_controller(&caller),
    };
    let governor = root::read(|a| a.book().metadata()).governance;
    if !valid(caller) || (!auth.controller && caller != governor) || cdk_rsx::dispatch::is_paused()
    {
        return false;
    }
    let Some(b) = root::read(|a| a.book().batch(auth, id)) else {
        return false;
    };
    let i = step as usize;
    if i >= b.plan.n as usize || b.states[i] != SENT || b.floor[i] == 0 || index < b.floor[i] {
        return false;
    }
    let Some(pool) = root::read(|a| a.book().by_creation(b.plan.targets[i])) else {
        return false;
    };
    if pool.phase != ACTIVE || !supports(pool.hash) {
        return false;
    }
    let Some(check) = management::inspect(pool.id, governor).await else {
        return false;
    };
    if check.hash != pool.hash {
        return false;
    }
    confirm(caller, b.plan, i, check, index).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_requires_an_original_event_from_the_exact_peer_and_actor() {
        let reg = Principal::from_slice(&[11, 1]);
        let pool = Principal::from_slice(&[12, 1]);
        let other = Principal::from_slice(&[13, 1]);
        let p = Proposal::new(1, 8, MODE, 0, Principal::anonymous(), &[4], &[33]).unwrap();
        let wanted = expected(p, reg).unwrap();
        let record = block::Block {
            header: block::RecordHeader {
                format: block::RECORD_FORMAT,
                read_policy: vec![],
                context: block::RecordContext {
                    source: pool,
                    genesis: [0x51; 32],
                    chain: 0,
                    index: 7,
                    phash: Some([10; 32]),
                    committed_at_ns: 66,
                    contract: RecordContract::IDENTITY,
                    blinding_epoch: 0,
                },
            },
            payload: wanted.clone(),
            opening: [0; 32],
        };
        let row = block::ServiceBlock {
            id: 7,
            block: record.read_view(block::ReadDecision::Original),
        };
        let page = GetBlocksResult {
            chain: 0,
            log_length: 8,
            blocks: vec![row],
        };
        assert_eq!(extract(page.clone(), pool, 7, &wanted), Some(record.hash()));
        assert!(extract(page.clone(), other, 7, &wanted).is_none());
        assert!(extract(page.clone(), pool, 8, &wanted).is_none());
        assert!(extract(page.clone(), pool, 7, &expected(p, other).unwrap()).is_none());
        assert!(
            extract(
                page.clone(),
                pool,
                7,
                &expected(Proposal { value: 1, ..p }, reg).unwrap()
            )
            .is_none()
        );
        let mut hidden = page.clone();
        hidden.blocks[0].block.disclosure = block::Disclosure::Restricted;
        assert!(extract(hidden, pool, 7, &wanted).is_none());
        let mut mismatched = page;
        mismatched.blocks[0].block.payload_commitment[0] ^= 1;
        assert!(extract(mismatched, pool, 7, &wanted).is_none());
    }
}
