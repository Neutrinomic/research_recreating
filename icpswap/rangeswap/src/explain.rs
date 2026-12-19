//! Additive wallet replies for the two admission methods. Only the original
//! method decides whether to persist work. In particular, never reject a
//! recorded request because its deadline has since passed.

use crate::{Intent, book, liquidity, positions, root};
use cdk_rsx::{Principal, api};

#[cdk_rsx::dto]
pub struct Admission {
    /// Exactly the result of submit or liquidity. Zero includes an exact replay.
    pub code: u8,
    pub reason: String,
    /// Pool transfer fees, in each token's smallest unit.
    pub fee0: u64,
    pub fee1: u64,
    /// Highest admitted request for the caller after this call.
    pub high: u64,
    /// IC time in nanoseconds at admission.
    pub now: u64,
}

// Snapshot only the scalar terms needed for a diagnostic. In particular do
// not clone the subaccount or the vector of liquidity limbs from the wire.
struct Request {
    id: u64,
    fees: [u64; 2],
    expires: u64,
    malformed: Option<&'static str>,
    transfer: Option<(usize, u64)>,
}

impl From<&Intent> for Request {
    fn from(i: &Intent) -> Self {
        let malformed = if i.route > book::WITHDRAW {
            Some("invalid_route")
        } else if !i.subaccount.is_empty()
            && (i.route != book::WITHDRAW || i.subaccount.len() != 32)
        {
            Some("invalid_subaccount")
        } else if i.amount == 0 || (i.route != book::WITHDRAW && i.amount > 1_000_000_000_000) {
            Some("invalid_amount")
        } else if i.route >= book::DEPOSIT && (i.minimum != 0 || i.partial) {
            Some("invalid_terms")
        } else {
            None
        };
        Self {
            id: i.id,
            fees: [i.fee0, i.fee1],
            expires: i.expires,
            malformed,
            transfer: (i.route != book::DIRECT).then_some((usize::from(!i.zero_for_one), i.amount)),
        }
    }
}

impl From<&liquidity::Instruction> for Request {
    fn from(i: &liquidity::Instruction) -> Self {
        let malformed =
            if !(positions::MINT..=positions::CANCEL).contains(&i.op) || i.liquidity.len() > 2 {
                Some("invalid_terms")
            } else if !i.subaccount.is_empty()
                && (i.subaccount.len() != 32
                    || !matches!(
                        i.op,
                        positions::CLAIM | positions::REDUCE | positions::CANCEL
                    ))
            {
                Some("invalid_subaccount")
            } else {
                None
            };
        Self {
            id: i.id,
            fees: [i.fee0, i.fee1],
            expires: i.expires,
            malformed,
            transfer: None,
        }
    }
}

struct Snapshot {
    authenticated: bool,
    configured: bool,
    fees: [u64; 2],
    high: u64,
    id_room: u64,
    now: u64,
}

impl Snapshot {
    fn invalid(&self, request: &Request) -> &'static str {
        if !self.authenticated {
            return "unauthenticated";
        }
        if let Some(reason) = request.malformed {
            return reason;
        }
        if request.id == 0 || request.id > u64::MAX - self.id_room {
            return "invalid_request_id";
        }
        if !self.configured {
            return "unconfigured";
        }
        if request.expires <= self.now {
            return "expired";
        }
        if request.expires - self.now > 3_600_000_000_000 {
            return "expiry_too_far";
        }
        if request.fees != self.fees {
            return "stale_fee";
        }
        if let Some((asset, amount)) = request.transfer
            && amount <= self.fees[asset]
        {
            return "amount_at_or_below_fee";
        }
        "invalid_terms"
    }

    fn reply(&self, request: &Request, code: u8) -> Admission {
        let reason = match code {
            book::OK => "accepted",
            book::INVALID => self.invalid(request),
            book::CONFLICT => "conflict",
            book::RETIRED => "retired",
            book::BUSY => "busy",
            book::INSUFFICIENT => "insufficient",
            book::POLICY => "policy",
            book::SLIPPAGE => "slippage",
            positions::NOT_FOUND => "not_found",
            positions::MATH => "math",
            positions::LOCKED => "locked",
            _ => "refused",
        };
        Admission {
            code,
            reason: reason.into(),
            fee0: self.fees[0],
            fee1: self.fees[1],
            high: self.high,
            now: self.now,
        }
    }
}

