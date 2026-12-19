mod account;
mod deadlines;
mod guard;
mod maker;
mod market;
mod recovery;
mod rollover;
mod stages;

use super::*;

impl Data {
    // All incoming claims, including segregated cash, share the matching
    // engine's native-atom credit bound.
    pub(crate) const CLAIM_LIMIT: u128 = MAX_AMOUNT;
}

use std::collections::BTreeMap;

#[cdk_rsx::dto]
pub struct Level {
    pub price: u128,
    pub amount: u128,
}

#[cdk_rsx::dto]
#[derive(Clone)]
pub struct Order {
    pub id: u64,
    pub route_peer: u64,
    pub key: u64,
    pub side: u8,
    pub kind: u8,
    pub status: u8,
    pub amount: u128,
    pub price: u128,
    pub filled: u128,
    pub remaining: u128,
    pub gross: u128,
    pub fee: u128,
    pub held: u128,
    pub created_ns: u64,
    pub deadline_ns: u64,
}

#[cdk_rsx::dto]
pub struct Fill {
    pub id: u64,
    pub key: u64,
    pub side: u8,
    pub maker: bool,
    pub amount: u128,
    pub price: u128,
    pub gross: u128,
    pub fee: u128,
    pub at_ns: u64,
}

#[cdk_rsx::dto]
pub struct Book {
    pub asset: u8,
    pub now_ns: u64,
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
    pub orders: Vec<Order>,
    pub fills: Vec<Fill>,
}

#[cdk_rsx::dto]
pub struct SpotQuote {
    pub code: u8,
    pub asset: u8,
    pub side: u8,
    pub amount: u128,
    pub price: u128,
    pub gross: u128,
    pub held_asset: u8,
    pub held: u128,
    pub maker_fee: u128,
    pub taker_fee: u128,
    pub vault: u128,
    pub treasury: u128,
}

/// Price fixture at the submitted price. Price improvement and per-slice
/// rounding mean this is not an execution estimate against current depth.
#[cdk_rsx::query]
fn spot_quote(asset: u8, side: u8, amount: u128, price: u128) -> SpotQuote {
    estimate(asset, side, amount, price)
}

pub(super) fn estimate(asset: u8, side: u8, amount: u128, price: u128) -> SpotQuote {
    let (code, held, gross) = match units::admit(asset, side, amount, price) {
        Ok(h) => (0, h, cost(asset, amount, price).expect("validated cost").0),
        Err(code) => (code, 0, 0),
    };
    let (maker_fee, taker_fee, vault, treasury) = fees(gross);
    SpotQuote {
        code,
        asset,
        side,
        amount,
        price,
        gross,
        held_asset: if side == BUY { 0 } else { asset },
        held,
        maker_fee,
        taker_fee,
        vault,
        treasury,
    }
}

pub(super) fn snapshot(d: &Data, who: Principal, asset: u8, now_ns: u64) -> Book {
    effective_snapshot(d, who, asset, now_ns, 0)
}

fn effective_status(t: &Ticket, now_ns: u64, due: u64) -> u8 {
    // Expired orders can no longer trade. They still own their reservation
    // until a cancellation or sweep commits.
    if t.status == RESTING && (t.past(now_ns) || due & (1 << (t.owner - 1)) != 0) {
        EXPIRED
    } else {
        t.status
    }
}

fn order_row(index: usize, t: &Ticket, status: u8) -> Order {
    Order {
        id: index as u64 + 1,
        route_peer: t.route_peer,
        key: t.key,
        side: t.side,
        kind: t.kind,
        status,
        amount: t.amount,
        price: t.price,
        filled: t.filled,
        remaining: t.remaining(),
        gross: t.gross,
        fee: t.fee,
        held: t.held,
        created_ns: t.created_ns,
        deadline_ns: t.deadline_ns,
    }
}

// Fill IDs are global execution positions, not indices into the filtered rows.
fn owned_fills(d: &Data, owner: u8, asset: Option<u8>) -> impl Iterator<Item = (u8, Fill)> {
    d.books.trades[..d.books.fills as usize]
        .iter()
        .enumerate()
        .filter_map(move |(index, e)| {
            let maker = &d.books.orders[e.maker as usize];
            if asset.is_some_and(|s| maker.asset != s) {
                return None;
            }
            let taker = &d.books.orders[e.taker as usize];
            let (own, is_maker) = if owner == maker.owner {
                (maker, true)
            } else if owner == taker.owner {
                (taker, false)
            } else {
                return None;
            };
            let (maker_fee, taker_fee, _, _) = fees(e.gross);
            let fill = Fill {
                id: index as u64 + 1,
                key: own.key,
                side: own.side,
                maker: is_maker,
                amount: e.amount,
                price: e.price,
                gross: e.gross,
                fee: if is_maker { maker_fee } else { taker_fee },
                at_ns: e.at_ns,
            };
            Some((maker.asset, fill))
        })
}

fn effective_snapshot(d: &Data, who: Principal, asset: u8, now_ns: u64, due: u64) -> Book {
    let owner = d.seat(who);
    let mut bids = BTreeMap::<u128, u128>::new();
    let mut asks = BTreeMap::<u128, u128>::new();
    let mut orders = Vec::new();
    let mut fills = Vec::new();
    for (index, t) in d.books.orders().iter().enumerate() {
        if t.asset != asset {
            continue;
        }
        let status = effective_status(t, now_ns, due);
        if status == RESTING {
            let map = if t.side == BUY { &mut bids } else { &mut asks };
            // At most 128 entries of <= 10^28 atoms per price.
            *map.entry(t.price).or_default() += t.remaining();
        }
        if owner == Some(t.owner) {
            orders.push(order_row(index, t, status));
        }
    }
    if let Some(id) = owner {
        fills.extend(owned_fills(d, id, Some(asset)).map(|(_, f)| f));
    }
    let level = |(price, amount)| Level { price, amount };
    Book {
        asset,
        now_ns,
        bids: bids.into_iter().rev().map(level).collect(),
        asks: asks.into_iter().map(level).collect(),
        orders,
        fills,
    }
}

fn global_ids(
    h: &crate::venue::memory::current::Archive,
    orders: &mut [Order],
    fills: &mut [Fill],
) {
    for row in orders {
        row.id = h.ids[row.id as usize - 1];
    }
    for fill in fills {
        fill.id += h.through;
    }
}

#[cdk_rsx::query]
fn book(asset: u8) -> Book {
    let caller = api::msg_caller();
    let now = api::time();
    crate::root::read(|app| {
        let v = app.venue();
        let mask = v.due(now)?;
        v.inspect_archive(|d, h| {
            let mut book = effective_snapshot(d, caller, asset, now, mask);
            global_ids(h, &mut book.orders, &mut book.fills);
            book
        })
    })
}
