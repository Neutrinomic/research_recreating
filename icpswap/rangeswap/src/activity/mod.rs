//! A fill is recorded in its committing turn. Delivery has its own update,
//! mailbox and receipt. None of those handlers can issue a payment.
mod batch;
pub mod memory;
mod transport;

use crate::root;
use cdk_rsx::{Principal, api};
use cdk_rsx_reactor::{
    Address, Context, Decision, Outcome, Priority, ReactorView, Result, WorkPriority,
    typed::Endpoint,
};
use cdk_rsx_store::{Detached, Result as StoreResult, Scope};
use memory::current as Mem;
pub(crate) use memory::current::FillRecord;
pub(crate) use transport::Host;

// The consumer's business receipt echoes the exact committed projection.
// The authenticated pool and the 1-based position identify a fill, even
// when consecutive trades happen to have identical amounts.
type Notice = (u64, FillRecord);
const FILL: Endpoint<Notice, Notice> = Endpoint::new("rangeswap.fill.v1");

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Activity;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> StoreResult<Detached<'s, Mem::Memory>> {
    scope.create(
        &Mem::KEY,
        Mem::Data {
            peer: Principal::anonymous(),
            consumer: false,
            count: 0,
            records: Default::default(),
            confirmed: 0,
            pending: 0,
            address: Address {
                canister: Principal::anonymous(),
                id: 0,
            },
        },
    )
}

impl FillRecord {
    fn valid(&self) -> bool {
        self.gross != 0
            && self.gross >= self.minimum
            && self.effective > self.swap_fee
            && self.effective.checked_add(self.residual) == Some(self.requested)
    }
}

impl Mem::Data {
    fn record(&self, sequence: u64) -> Option<FillRecord> {
        if !(1..=self.count).contains(&sequence) {
            return None;
        }
        self.records.get(&sequence).copied()
    }

    fn configured(&self) -> bool {
        self.peer != Principal::anonymous()
    }

    fn push(&mut self, fill: FillRecord) {
        // Every admitted operation reserves one such slot for its lifetime.
        // No network state, ACK or delivery backlog affects this bound.
        assert!(self.records.insert(self.count + 1, fill).is_none());
        self.count += 1;
    }

    fn trusted(&self, context: &Context) -> bool {
        self.consumer
            && self.peer == context.peer
            && context.origin.issuer == self.peer
            && context.origin.caller == self.peer
            && context.priority == Priority::Maintenance
            && context
                .request
                .is_some_and(|address| address.canister == self.peer)
    }

    fn accept(&mut self, context: Context, notice: Notice) -> Decision<Notice> {
        let (sequence, fill) = notice;
        if !self.trusted(&context)
            || context.origin.operation != sequence.to_be_bytes()
            || !(1..=crate::book::MAX_ORDINARY as u64).contains(&sequence)
            || !fill.valid()
        {
            return Decision::Blocked;
        }
        if sequence == self.count + 1 {
            self.push(fill);
        } else if self.record(sequence) != Some(fill) {
            // Reject gaps and conflicts. Exact duplicates reuse the saved receipt.
            return Decision::Blocked;
        }
        Decision::Reply(notice)
    }

    fn settle(&mut self, outcome: Outcome) {
        if self.pending > self.confirmed + 1 {
            if self.matches_batch(&outcome) {
                self.confirmed = self.pending;
            }
        } else if let Outcome::Reply(bytes) = outcome
            && let Ok((sequence, fill)) = FILL.decode(&bytes)
            && sequence == self.pending
            && sequence == self.confirmed + 1
            && self.record(sequence) == Some(fill)
        {
            self.confirmed = sequence;
        }
        // An invalid result consumes only this address. An explicit flush
        // can ask for the same immutable business receipt again.
        self.pending = 0;
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn append(&self, fill: FillRecord) -> StoreResult<()> {
        let mut state = self.memory.write()?;
        // In the second installation only authenticated peer requests can
        // populate the index, even though it runs the same Wasm.
        if !state.consumer {
            state.push(fill);
        }
        Ok(())
    }

    fn configure(
        &self,
        reactor: ReactorView<'_, Scope<'_>>,
        peer: Principal,
        consumer: bool,
        now: u64,
    ) -> Result<bool> {
        let mut state = self.memory.write()?;
        if state.configured()
            || (consumer && state.count != 0)
            || peer == reactor.runtime_handle().canister
            || peer.as_slice().last() != Some(&1)
            || !reactor.add_peer(peer, now)?
        {
            return Ok(false);
        }
        state.peer = peer;
        state.consumer = consumer;
        Ok(true)
    }

    fn flush(&self, reactor: ReactorView<'_, Scope<'_>>, now: u64) -> Result<bool> {
        let mut state = self.memory.write()?;
        if !state.configured() || state.consumer || state.pending != 0 {
            return Ok(false);
        }
        let sequence = state.confirmed + 1;
        let Some(fill) = state.record(sequence) else {
            return Ok(false);
        };
        let origin = reactor.origin(
            reactor.runtime_handle().canister,
            sequence.to_be_bytes().to_vec(),
        );
        let Ok(address) = FILL.request(
            &reactor,
            state.peer,
            WorkPriority::Maintenance,
            origin,
            &(sequence, fill),
            None,
            now,
        )?
        else {
            return Ok(false);
        };
        state.address = address;
        state.pending = sequence;
        Ok(true)
    }

    // Called after Reactor deposits a Control result. This uses the same
    // Store scope and the durable address, without any transient watches.
    fn claim(&self, reactor: ReactorView<'_, Scope<'_>>) -> Result<()> {
        let state = self.memory.read()?;
        if state.pending != 0
            && let Some(outcome) = reactor.take_result(state.address)?
        {
            drop(state);
            self.memory.write()?.settle(outcome);
        }
        Ok(())
    }
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn configure_activity(peer: Principal, consumer: bool) -> bool {
    if cdk_rsx::dispatch::is_paused() {
        return false;
    }
    root::with(|app| {
        app.activity()
            .configure(app.reactor(), peer, consumer, api::time())
    })
}

/// Enqueue at most the oldest unconfirmed record. Reactor retries its exact
/// bytes until accepted, independently of calls to this update.
#[cdk_rsx::update]
fn flush_activity() -> bool {
    if cdk_rsx::dispatch::is_paused() {
        return false;
    }
    root::with(|app| app.activity().flush(app.reactor(), api::time()))
}

#[cdk_rsx::dto]
pub struct ActivityStatus {
    pub configured: bool,
    pub consumer: bool,
    pub count: u64,
    pub confirmed: u64,
    pub pending: bool,
    pub last: Option<FillRecord>,
    pub incoming: u64,
    pub outgoing: u64,
    pub attempts: u64,
}

#[cdk_rsx::query]
pub(crate) fn activity_status() -> ActivityStatus {
    root::read(|app| {
        let activity = app.activity();
        let state = activity.memory.read()?;
        let stats = app.reactor().stats()?;
        Ok(ActivityStatus {
            configured: state.configured(),
            consumer: state.consumer,
            count: state.count,
            confirmed: state.confirmed,
            pending: state.pending != 0,
            last: state.record(state.count),
            incoming: stats.incoming,
            outgoing: stats.outgoing,
            attempts: stats.attempts,
        })
    })
}

#[cdk_rsx::query]
fn activity_record(sequence: u64) -> Option<FillRecord> {
    root::read(|app| Ok(app.activity().memory.read()?.record(sequence)))
}
