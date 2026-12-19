//! No Store view or mutable reference crosses a ledger await.
mod payload;
// Takt emits single-arm matches and clones for all generated carrier types.
#[allow(clippy::match_single_binding, clippy::clone_on_copy)]
pub mod payment;
#[allow(clippy::match_single_binding, clippy::clone_on_copy)]
pub mod swap;
use crate::{
    activity::{Activity, FillRecord},
    book::{self, Action},
    ledger::{self, Outcome, Transfer},
};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Reply, Result};
pub use payload::{Receipt, Ticket};
use std::rc::Rc;

pub(crate) struct Services {
    pub book: Rc<book::Book>,
    pub history: Rc<cdk_rsx_rechain::Runtime>,
    pub activity: Rc<Activity>,
    pub payments: Rc<payment::generated::Engine>,
}

impl Services {
    fn validate(&self, s: &Scope<'_>, ctx: &Context, t: Ticket) {
        let p = self
            .book
            .view(s)
            .row(t.slot)
            .expect("existing operation")
            .legs[t.leg as usize];
        assert!(p.assigned && p.execution == ctx.key.execution && p.state == book::RESERVED);
    }

    fn prepare(&self, s: &Scope<'_>, ctx: &Context, t: Ticket) -> Result<Option<Transfer>> {
        let book = self.book.view(s);
        let request = book.transfer(t.slot, t.leg, crate::root::source(), ctx.now)?;
        let (_, args) = request.encoded().expect("bounded request");
        let code = book.record(
            self.history.view(s),
            Action::Send {
                slot: t.slot,
                leg: t.leg,
                execution: ctx.key.execution,
                now: ctx.now,
                args,
            },
        )?;
        if code == book::POLICY {
            self.validate(s, ctx, t);
            return Ok(None);
        }
        assert_eq!(code, book::OK);
        Ok(Some(request))
    }

    fn finish(&self, s: &Scope<'_>, ctx: &Context, receipt: Receipt) -> Result<()> {
        let Ticket { slot, leg } = receipt.ticket;
        let code = self.book.view(s).record(
            self.history.view(s),
            Action::Finish {
                slot,
                leg,
                execution: ctx.key.execution,
                now: ctx.now,
                verdict: receipt.verdict,
                block: receipt.block,
            },
        )?;
        assert_eq!(code, book::OK, "stale ledger result");
        if leg == 0 {
            self.after_decision(s, slot, ctx.now)?
        }
        Ok(())
    }
    pub fn after_decision(&self, s: &Scope<'_>, slot: u32, now: u64) -> Result<()> {
        let row = self.book.view(s).row(slot)?;
        if row.decision == book::FILLED {
            self.activity.view(s).append(FillRecord {
                zero_for_one: row.terms.zero_for_one,
                requested: row.terms.amount,
                effective: row.used,
                minimum: row.terms.minimum,
                swap_fee: row.fee,
                residual: row.terms.amount - row.used,
                gross: row.gross,
            })?;
        }
        self.schedule(s, slot, now, [0; 3])?;
        Ok(())
    }

    // Only unsent, unassigned reservations can be resumed. A full scheduler
    // leaves durable work for resume(), without repeating the swap decision.
    pub fn schedule(&self, s: &Scope<'_>, slot: u32, now: u64, confirmed: [u8; 3]) -> Result<bool> {
        let book = self.book.view(s);
        if !book.can_pay(slot)? {
            if cdk_rsx::dispatch::is_paused() && book.policy()?.activation.creation != 0 {
                self.book.payout_wake.mark(slot, slot + 1);
            }
            return Ok(false);
        }
        let row = book.row(slot)?;
        let mut started = false;
        for leg in [1u8, 2] {
            let p = row.legs[leg as usize];
            let fee_restored = p.state == book::FEE_HOLD
                && p.fee_refusals < book::MAX_FEE_REFUSALS
                && confirmed[leg as usize] == p.fee_refusals;
            if (p.state != book::RESERVED && !fee_restored) || p.assigned {
                continue;
            }
            let graph = payment::generated::Workflow::new(payment::operations::Operations(self, s));
            let input = payment::memory::current::Progress::Leg(Ticket { slot, leg });
            let execution = match self.payments.view(s).send(&graph, input, now, 0)? {
                Ok(id) => id,
                Err(cdk_rsx_takt::Problem::Busy)
                    if p.state == book::RESERVED && book.policy()?.activation.creation != 0 =>
                {
                    self.book.payout_wake.mark(slot, slot + 1);
                    break;
                }
                Err(_) => break,
            };
            let code = book.record(
                self.history.view(s),
                Action::Assign {
                    slot,
                    leg,
                    execution,
                },
            )?;
            assert_eq!(code, book::OK, "ticket assignment");
            started = true;
        }
        Ok(started)
    }
}

async fn issue(ticket: Ticket, transfer: Option<Transfer>) -> Reply<Receipt, u32> {
    let (verdict, block) = match transfer {
        None => (book::NO_SEND, 0),
        Some(t) => match ledger::send(t).await {
            Outcome::Paid(block) => (book::PAID, block),
            Outcome::FeeChanged => (book::FEE_HOLD, 0),
            Outcome::Refused => (book::RELEASED, 0),
            Outcome::Unknown => return Reply::Unknown,
        },
    };
    Reply::Ok(Receipt {
        ticket,
        verdict,
        block,
    })
}
