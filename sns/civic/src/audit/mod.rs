//! Every economic action prepares the owner's state and its quota together.
//! Only Rechain can commit the pair, after admission of the public record.
pub mod memory;

use crate::root;
use cdk_rsx_reactor::{Error, Result as Frame};
use cdk_rsx_rechain::{
    Chain, ChainConfig, DispatchError, GetBlocksResult, Limits, ReadContext, RecordContext,
    RecordContract, RecordedPayload, Stats, TransactionRange, wire,
};
use cdk_rsx_store::{
    Detached, Scope,
    reducer::{Commit, pure},
};
use memory::current::{self as Mem, Quota};
use sha2::{Digest, Sha256};
use std::marker::PhantomData;

const MAX_RECORDS: u64 = 250_000;
const COUNCIL_RECORDS: u64 = 2_100_000;
fn record_limit(chain: u8) -> u64 {
    if chain == 1 {
        COUNCIL_RECORDS
    } else {
        MAX_RECORDS
    }
}
// Per-role capacity left for a first orderly exit for every active neuron.
// Retry and surplus traffic may never spend this headroom.
pub(crate) const COUNCIL_EXIT_SLOTS: u64 = 5 * crate::types::MAX_NEURONS;
pub(crate) const FUNDS_EXIT_SLOTS: u64 = 4 * crate::types::MAX_NEURONS;
pub(crate) const SWAP_FUNDS_SLOTS: u64 = 6 * crate::types::MAX_NEURONS + 2;

const BYTES_PER_RECORD: u64 = 1024;
const PAYLOAD_LEN: u32 = 50;

#[cdk_rsx::service(memory=Mem,view=View)]
pub(crate) struct Reserve;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> cdk_rsx_store::Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Mem::Data::default())
}

pub(crate) trait Record: serde::Serialize {
    const ID: u8;
    // Kind, public object identifier and net change in future slots.
    fn metadata(&self) -> (u8, u64, i32);
}

struct Stream<C>(PhantomData<C>);

fn payload<C: Record>(action: &C) -> Result<Vec<u8>, String> {
    let (kind, id, delta) = action.metadata();
    let mut buffer = Vec::with_capacity(PAYLOAD_LEN as usize);
    buffer.extend_from_slice(b"CIV\x01");
    buffer.extend_from_slice(&[C::ID, kind]);
    buffer.extend_from_slice(&id.to_be_bytes());
    buffer.extend_from_slice(&delta.to_be_bytes());
    let digest = Sha256::new()
        .chain_update(b"civic/action/v1\0")
        .chain_update(&buffer[4..])
        .chain_update(postcard::to_allocvec(action).map_err(|e| e.to_string())?)
        .finalize();
    buffer.extend_from_slice(&digest);
    Ok(buffer)
}

impl<C: Record> Chain for Stream<C> {
    const ID: u8 = C::ID;
    type Action = C;
    const CONTRACT: RecordContract = RecordContract {
        schema_id: [0xc1; 32],
        record_hook_id: [0xc2; 32],
        ..RecordContract::IDENTITY
    };
    fn record(action: &C, _: &RecordContext, _: &[u8]) -> Result<RecordedPayload, String> {
        payload(action).map(RecordedPayload::new)
    }
}

fn domain<C: Record>(
    source: cdk_rsx::Principal,
    name: &'static str,
    description: &'static str,
) -> ChainConfig<'static> {
    ChainConfig::of::<Stream<C>>(
        name,
        description,
        Limits {
            record: true,
            max_payload_bytes: PAYLOAD_LEN,
            max_local_records: record_limit(C::ID),
            max_local_bytes: record_limit(C::ID) * BYTES_PER_RECORD,
        },
    )
    .with_domain(source, [0x90 + C::ID; 32])
}
pub(crate) fn config(source: cdk_rsx::Principal) -> [ChainConfig<'static>; 5] {
    [
        domain::<crate::council::Command>(source, "council", "Governance, stake and voting"),
        domain::<crate::swap::Command>(source, "swap", "Sale participation and settlement"),
        domain::<crate::funds::Command>(source, "funds", "Payment holds and receipts"),
        domain::<crate::grants::Command>(source, "grants", "Treasury commitments and grants"),
        domain::<crate::upgrades::Command>(source, "upgrades", "Registered application upgrades"),
    ]
}

fn prepare<C: Record>(data: &Mem::Data, action: &C) -> Result<(usize, Quota), String> {
    let i = usize::from(C::ID - 1);
    let mut q = data.chains[i];
    q.written = q.written.checked_add(1).ok_or("history counter overflow")?;
    let (kind, _, delta) = action.metadata();
    q.pending = q
        .pending
        .checked_add_signed(i64::from(delta))
        .ok_or("invalid history reservation")?;
    // Honor existing reservations at either watermark. Council 6 starts
    // dissolution, 80/81 hold the fees and payout. Funds 2 and 6 are Swap and Governance resends.
    let limit = record_limit(C::ID);
    let ceiling = match (C::ID, kind) {
        (_, _) if delta < 0 => limit,
        (1, 6 | 80 | 81) => limit,
        (1, _) => limit - COUNCIL_EXIT_SLOTS,
        (3, 2 | 7 | 8) => limit - SWAP_FUNDS_SLOTS,
        (3, 6 | 10 | 12) => limit - FUNDS_EXIT_SLOTS,
        _ => limit,
    };
    if q.written > ceiling || q.pending > ceiling - q.written {
        return Err("history full, reserved outcomes only".into());
    }
    Ok((i, q))
}
fn apply(data: &mut Mem::Data, (index, q): (usize, Quota)) {
    data.chains[index] = q
}

