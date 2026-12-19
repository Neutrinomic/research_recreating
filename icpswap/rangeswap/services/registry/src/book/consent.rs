//! Read a single registry snapshot without submitting, reserving, or calling a ledger.
use super::*;

pub(crate) enum Intent {
    New(Request),
    Exit(ExitTerms),
    ExitProof { sequence: u32, block: Option<u64> },
    Recover { id: u64, hint: Option<u64> },
}

pub(crate) struct Terms {
    pub ledger: Principal,
    pub req: Request,
    pub token_fees: [Option<u64>; 2],
    pub recovery: Option<(Row, Option<u64>)>,
}

pub(crate) type Review = std::result::Result<Terms, &'static str>;

impl Data {
    pub(super) fn review(&self, owner: Principal, intent: Intent, now: u64) -> Review {
        if self.changes == 0 || !valid(self.ledger) {
            return Err("The creation wallet is not configured");
        }
        let cold = owner == Principal::anonymous();
        if !cold && !valid(owner) {
            return Err("Invalid principal");
        }
        let signed = match intent {
            Intent::Recover { id, hint } => {
                if cold {
                    return Err("Sign in to inspect a pending operation");
                }
                let row = self
                    .request(owner, id)
                    .filter(|r| r.state == PENDING)
                    .ok_or("No pending operation for this account and request")?;
                let mut req = row.req;
                if req.kind == CREATE {
                    if hint.is_some() {
                        return Err("Pool activation has no ledger block");
                    }
                    let pass = self
                        .item(req.link)
                        .filter(|r| r.owner == owner && r.req.kind == ISSUE && r.state == HELD)
                        .ok_or("The pending creation has no matching reserved passcode")?;
                    req.amount = pass.req.amount;
                    req.pair = pass.req.pair;
                } else if !matches!(req.kind, STAGE | PULL | WITHDRAW) {
                    return Err("This request cannot be reconciled");
                }
                return Ok(Terms {
                    ledger: self.ledger,
                    req,
                    token_fees: row.fees.map(Some),
                    recovery: Some((row, hint)),
                });
            }
            Intent::New(req) => req,
            Intent::Exit(_) | Intent::ExitProof { .. } => {
                return Err("Use the terminal withdrawal review");
            }
        };
        let mut req = signed;
        if req.id == 0 {
            return Err("Invalid request number");
        }
        if req.expires <= now || req.expires - now > 3_600_000_000_000 {
            return Err("Expiry must be in the next hour");
        }
        if matches!(req.kind, RETURN | CREATE) {
            if cold {
                return Err("Sign in to review a private passcode");
            }
            // Do not distinguish an absent ticket from another owner's ticket.
            let pass = self
                .item(req.link)
                .filter(|r| r.owner == owner && r.req.kind == ISSUE && r.state == READY)
                .ok_or("No unused passcode for this account and ticket")?;
            req.amount = pass.req.amount;
            req.pair = pass.req.pair;
        }
        let mut token_fees = [None; 2];
        match req.kind {
            STAGE | PULL | WITHDRAW => {
                if req.fee != self.fee {
                    return Err("The signed ledger fee differs from the registry fee");
                }
                if req.amount == 0
                    || (req.kind != WITHDRAW && req.amount > 1_000_000_000_000)
                    || (req.kind != PULL && req.amount <= req.fee)
                    || (req.kind == PULL && req.amount.checked_add(req.fee).is_none())
                {
                    return Err("Invalid transfer amount or no net delivery after fees");
                }
            }
            ISSUE | CREATE => {
                if !self.enabled || (req.kind == CREATE && !self.ready) {
                    return Err("Creation is unavailable");
                }
                if req.kind == ISSUE && (self.price != req.amount || req.amount == 0) {
                    return Err("The signed passcode price differs from the registry price");
                }
                if req.kind == CREATE && !price_in_range(req.sqrt) {
                    return Err("Initial square root price is outside the Q96 range");
                }
                for (i, p) in [req.pair.a, req.pair.b].into_iter().enumerate() {
                    token_fees[i] = Some(
                        self.token(p)
                            .map_err(|_| "A pool token is disabled or unknown")?,
                    );
                }
                if req.kind == ISSUE
                    && (self.current(req.pair).is_some()
                        || (!cold && self.linked_right(owner, req.pair)))
                {
                    return Err("An existing pool or passcode conflicts with this request");
                }
            }
            RETURN => {}
            _ => return Err("Unsupported payment route"),
        }
        // The signed wire request for RETURN/CREATE carries the ticket only.
        // Check admission against those original terms, never the projected ones.
        if !cold {
            let (_, user, _) =
                self.precheck(owner, signed, now)
                    .map_err(|reason| match reason {
                        REPLAY | CONFLICT => {
                            "Request number already used or stale. Inspect the existing receipt"
                        }
                        BUSY => "The wallet is busy or at its admission limit",
                        _ => "Invalid request",
                    })?;
            if matches!(req.kind, WITHDRAW | ISSUE) && req.amount > user.free {
                return Err("Insufficient available creation wallet balance");
            }
        }
        Ok(Terms {
            ledger: self.ledger,
            req,
            token_fees,
            recovery: None,
        })
    }
}

impl<A: Access> View<'_, A> {
    pub fn review(&self, owner: Principal, intent: Intent, now: u64) -> Result<Review> {
        Ok(self.memory.read()?.review(owner, intent, now))
    }
}
