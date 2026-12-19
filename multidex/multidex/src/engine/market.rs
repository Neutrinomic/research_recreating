//! Immediate orders share the limit matcher's prices, holds and fee arithmetic.
//! This path consumes a binding absolute cap or floor agreed at admission.
//! A partial IOC cancels the balance. A failed FOK changes only its own receipt.
use super::{CANCELED, FILLED, Market, RESTING, match_ticket};

pub(super) fn take(m: &mut Market, i: usize, depth: &mut [u64; 2]) {
    debug_assert_eq!(m.orders[i].status, RESTING);
    match m.orders[i].kind {
        1 => {
            match_ticket(m, i, depth, false);
            if m.orders[i].status == RESTING {
                m.orders[i].status = CANCELED;
            }
        }
        2 => {
            // Run real settlement on an isolated projection. A depth estimate
            // could include an expired, unfunded, self-owned or dust quote.
            // Replaying the walk would also risk different fee rounding.
            let mut plan = Box::new(*m);
            let mut available = *depth;
            match_ticket(&mut plan, i, &mut available, false);
            if plan.orders[i].status == FILLED && plan.orders[i].filled == m.orders[i].quantity {
                *m = *plan;
                *depth = available;
            } else {
                m.orders[i].status = CANCELED;
            }
        }
        _ => unreachable!("immediate order kind checked at admission"),
    }
}

/// Maker-or-kill, following main.mo's one-atom probe. A funded quote
/// counts even if it belongs to the same owner. Expired tickets have
/// already been closed by the release pass. No probe changes liquidity.
pub(super) fn post(m: &mut Market, i: usize, depth: &mut [u64; 2]) {
    use super::{crosses, fee, free, product};
    let order = m.orders[i];
    debug_assert_eq!((order.kind, order.status), (3, RESTING));
    let dealer = depth[order.side as usize] > 0
        && crosses(order.side, order.price, m.mark)
        && if order.side == 0 {
            m.dealer_sol >= 1
        } else {
            m.dealer_cash >= product(1, m.mark)
        };
    let funded_cross = dealer
        || m.orders[..m.tickets as usize].iter().any(|maker| {
            if maker.status != RESTING
                || maker.side == order.side
                || maker.filled >= maker.quantity
                || !crosses(order.side, order.price, maker.price)
            {
                return false;
            }
            let needed = if maker.side == 1 {
                1
            } else {
                let quote = product(1, maker.price);
                quote + fee(m, maker.owner, true, quote)
            };
            free(m, maker.owner, maker.side) >= needed
        });
    if funded_cross {
        m.orders[i].status = CANCELED;
    }
}