// No await separates the authoritative call and these caller-local reads.
fn explain(request: Request, code: u8) -> Admission {
    let owner = api::msg_caller();
    root::read(|app| {
        let book = app.book();
        let (ledgers, fees, _, _) = book.config()?;
        let snapshot = Snapshot {
            authenticated: owner != Principal::anonymous() && !owner.as_slice().is_empty(),
            configured: !ledgers.contains(&Principal::anonymous()),
            fees,
            high: book.balances(owner)?.high,
            id_room: book.request_room(owner)?,
            now: api::time(),
        };
        Ok(snapshot.reply(&request, code))
    })
}

#[cdk_rsx::update]
async fn submit_detailed(intent: Intent) -> Admission {
    let request = Request::from(&intent);
    explain(request, crate::submit(intent).await)
}

// Compare and reserve without an await. No other ingress, callback or
// timer can change the selected action or the caller's credit in between.
// Unchanged book admission remains authoritative for fees, expiry, policy,
// final-attempt obligations, conflict detection and exact economic replay.
#[cdk_rsx::update]
fn withdraw_guarded(withdrawal: book::GuardedWithdrawal) -> Admission {
    let owner = api::msg_caller();
    let request = Request::from(&withdrawal.intent());
    if owner == Principal::anonymous() || owner.as_slice().is_empty() {
        return explain(request, book::INVALID);
    }
    let current = root::read(|app| {
        app.book().current_exit(
            &withdrawal,
            owner,
            app.history().stats(0)?.expect("history").next_index,
        )
    });
    if !current {
        let mut reply = explain(request, book::BUSY);
        reply.reason = "stale_exit_terms".into();
        return reply;
    }
    explain(
        request,
        root::submit(owner, withdrawal.terms(), api::time()),
    )
}

#[cdk_rsx::update]
fn liquidity_detailed(instruction: liquidity::Instruction) -> Admission {
    let request = Request::from(&instruction);
    explain(request, liquidity::liquidity(instruction))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn envelope() -> (Snapshot, Request) {
        (
            Snapshot {
                authenticated: true,
                configured: true,
                fees: [2, 3],
                high: 8,
                id_room: (book::CAP - 3) as u64,
                now: 100,
            },
            Request {
                id: 5,
                fees: [2, 3],
                expires: 101,
                malformed: None,
                transfer: Some((0, 100)),
            },
        )
    }

    #[test]
    fn only_invalid_can_be_reclassified() {
        let (snapshot, mut request) = envelope();
        request.expires = snapshot.now;
        request.fees = [1, 0];
        for code in u8::MIN..=u8::MAX {
            let response = snapshot.reply(&request, code);
            assert_eq!(response.code, code);
            assert_eq!(response.high, 8);
            assert_eq!(response.now, 100);
            assert_eq!([response.fee0, response.fee1], [2, 3]);
            assert_eq!(response.reason == "accepted", code == book::OK);
            assert_eq!(response.reason == "expired", code == book::INVALID);
        }
    }

    #[test]
    fn deadline_fee_and_request_id_boundaries() {
        let (snapshot, mut request) = envelope();
        let reason = |r: &Request| snapshot.reply(r, book::INVALID).reason;
        request.expires = 100;
        assert_eq!(reason(&request), "expired");
        request.expires += 3_600_000_000_001;
        assert_eq!(reason(&request), "expiry_too_far");
        request.expires -= 1;
        request.transfer = Some((1, 3));
        request.fees = [2, 2];
        assert_eq!(reason(&request), "stale_fee");
        request.fees = snapshot.fees;
        assert_eq!(reason(&request), "amount_at_or_below_fee");
        request.transfer = Some((0, 3));
        assert_eq!(reason(&request), "invalid_terms");
        request.id = u64::MAX - snapshot.id_room;
        assert_eq!(reason(&request), "invalid_terms");
        request.id += 1;
        assert_eq!(reason(&request), "invalid_request_id");
    }
}
