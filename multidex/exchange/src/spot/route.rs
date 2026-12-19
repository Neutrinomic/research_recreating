//! Two exact FOK legs with one settlement decision. Only the sale's net
//! proceeds fund the purchase. Existing quote balances never enter the plan.
use super::*;
pub(crate) mod direct;
pub(crate) mod partial;

#[cdk_rsx::update]
fn cross_swap(
    source: u8,
    target: u8,
    sell_key: u64,
    buy_key: u64,
    sell_amount: u128,
    min_sell_price: u128,
    buy_amount: u128,
    max_buy_price: u128,
    deadline_ns: u64,
) -> u8 {
    crate::request(Action {
        asset: source,
        side: target,
        index: buy_key,
        amount: sell_amount,
        price: min_sell_price,
        target_amount: buy_amount,
        target_price: max_buy_price,
        extra: deadline_ns,
        ..Action::new(api::msg_caller(), 18, sell_key)
    })
}

fn terms(owner: u8, a: &Action, side: u8) -> Ticket {
    let (asset, key, route_peer, amount, price) = if side == SELL {
        (a.asset, a.key, a.index, a.amount, a.price)
    } else {
        (a.side, a.index, a.key, a.target_amount, a.target_price)
    };
    Ticket {
        owner,
        asset,
        side,
        kind: FOK,
        key,
        route_peer,
        amount,
        price,
        created_ns: a.when,
        deadline_ns: a.extra,
        status: KILLED,
        ..Default::default()
    }
}

fn matches_terms(old: &Ticket, new: &Ticket) -> bool {
    old.kind == FOK
        && old.asset == new.asset
        && old.side == new.side
        && old.route_peer == new.route_peer
        && old.amount == new.amount
        && old.price == new.price
        && old.deadline_ns == new.deadline_ns
}

struct Leg {
    slices: Vec<Execution>,
    gross: u128,
    fee: u128,
}

fn depth<'a>(d: &'a Data, t: &Ticket) -> Vec<(usize, &'a Ticket)> {
    let mut makers: Vec<_> = d
        .books
        .orders()
        .iter()
        .enumerate()
        .filter(|(_, m)| t.crosses(m) && !m.past(t.created_ns))
        .collect();
    makers.sort_unstable_by_key(|&(j, m)| {
        (
            if t.side == BUY {
                m.price
            } else {
                u128::MAX - m.price
            },
            j,
        )
    });
    makers
}

fn plan(d: &Data, t: &Ticket, taker: u16) -> Result<Option<Leg>, u8> {
    let mut leg = Leg {
        slices: Vec::new(),
        gross: 0,
        fee: 0,
    };
    let mut remaining = t.amount;
    for (j, m) in depth(d, t) {
        // Unlike cancelling a conflicting maker on a single order, a route
        // never moves the caller's unrelated holds, even on a successful fill.
        if m.owner == t.owner {
            return Ok(None);
        }
        let amount = remaining.min(m.remaining());
        let gross = cost(t.asset, amount, m.price)?.0;
        if gross == 0 {
            return Ok(None);
        }
        leg.gross = leg.gross.checked_add(gross).ok_or(5u8)?;
        leg.fee = leg.fee.checked_add(fees(gross).1).ok_or(5u8)?;
        leg.slices.push(Execution {
            maker: j as u16,
            taker,
            amount,
            price: m.price,
            gross,
            at_ns: t.created_ns,
        });
        remaining -= amount;
        if remaining == 0 {
            return Ok(Some(leg));
        }
    }
    Ok(None)
}

fn commit_leg(d: &mut Data, i: usize, leg: Leg) -> Result<(), u8> {
    let mut filled = 0u128;
    for fill in leg.slices {
        filled = filled.checked_add(fill.amount).ok_or(5u8)?;
        let (maker, _, vault, treasury) = fees(fill.gross);
        let j = fill.maker as usize;
        settle_party(d, j, fill.amount, fill.gross, maker)?;
        clean_remainder(d, j)?;
        d.vault[0] = d.vault[0].checked_add(vault).ok_or(5u8)?;
        d.treasury[0] = d.treasury[0].checked_add(treasury).ok_or(5u8)?;
        *d.books.trades.get_mut(d.books.fills as usize).ok_or(7u8)? = fill;
        d.books.fills += 1;
    }
    let t = &mut d.books.orders[i];
    t.status = FILLED;
    t.gross = leg.gross;
    t.fee = leg.fee;
    t.filled = filled;
    Ok(())
}

pub(crate) fn apply(d: &mut Data, a: &Action) -> Result<(), u8> {
    let owner = d.seat(a.who).ok_or(4u8)?;
    if a.key == 0 || a.index == 0 || a.key == a.index {
        return Err(5);
    }
    let sell = terms(owner, a, SELL);
    let buy = terms(owner, a, BUY);
    match (d.books.lookup(owner, a.key), d.books.lookup(owner, a.index)) {
        (None, None) => {}
        (Some(s), Some(b))
            if matches_terms(&d.books.orders[s], &sell)
                && matches_terms(&d.books.orders[b], &buy) =>
        {
            return Err(REPLAY);
        }
        _ => return Err(10),
    }
    if d.paused {
        return Err(3);
    }
    if a.asset == a.side
        || a.asset == 0
        || a.side == 0
        || a.asset as usize >= ASSETS
        || a.side as usize >= ASSETS
    {
        return Err(2);
    }
    if a.when >= a.extra {
        return Err(12);
    }
    for t in [sell, buy] {
        units::admit(t.asset, t.side, t.amount, t.price)?;
    }
    let i = d.books.count as usize;
    if i + 2 > ORDERS {
        return Err(7);
    }
    // As with single orders, release expired collateral before checking
    // spendability. A recorded kill keeps this cleanup, while any error
    // discards it with the rest of the projection. Retries returned above.
    sweep(d, a.when)?;
    let source = sell.asset as usize;
    if d.user(owner).free[source] < sell.amount {
        return Err(6);
    }
    // The pair is terminally killed unless both exact plans clear. This
    // decision survives a retry against replenished depth. Errors roll back
    // the entire projection, including the two new rows.
    d.books.orders[i] = sell;
    d.books.orders[i + 1] = buy;
    d.books.count += 2;
    let Some(sale) = plan(d, &sell, i as u16)? else {
        return Ok(());
    };
    let Some(purchase) = plan(d, &buy, i as u16 + 1)? else {
        return Ok(());
    };
    let net = sale.gross.checked_sub(sale.fee).ok_or(251u8)?;
    let spend = purchase.gross.checked_add(purchase.fee).ok_or(5u8)?;
    let Some(residual) = net.checked_sub(spend) else {
        return Ok(());
    };
    // Net the two taker legs directly. No temporary authorization against
    // the wallet's quote balance or the target's worst-case price is needed.
    d.user_mut(owner).free[source] -= sell.amount;
    add_free(d, owner, buy.asset as usize, buy.amount)?;
    if residual != 0 {
        add_free(d, owner, 0, residual)?;
    }
    commit_leg(d, i, sale)?;
    commit_leg(d, i + 1, purchase)
}

#[cfg(test)]
mod tests;