pub(crate) struct Log<'a, 's> {
    pub(crate) swap: crate::swap::View<'a, Scope<'s>>,
    pub(crate) history: cdk_rsx_rechain::View<'a, Scope<'s>>,
    pub(crate) reserve: View<'a, Scope<'s>>,
}
impl Log<'_, '_> {
    fn quota(&self, chain: u8) -> Frame<Quota> {
        let stats = self
            .history
            .stats(chain)?
            .ok_or(Error::Corrupt("unknown history"))?;
        let q = self.reserve.memory.read()?.chains[usize::from(chain - 1)];
        if !stats.recorded
            || stats.next_index != q.written
            || stats.local_bytes > q.written * BYTES_PER_RECORD
        {
            return Err(Error::Corrupt("history capacity mismatch"));
        }
        Ok(q)
    }
    pub(crate) fn available(&self, chain: u8, count: u64) -> Frame<bool> {
        let q = self.quota(chain)?;
        Ok(count <= record_limit(chain) - q.written - q.pending)
    }
    pub(crate) fn dispatch<C: Record, R: Commit<C, Error = String>>(
        self,
        action: &C,
        business: R,
    ) -> Frame<Result<u64, String>> {
        let q = self.quota(C::ID)?;
        if C::ID == 3 && matches!(action.metadata().0, 2 | 7 | 8) {
            // Reserve a first attempt even for a ticket depositor who lost
            // the final seat. This additional floor is zero on older sales.
            let extra = self.swap.select(|data| data.refund_room())?;
            if extra > 0 && MAX_RECORDS - q.written - q.pending <= SWAP_FUNDS_SLOTS + extra {
                return Ok(Err("history space reserved for ticket refunds".into()));
            }
        }
        let capacity = pure(self.reserve.memory, prepare::<C>, apply);
        let tree = cdk_rsx_rechain::reducer::recorded::<Stream<C>, _>((business, capacity));
        Ok(self
            .history
            .dispatch::<Stream<C>, _>(action, &tree, 0, |_, _| Ok(()))?
            .map_err(|e| match e {
                DispatchError::App(reason) => reason,
                DispatchError::Rechain(err) => format!("history unavailable {err:?}"),
            }))
    }
}

#[macro_export]
macro_rules! owner {
    ($owner:ident,$service:ident,$id:literal) => {
        pub mod memory;
        use memory::current as OwnerMemory;
        #[cdk_rsx::service(memory=OwnerMemory,view=View)]
        pub(crate) struct $service;

        pub(crate) fn create<'s>(
            scope: &cdk_rsx_store::Scope<'s>,
        ) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
            scope.create(&OwnerMemory::KEY, OwnerMemory::Data::default())
        }

        impl $crate::audit::Record for Command {
            const ID: u8 = $id;
            fn metadata(&self) -> (u8, u64, i32) {
                audit(self)
            }
        }
        impl<A: cdk_rsx_store::Access> View<'_, A> {
            pub(crate) fn select<T>(
                &self,
                f: impl FnOnce(&OwnerMemory::Data) -> T,
            ) -> cdk_rsx_reactor::Result<T> {
                let state = self.memory.read()?;
                Ok(f(&state))
            }
        }
        impl View<'_, cdk_rsx_store::Scope<'_>> {
            pub(crate) fn dispatch(
                &self,
                log: $crate::audit::Log<'_, '_>,
                action: &Command,
            ) -> cdk_rsx_reactor::Result<core::result::Result<u64, String>> {
                let business = cdk_rsx_store::reducer::pure(self.memory, decide, apply);
                log.dispatch(action, business)
            }
        }
    };
}

#[cdk_rsx::query]
fn history_stats(chain: u8) -> Option<Stats> {
    root::read(|app| app.history().stats(chain))
}

#[cdk_rsx::query]
fn history_page(chain: u8, start: u64, size: u8) -> Result<GetBlocksResult, String> {
    if !(1..=16).contains(&size) {
        return Err("page size must be 1..16".into());
    }
    let range = TransactionRange {
        start,
        length: u64::from(size),
    };
    root::read(|app| {
        Ok(app
            .history()
            .get_blocks(chain, &[range], &ReadContext::from_system())?
            .map_err(|e| format!("{e:?}")))
    })
}

#[cdk_rsx::query]
fn certified_tip(chain: u8) -> Result<Option<wire::DataCertificate>, wire::ChainError> {
    cdk_rsx_rechain::ic::get_tip_certificate(Some(chain))
}

#[cdk_rsx::dto]
pub struct Capacity {
    pub written: u64,
    pub reserved: u64,
    pub remaining: u64,
}

#[cdk_rsx::query]
fn history_capacity(chain: u8) -> Option<Capacity> {
    if !(1..=5).contains(&chain) {
        return None;
    }
    root::read(|app| {
        let q = app.reserve().memory.read()?.chains[usize::from(chain - 1)];
        Ok(Some(Capacity {
            written: q.written,
            reserved: q.pending,
            remaining: record_limit(chain) - q.written - q.pending,
        }))
    })
}

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) fn council_counters() -> (u64, u64) {
    let q = root::with(|app| app.audit().quota(1));
    (q.written, q.pending)
}
