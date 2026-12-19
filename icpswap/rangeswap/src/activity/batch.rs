//! Optional controller-driven delivery to a consumer supporting this exact
//! route. One Reactor address covers the whole immutable, contiguous range.
use super::{FillRecord, Mem, View};
use crate::root;
use cdk_rsx::api;
use cdk_rsx_reactor::{
    Context, Decision, Outcome, ReactorView, Result, WorkPriority, typed::Endpoint,
};
use cdk_rsx_store::Scope;
use serde::{Deserialize, Serialize};

const MAX: u8 = 4;
pub(super) const FILLS: Endpoint<Batch, Batch> = Endpoint::new("rangeswap.fills.v1");

// A fixed Wire shape for each width bounds decoding before the handler runs.
// A singleton always uses the existing rangeswap.fill.v1 route.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) enum Batch {
    Two(u64, [FillRecord; 2]),
    Three(u64, [FillRecord; 3]),
    Four(u64, [FillRecord; 4]),
}

impl Batch {
    fn parts(&self) -> (u64, &[FillRecord]) {
        match self {
            Self::Two(first, rows) => (*first, rows),
            Self::Three(first, rows) => (*first, rows),
            Self::Four(first, rows) => (*first, rows),
        }
    }

    // Distinct from the singleton's eight-byte origin, including on replay
    // of an overlapping range after a rejected receipt.
    pub(super) fn operation(&self) -> [u8; 9] {
        let (first, rows) = self.parts();
        let mut id = [0; 9];
        id[..8].copy_from_slice(&first.to_be_bytes());
        id[8] = rows.len() as u8;
        id
    }
}

impl Mem::Data {
    pub(super) fn accept_batch(&mut self, context: Context, batch: Batch) -> Decision<Batch> {
        let (first, rows) = batch.parts();
        if !self.trusted(&context)
            || context.origin.operation != batch.operation()
            || first == 0
            || first > self.count + 1
            || first
                .checked_add(rows.len() as u64 - 1)
                .is_none_or(|end| end > crate::book::MAX_ORDINARY as u64)
        {
            return Decision::Blocked;
        }
        // Validate even the last item before appending anything. Already
        // indexed positions must match byte-for-byte in an overlapping retry.
        for (sequence, &fill) in (first..).zip(rows) {
            if !fill.valid() || (sequence <= self.count && self.record(sequence) != Some(fill)) {
                return Decision::Blocked;
            }
        }
        for (sequence, &fill) in (first..).zip(rows) {
            if sequence > self.count {
                self.push(fill);
            }
        }
        Decision::Reply(batch)
    }

    fn next_batch(&self, width: u64) -> Option<Batch> {
        let first = self.confirmed + 1;
        let a = self.record(first)?;
        let b = self.record(first + 1)?;
        Some(match width {
            2 => Batch::Two(first, [a, b]),
            3 => Batch::Three(first, [a, b, self.record(first + 2)?]),
            4 => Batch::Four(
                first,
                [a, b, self.record(first + 2)?, self.record(first + 3)?],
            ),
            _ => return None,
        })
    }

    pub(super) fn matches_batch(&self, outcome: &Outcome) -> bool {
        // pending is the final sequence, independent of subsequent fills.
        // Reactor authenticates the responder, route and stored address.
        // Recreate the exact request, including start, width and order.
        let Outcome::Reply(bytes) = outcome else {
            return false;
        };
        self.next_batch(self.pending - self.confirmed)
            .is_some_and(|expected| FILLS.encode(&expected).as_ref() == Ok(bytes))
    }
}

impl View<'_, Scope<'_>> {
    pub(super) fn flush_batch(
        &self,
        reactor: ReactorView<'_, Scope<'_>>,
        limit: u8,
        now: u64,
    ) -> Result<u8> {
        let mut state = self.memory.write()?;
        if !state.configured()
            || state.consumer
            || state.pending != 0
            || !(2..=MAX).contains(&limit)
        {
            return Ok(0);
        }
        let width = (state.count - state.confirmed).min(u64::from(limit));
        let Some(batch) = state.next_batch(width) else {
            return Ok(0);
        };
        let origin = reactor.origin(
            reactor.runtime_handle().canister,
            batch.operation().to_vec(),
        );
        let Ok(address) = FILLS.request(
            &reactor,
            state.peer,
            WorkPriority::Maintenance,
            origin,
            &batch,
            None,
            now,
        )?
        else {
            return Ok(0);
        };
        state.address = address;
        state.pending = state.confirmed + width;
        Ok(width as u8)
    }
}

/// Check this on the configured consumer before opting in on the pool.
#[cdk_rsx::query]
fn activity_batch_limit() -> u8 {
    root::read(|app| {
        Ok(if app.activity().memory.read()?.consumer {
            MAX
        } else {
            0
        })
    })
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn flush_activity_batch(limit: u8) -> u8 {
    if cdk_rsx::dispatch::is_paused() {
        return 0;
    }
    root::with(|app| {
        app.activity()
            .flush_batch(app.reactor(), limit, api::time())
    })
}
