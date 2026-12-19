//! One caller, one revision. The private release decision stays immutable
//! while the linked ticket can receive further fills and move to the archive.
use super::*;
#[cfg(test)]
use crate::venue::LIMIT_RELEASED;
use crate::venue::stage_api::StageReceipt;

#[path = "handles.rs"]
mod handles;

#[cdk_rsx::dto]
pub struct StageDetail {
    pub receipt: StageReceipt,
    pub order: Option<Order>,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct StageList {
    pub code: u8,
    pub revision: u64,
    pub now_ns: u64,
    pub next: u64,
    pub rows: Vec<StageDetail>,
}

// The taker pass can meet 127 peers. Later maker fills can span any
// number of compacted books. See verification/sellbounds for the bound.
fn sale_proceeds(
    filled: u128,
    at_limit: u128,
    initial: u128,
    initial_fee: u128,
    gross: u128,
    fee: u128,
) -> bool {
    if gross < initial || fee < initial_fee || initial_fee > initial / 1000 {
        return false;
    }
    let later = gross - initial;
    let maker_fee = fee - initial_fee;
    if maker_fee > later / 2000 || initial - 1000 * initial_fee > 127 * 999 {
        return false;
    }
    if filled == 0 {
        return gross == 0;
    }
    // Both differences are nonnegative and their sum is at most gross.
    let takers = (initial - 999 * initial_fee).min(127);
    let makers = later - 1999 * maker_fee;
    let slices = (takers + makers).min(filled);
    // Compare the shortfall to the number of slices without adding to gross.
    at_limit.saturating_sub(gross) < slices
}

impl MyOrder {
    fn matches_release(&self, r: &StageReceipt) -> bool {
        let t = &self.order;
        let Ok(Some(price)) = r.execution_price(r.final_ns) else {
            return false;
        };
        if units::admit(r.asset, r.side, r.amount, r.price) != Ok(r.reserved) {
            return false;
        }
        (
            self.asset,
            t.id,
            t.key,
            t.kind,
            t.side,
            t.amount,
            t.price,
            t.created_ns,
            t.deadline_ns,
        ) == (
            r.asset,
            r.order_id,
            r.key,
            LIMIT,
            r.side,
            r.amount,
            price,
            r.final_ns,
            r.deadline_ns,
        ) && t.route_peer == 0
            && t.gross >= r.gross
            && t.fee >= r.fee
            && t.held <= r.reserved
            && (t.side != SELL
                || units::cost(r.asset, t.filled, price).is_ok_and(|(floor, _)| {
                    sale_proceeds(t.filled, floor, r.gross, r.fee, t.gross, t.fee)
                }))
    }
}

fn join(
    d: &Data,
    h: &crate::venue::memory::current::Archive,
    who: Principal,
    rows: Vec<StageReceipt>,
    now: u64,
    mask: u64,
) -> Option<Vec<StageDetail>> {
    let keys: Vec<_> = rows
        .iter()
        .filter(|r| r.released_limit())
        .map(|r| r.key)
        .collect();
    let mut tickets = if keys.is_empty() {
        Vec::new()
    } else {
        archive::statuses(d, h, who, &keys, now, mask)
    }
    .into_iter();
    rows.into_iter()
        .map(|r| {
            let order = if r.released_limit() {
                let mine = tickets.next()??;
                if !mine.matches_release(&r) {
                    return None;
                }
                Some(mine.order)
            } else {
                None
            };
            Some(StageDetail { receipt: r, order })
        })
        .collect()
}

#[cdk_rsx::query]
fn stage_detail(key: u64) -> StageDetail {
    let who = api::msg_caller();
    let now = api::time();
    root::read(|app| {
        let v = app.venue();
        let receipt = v.stage_row(who, key)?;
        let mask = v.due(now)?;
        v.inspect_archive(|d, h| {
            join(d, h, who, vec![receipt], now, mask)
                .and_then(|mut data| data.pop())
                .unwrap_or_else(|| StageDetail {
                    receipt: StageReceipt {
                        code: 251,
                        ..Default::default()
                    },
                    order: None,
                })
        })
    })
}

#[cdk_rsx::query]
fn stage_list(before: u64, limit: u8) -> StageList {
    let who = api::msg_caller();
    let now = api::time();
    root::read(|app| {
        let v = app.venue();
        let page = v.stage_rows(who, before, limit, now)?;
        let mask = v.due(now)?;
        v.inspect_archive(|d, h| match join(d, h, who, page.rows, now, mask) {
            Some(rows) => StageList {
                code: page.code,
                revision: page.revision,
                now_ns: now,
                next: page.next,
                rows,
            },
            None => StageList {
                code: 251,
                ..Default::default()
            },
        })
    })
}

/// Aggregate posted protocol claims only. No account or ledger call is needed.
#[derive(Default)]
#[cdk_rsx::dto]
pub struct ProtocolFees {
    pub code: u8,
    pub vault: u128,
    pub treasury: u128,
    pub revision: u64,
}

#[cdk_rsx::query]
fn protocol_fees(asset: u8) -> ProtocolFees {
    root::read(|app| {
        app.venue().inspect(|d| {
            if !d.configured(asset) {
                return ProtocolFees {
                    code: 2,
                    ..Default::default()
                };
            }
            let k = asset as usize;
            ProtocolFees {
                code: 0,
                vault: d.vault[k],
                treasury: d.treasury[k],
                revision: d.seat(api::msg_caller()).map_or(0, |_| d.revision),
            }
        })
    })
}

#[test]
fn full_limit_page_with_all_public_tickets_round_trips() {
    use cdk_rsx::wire::{self, DEFAULT_LIMITS};
    let n = u64::MAX;
    let q = u128::MAX;
    let b = u8::MAX;
    let rows = (0..32)
        .map(|_| StageDetail {
            receipt: StageReceipt {
                code: 0,
                asset: b,
                side: b,
                status: LIMIT_RELEASED,
                source: b,
                key: n,
                sequence: n,
                ordinal: n,
                epoch: n,
                created_ns: n,
                deadline_ns: n,
                final_ns: n,
                order_id: n,
                round: n,
                dispatch_ns: n,
                observed_ns: n,
                applied_ns: n,
                amount: q,
                price: q,
                reserved: q,
                gross: q,
                fee: q,
                mark: q,
            },
            order: Some(Order {
                id: n,
                route_peer: n,
                key: n,
                side: b,
                kind: LIMIT,
                status: b,
                amount: q,
                price: q,
                filled: q,
                remaining: q,
                gross: q,
                fee: q,
                held: q,
                created_ns: n,
                deadline_ns: n,
            }),
        })
        .collect();
    let page = StageList {
        code: 0,
        revision: n,
        now_ns: n,
        next: n,
        rows,
    };
    let bytes = wire::with_encoded((page,), DEFAULT_LIMITS, <[u8]>::to_vec).unwrap();
    assert!(bytes.len() < DEFAULT_LIMITS.bytes / 2);
    let (decoded,): (StageList,) = wire::decode(&bytes, DEFAULT_LIMITS).unwrap();
    assert_eq!(decoded.rows.len(), 32);
    for row in decoded.rows {
        let t = row.order.unwrap();
        assert_eq!((row.receipt.order_id, t.id, t.held, t.fee), (n, n, q, q));
    }
}

#[test]
fn released_asks_check_both_fee_phases_and_per_fill_rounding() {
    // At 2,000 atoms a maker can pay one, a taker can pay two.
    assert!(sale_proceeds(1, 2000, 0, 0, 2000, 1));
    assert!(!sale_proceeds(1, 2000, 0, 0, 2000, 2));
    assert!(sale_proceeds(1, 2000, 2000, 2, 2000, 2));
    assert!(!sale_proceeds(1, 2000, 2000, 3, 2000, 3));
    assert!(sale_proceeds(2, 4001, 2000, 2, 4000, 3));
    assert!(!sale_proceeds(2, 4002, 2000, 2, 4000, 3));
    assert!(sale_proceeds(201, 401, 0, 0, 201, 0));
    assert!(!sale_proceeds(201, 402, 0, 0, 201, 0));
    assert!(sale_proceeds(0, 0, 0, 0, 0, 0));
    assert!(!sale_proceeds(1, 0, 0, 0, 0, 0));
    assert!(!sale_proceeds(0, 0, 0, 0, 1, 0));
    assert!(!sale_proceeds(1, 1, 0, 0, u128::MAX, u128::MAX));
    assert!(sale_proceeds(2, u128::MAX, 1, 0, u128::MAX, 0));
}
