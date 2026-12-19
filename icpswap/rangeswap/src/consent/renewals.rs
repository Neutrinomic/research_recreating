//! Renewal IDs belong to one owner and one asset. The ordinary request index
//! can hold the same number and must never be used to describe this payout.
use super::{
    Context, Error, Fields, Fixed, Principal, book, exact, invalid, root, subaccount_hex, wire,
};

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Renew(Fixed<book::RenewalRequest>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Resume(Fixed<bool>, Fixed<u64>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Receipt(Fixed<bool>, Fixed<u64>, Fixed<u64>);

impl Context {
    fn renewal_record(
        &self,
        zero_for_one: bool,
        id: u64,
    ) -> Result<Option<(u32, book::Row)>, Error> {
        if id == 0 {
            return Err(invalid("Invalid renewal number"));
        }
        if self.caller == Principal::anonymous() {
            return Ok(None);
        }
        let stored = root::read(|app| {
            let b = app.book();
            let Some(slot) = b.renewal_lookup(self.caller, zero_for_one, id)? else {
                return Ok(None);
            };
            Ok(Some((slot, b.row(slot)?)))
        });
        if let Some((_, row)) = &stored {
            let t = row.terms;
            let p = row.legs[1];
            if t.id != id
                || t.zero_for_one != zero_for_one
                || p.gross != t.amount
                || p.fee != t.fees[t.input()]
            {
                return Err(invalid("Inconsistent renewal record"));
            }
        }
        Ok(stored)
    }

    fn renewal_terms(&self, title: &str, t: &book::Terms) -> Result<Fields, Error> {
        let asset = t.input();
        let fee = t.fees[asset];
        if t.route != 7
            || t.custom
            || t.amount <= fee
            || self.ledgers.contains(&Principal::anonymous())
        {
            return Err(invalid("Invalid renewal payment terms"));
        }
        let mut f = Fields::new(title);
        self.account(&mut f, t.id);
        f.add("Renewal sequence", format!("Number {} for token {asset}. Each asset starts at 1 independently of ordinary requests.", t.id));
        f.add("Selected ledger", self.ledgers[asset]);
        for i in [0, 1] {
            f.add(
                &format!("Token {i}"),
                format!("{} (transfer fee {} atoms)", self.ledgers[i], t.fees[i]),
            );
        }
        f.add(
            "Gross withdrawal",
            format!("{} atoms of token {asset}", t.amount),
        );
        f.add("Transfer fee", format!("{fee} atoms"));
        f.add(
            "Net receipt if delivered",
            format!("{} atoms of token {asset}", t.amount - fee),
        );
        f.add("Recipient", "Signing wallet, default account");
        f.add("Expires at (Unix nanoseconds)", t.expires);
        f.add(
            "Current pool fee",
            format!("{} atoms of token {asset}", self.fees[asset]),
        );
        Ok(f)
    }

    pub(super) fn renew(&self, bytes: &[u8]) -> Result<Fields, Error> {
        let Renew(Fixed(request)) = exact(bytes)?;
        let terms = request.terms();
        if request.ledger != self.ledgers[terms.input()] {
            return Err(invalid("Wrong renewal ledger"));
        }
        let mut f = self.renewal_terms("Renew a full-balance withdrawal", &terms)?;
        f.add("Policy epoch for fresh admission", request.epoch);
        if let Some((_, row)) = self.renewal_record(terms.zero_for_one, terms.id)? {
            // The epoch guards a fresh admission only. A replay cannot
            // consume quota, reprice the payment or change its destination.
            if row.terms != terms {
                return Err(invalid("Renewal number already used with different terms"));
            }
            f.replay();
            return Ok(f);
        }
        if terms.expires <= self.now
            || terms.expires - self.now > 300_000_000_000
            || terms.fees != self.fees
            || request.epoch == 0
        {
            return Err(invalid("Invalid renewal expiry, fees or epoch"));
        }
        if self.caller == Principal::anonymous() {
            if request.epoch != root::read(|app| app.book().epoch()) {
                return Err(invalid("Stale renewal epoch"));
            }
            f.add("Account checks", "The pool must confirm your balance, sequence, cooldown and remaining attempts when you sign.");
        } else {
            let c = root::read(|app| {
                app.book()
                    .renewal_capacity(self.caller, terms.zero_for_one, self.now)
            });
            if c.reason != "ready"
                || c.next != terms.id
                || c.ledger != request.ledger
                || c.available != terms.amount
                || c.epoch != request.epoch
                || [c.fee0, c.fee1] != terms.fees
            {
                return Err(invalid(
                    "Refresh the withdrawal balance, eligibility and renewal terms",
                ));
            }
            f.add(
                "Protected renewals remaining before this request",
                c.protected_remaining,
            );
            f.add(
                "Shared renewals remaining across the pool",
                c.shared_remaining,
            );
            if c.protected_remaining == 0 {
                f.add("Shared capacity", "This request needs a shared slot. Another user can take the last one before admission.");
            } else if c.protected_remaining == 1 {
                f.add(
                    "Last protected renewal",
                    "A later attempt would require shared capacity.",
                );
            }
        }
        f.add("Admission", "After 8 protected ordinary exits, each asset has 8 protected renewals for this account. Further attempts use shared capacity. A new request expires within 300 seconds.");
        f.add(
            "Cooldown",
            "Wait at least 900 seconds between new renewals for this asset.",
        );
        f.add("Exhaustion risk", "Admission reserves your entire available balance and uses one attempt even if delivery fails. Exhausted capacity could leave funds in the pool.");
        f.add("Fee rule", "Both current pool fees and the policy epoch must match at admission. A new fee requires fresh consent.");
        f.add("Settlement", "A definitive fee refusal ends this attempt and restores the full credit. An uncertain transfer stays reserved until its outcome is proven.");
        Ok(f)
    }

    pub(super) fn renewal_action(&self, method: &str, bytes: &[u8]) -> Result<Fields, Error> {
        let (zero_for_one, id, block, title) = if method == "resume_renewal" {
            let Resume(Fixed(asset), Fixed(id)) = exact(bytes)?;
            (asset, id, None, "Resume a recorded withdrawal renewal")
        } else {
            let Receipt(Fixed(asset), Fixed(id), Fixed(block)) = exact(bytes)?;
            let title = match method {
                "verify_renewal_receipt" => "Verify a renewal receipt",
                "reconcile_renewal_at" => "Reconcile a renewal using a ledger receipt",
                _ => return Err(invalid("Unsupported renewal action")),
            };
            (asset, id, Some(block), title)
        };
        let (slot, row) = self
            .renewal_record(zero_for_one, id)?
            .ok_or_else(|| invalid("No matching renewal for this signing account"))?;
        let mut f = self.renewal_terms(title, &row.terms)?;
        f.add("Payment leg", 1);
        if let Some(block) = block {
            f.add("Ledger block to check", block);
            let p = row.legs[1];
            if matches!(p.state, book::SENT | book::PAID) {
                let transfer = root::read(|app| app.book().transfer(slot, 1, self.pool, p.sent_at));
                f.add("Original memo", subaccount_hex(&transfer.memo));
                f.add("Original send time (Unix nanoseconds)", p.sent_at);
            }
            f.add("Receipt rule", "The block is only a hint. Ledger evidence must match the original payout, including sender, recipient, amount, fee, memo and send time.");
            f.add("Effect", if method == "verify_renewal_receipt" {
                "Check the receipt only. This cannot settle the payment or send funds."
            } else {
                "Matching evidence can settle an uncertain payout as paid. No new transfer is sent. Missing evidence leaves the payment unresolved."
            });
        } else {
            f.add("Effect", "Continue the original payout if eligible. The amount, fee and recipient stay fixed. An uncertain transfer stays reserved until its outcome is proven.");
        }
        Ok(f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::consent::{LIMIT, Message, encode_payload, tests::context};

    fn terms() -> book::RenewalRequest {
        book::RenewalRequest {
            id: 1,
            zero_for_one: false,
            ledger: context().ledgers[1],
            amount: 102,
            fee0: 2,
            fee1: 3,
            expires: 200,
            epoch: 9,
        }
    }

    #[test]
    fn original_terms_survive_repricing() {
        let mut ctx = context();
        ctx.fees = [4, 5];
        let t = terms().terms();
        let Ok(fields) = ctx.renewal_terms("Renewal", &t) else {
            panic!("expected receipt terms")
        };
        let Message::GenericDisplayMessage(text) = fields.render(None) else {
            unreachable!()
        };
        for s in [
            "102 atoms of token 1",
            "99 atoms of token 1",
            "transfer fee 3 atoms",
            "5 atoms of token 1",
            "default account",
        ] {
            assert!(text.contains(s), "{s}");
        }
        for t in [
            book::Terms {
                route: book::WITHDRAW,
                ..t
            },
            book::Terms { amount: 3, ..t },
            book::Terms { custom: true, ..t },
        ] {
            assert!(ctx.renewal_terms("Renewal", &t).is_err());
        }
    }

    #[test]
    fn refuse_truncated_requests_and_unbound_actions() {
        let mut ctx = context();
        ctx.caller = Principal::anonymous();
        let bytes = encode_payload(&Renew(Fixed(terms())), LIMIT).unwrap();
        for n in 0..bytes.len() {
            assert!(ctx.renew(&bytes[..n]).is_err());
        }
        for changed in [
            book::RenewalRequest {
                ledger: ctx.ledgers[0],
                ..terms()
            },
            book::RenewalRequest { id: 0, ..terms() },
            book::RenewalRequest { fee1: 4, ..terms() },
            book::RenewalRequest {
                expires: ctx.now + 300_000_000_001,
                ..terms()
            },
        ] {
            let frame = encode_payload(&Renew(Fixed(changed)), LIMIT).unwrap();
            assert!(ctx.renew(&frame).is_err());
        }
        let resume = encode_payload(&Resume(Fixed(true), Fixed(1)), LIMIT).unwrap();
        let hint = encode_payload(&Receipt(Fixed(true), Fixed(1), Fixed(0)), LIMIT).unwrap();
        assert!(ctx.renewal_action("resume_renewal", &resume).is_err());
        assert!(ctx.renewal_action("verify_renewal_receipt", &hint).is_err());
        assert!(ctx.renewal_action("reconcile_renewal_at", &hint).is_err());
    }
}
