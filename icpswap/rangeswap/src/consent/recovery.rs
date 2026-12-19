//! These previews read only local state. Even a balance probe would consume
//! recovery quota and could send a call to a user-supplied ledger.
use super::{Context, Error, Fields, Fixed, Principal, book, exact, invalid, subaccount_hex, wire};
use crate::recovery;

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Return(
    Fixed<Principal>,
    Fixed<u64>,
    Fixed<u64>,
    Fixed<u64>,
    Fixed<u64>,
);

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Release(Fixed<u64>, Fixed<u8>);

impl Context {
    pub(super) fn recover(&self, bytes: &[u8], paired: bool) -> Result<Fields, Error> {
        let Return(Fixed(ledger), Fixed(id), Fixed(gross), Fixed(fee), Fixed(expires)) =
            exact(bytes)?;
        if id == 0
            || gross <= fee
            || ledger.as_slice().last() != Some(&1)
            || ledger == self.pool
            || self.ledgers.contains(&Principal::anonymous())
            || self.ledgers.contains(&ledger) != paired
            || self.caller == self.pool
            || self.caller.as_slice().is_empty()
        {
            return Err(invalid("Invalid return request, amount or ledger"));
        }

        let mut f = Fields::new(if paired {
            "Return the entire staged pair-token balance"
        } else {
            "Recover the entire mistakenly staged token balance"
        });
        self.account(&mut f, id);
        let mut replay = false;
        if self.caller == Principal::anonymous() {
            f.add(
                "Source",
                "Pool staging subaccount derived from the signing principal",
            );
        } else {
            f.add(
                "Pool staging subaccount",
                subaccount_hex(&crate::ledger::staged(self.caller)),
            );
            // The recovery owner retains one entry per (signer, ledger).
            // A newer request can retire the ID but cannot make it fresh again.
            let previous = recovery::status(ledger, paired);
            if previous.id >= id {
                if previous.code != 0
                    || (previous.id, previous.gross, previous.fee, previous.expires)
                        != (id, gross, fee, expires)
                {
                    return Err(invalid("Recovery request ID already used"));
                }
                replay = true;
                f.replay();
            }
        }
        if !replay {
            if expires <= self.now || expires - self.now > 3_600_000_000_000 {
                return Err(invalid("Invalid recovery deadline"));
            }
            if !paired && !recovery::trusted(ledger) {
                return Err(invalid("Unsupported recovery ledger"));
            }
            f.add("Execution", "The ledger balance and fee must match these terms before sending. A transfer sent before expiry may settle later. Check its status before trying again.");
        }
        f.add("Ledger", ledger);
        f.add("Staged debit including fee", format!("{gross} atoms"));
        f.add("Transfer fee", format!("{fee} atoms"));
        f.add("Net receipt if delivered", format!("{} atoms", gross - fee));
        f.add("Recipient", "Signing wallet, default account");
        f.add("Expires at (Unix nanoseconds)", expires);
        Ok(f)
    }

    pub(super) fn release(&self, bytes: &[u8]) -> Result<Fields, Error> {
        let Release(Fixed(id), Fixed(leg)) = exact(bytes)?;
        if id == 0 || !(1..=2).contains(&leg) {
            return Err(invalid("Invalid payment leg"));
        }
        // The signed argument has no amount. Never guess a payment from an
        // ID alone, or disclose whether the same ID exists for another owner.
        let unavailable = || invalid("No returnable payment for this signing account");
        let row = self.owner_request(id).ok_or_else(unavailable)?;
        let index = usize::from(leg);
        let p = row.legs[index];
        if p.state != book::FEE_HOLD || p.assigned || p.fee_refusals == 0 {
            return Err(unavailable());
        }
        let asset = row.asset(index);
        let mut f = Fields::new("Cancel a fee-refused payout and restore available pool funds");
        self.account(&mut f, id);
        f.add("Payment leg", leg);
        f.add("Ledger", self.ledgers[asset]);
        f.add("Original transfer fee", format!("{} atoms", p.fee));
        f.add(
            "Available pool credit",
            format!("{} atoms of token {asset}", p.gross),
        );
        f.add("Transfer fee for this return", "0 atoms");
        f.add("Effect", "If the payment is still on hold, delivery ends and the full amount returns to your available pool balance. Withdrawing it requires a new signed request.");
        Ok(f)
    }
}
