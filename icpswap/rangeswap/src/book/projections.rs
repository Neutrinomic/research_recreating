//! Read through the pool's authoritative snapshot. Public pages contain no
//! account, approval, request, execution or ledger receipt information.
//! An order is identified by its own ID even after a position is reused.
use super::{Data, INSUFFICIENT, INVALID, OK, POLICY, SLIPPAGE, index, positions as pos};
use crate::{amm, liquidity::limbs, root};
use cdk_rsx::{Principal, api};
use num_bigint::BigUint;
use std::cmp::Reverse;
use std::collections::BTreeMap;

fn read<T>(f: impl FnOnce(&Data) -> T) -> T {
    root::read(|app| {
        let book = app.book();
        let data = book.memory.read()?;
        Ok(f(&data))
    })
}

// Exact raw token1/token0 price = numerator / 2^192. Inverting the
// fraction preserves precision even at the ends of the tick domain.
fn numerator(sqrt: amm::Price) -> Vec<u64> {
    let n = sqrt
        .into_iter()
        .rev()
        .fold(BigUint::default(), |x, w| (x << 64usize) + w);
    (&n * &n).to_u64_digits()
}

#[cdk_rsx::dto]
pub struct MarketSnapshot {
    pub pool: Principal,
    pub key: String,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub fee_ppm: u32,
    pub spacing: i32,
    pub tick: i32,
    pub sqrt: Vec<u64>,
    pub price_x192: Vec<u64>,
    pub active: Vec<u64>,
    pub max_per_tick: Vec<u64>,
    pub next_position: u64,
    pub wraps: Vec<u64>,
    pub orders: bool,
    pub mode: u8,
    pub retired: bool,
}

#[cdk_rsx::query]
fn market_snapshot() -> Option<MarketSnapshot> {
    read(|d| {
        if d.epoch == 0 {
            return None;
        }
        let m = &d.market;
        let [ledger0, ledger1] = d.ledgers;
        let mut names = [ledger0.to_text(), ledger1.to_text()];
        names.sort();
        Some(MarketSnapshot {
            pool: api::canister_self(),
            key: format!("{}_{}_{}", names[0], names[1], m.fee_ppm),
            ledger0,
            ledger1,
            fee_ppm: m.fee_ppm,
            spacing: m.spacing,
            tick: m.tick,
            sqrt: m.sqrt.to_vec(),
            price_x192: numerator(m.sqrt),
            active: limbs(m.active),
            max_per_tick: limbs(m.max_per_tick()?),
            next_position: d.portfolio.next_position_id(),
            wraps: m.wraps.to_vec(),
            orders: d.policy.orders,
            mode: d.mode,
            retired: d.policy.retired,
        })
    })
}

#[cdk_rsx::dto]
pub struct StrictQuote {
    pub code: u8,
    pub maximum: Option<u64>,
    pub quote: Option<crate::Quote>,
}

// Like quote, a preview never checks a wallet balance or reserves a fill.
// A capacity error reports the maximum without presenting it as a trade.
#[cdk_rsx::query]
fn quote_for_all(zero_for_one: bool, amount: u64) -> StrictQuote {
    read(|d| {
        let reject = |code| StrictQuote {
            code,
            maximum: None,
            quote: None,
        };
        let caller = api::msg_caller();
        if !d.can_quote(caller) {
            return reject(POLICY);
        }
        if amount == 0 || amount > 1_000_000_000_000 {
            return reject(INVALID);
        }
        let Some(f) = d.market.quote(zero_for_one, amount).map(|d| d.fill) else {
            return reject(SLIPPAGE);
        };
        if f.used != amount {
            return StrictQuote {
                code: INSUFFICIENT,
                maximum: Some(f.used),
                quote: None,
            };
        }
        StrictQuote {
            code: OK,
            maximum: None,
            quote: Some(crate::Quote {
                used: f.used,
                gross: f.gross,
                fee: f.fee,
                tick: f.next.tick,
                residual: 0,
                net: f.gross.saturating_sub(d.fees[usize::from(zero_for_one)]),
                sqrt: f.next.sqrt.to_vec(),
            }),
        }
    })
}

#[cdk_rsx::dto]
pub struct PricedTick {
    pub id: i32,
    pub gross: Vec<u64>,
    pub negative: bool,
    pub net: Vec<u64>,
    pub outside0: Vec<u64>,
    pub outside1: Vec<u64>,
    pub sqrt: Vec<u64>,
    pub price_x192: Vec<u64>,
}

#[cdk_rsx::query]
fn tick_infos(after: i32, limit: u8) -> Vec<PricedTick> {
    read(|d| {
        d.market
            .page(after)
            .take(usize::from(limit.min(32)))
            .map(|t| {
                let sqrt = amm::price_at(t.id).expect("initialized tick");
                PricedTick {
                    id: t.id,
                    gross: limbs(t.gross),
                    negative: t.net < 0,
                    net: limbs(t.net.unsigned_abs()),
                    outside0: t.outside[0].to_vec(),
                    outside1: t.outside[1].to_vec(),
                    sqrt: sqrt.to_vec(),
                    price_x192: numerator(sqrt),
                }
            })
            .collect()
    })
}

#[cdk_rsx::dto]
pub struct TickWord {
    pub word: i32,
    pub bits: Vec<u64>,
}

#[cfg(test)]
fn bitmaps(m: &amm::Market) -> Vec<TickWord> {
    let mut words = BTreeMap::<i32, [u64; 4]>::new();
    for t in m.ticks() {
        let compressed = t.id.div_euclid(m.spacing);
        let bit = compressed.rem_euclid(256) as usize;
        let word = words.entry(compressed.div_euclid(256)).or_default();
        word[bit / 64] |= 1u64 << (bit % 64);
    }
    words
        .into_iter()
        .map(|(word, bits)| TickWord {
            word,
            bits: bits.to_vec(),
        })
        .collect()
}

#[cdk_rsx::query]
fn tick_bitmaps() -> Vec<TickWord> {
    read(|d| {
        d.market
            .words()
            .map(|(word, bits)| TickWord {
                word,
                bits: bits.to_vec(),
            })
            .collect()
    })
}

#[cdk_rsx::dto]
pub struct TickSum {
    pub negative: bool,
    pub magnitude: Vec<u64>,
}

#[cdk_rsx::query]
fn sum_tick() -> TickSum {
    read(|d| {
        let net = d
            .market
            .page(i32::MIN)
            .try_fold(0i128, |n, t| n.checked_add(t.net))
            .expect("bounded tick prefix");
        TickSum {
            negative: net < 0,
            magnitude: limbs(net.unsigned_abs()),
        }
    })
}

#[cdk_rsx::dto]
pub struct PositionAmounts {
    pub id: u64,
    pub lower: i32,
    pub upper: i32,
    pub liquidity: Vec<u64>,
    pub principal0: u64,
    pub principal1: u64,
    pub income0: u64,
    pub income1: u64,
    pub last0: Vec<u64>,
    pub last1: Vec<u64>,
}

#[cdk_rsx::dto]
pub struct PositionPage {
    pub total: u32,
    pub rows: Vec<PositionAmounts>,
}

#[cdk_rsx::query]
fn position_page(mine: bool, after: u64, limit: u8) -> PositionPage {
    let owner = mine.then(api::msg_caller);
    read(|d| {
        let total = owner.map_or_else(
            || d.portfolio.live_count(),
            |who| d.portfolio.owned_count(who),
        );
        let rows = d
            .portfolio
            .page(owner, after, limit)
            .into_iter()
            .map(|p| {
                let v = d
                    .portfolio
                    .preview(&d.market, p.id)
                    .expect("live liquidity preview");
                let [last0, last1] = p.last_growth();
                PositionAmounts {
                    id: p.id,
                    lower: p.lower,
                    upper: p.upper,
                    liquidity: limbs(p.liquidity),
                    principal0: v.principal[0],
                    principal1: v.principal[1],
                    income0: v.income[0],
                    income1: v.income[1],
                    last0: last0.to_vec(),
                    last1: last1.to_vec(),
                }
            })
            .collect();
        PositionPage {
            total: total as u32,
            rows,
        }
    })
}

// Aggregate range accounting is a stored snapshot. Per-position income
// above is refreshed and rounded per ID, with the protocol share removed.
#[cdk_rsx::dto]
pub struct RangePosition {
    pub lower: i32,
    pub upper: i32,
    pub liquidity: Vec<u64>,
    pub last0: Vec<u64>,
    pub last1: Vec<u64>,
    pub unallocated0: u64,
    pub unallocated1: u64,
}

fn ranges(
    d: &Data,
    after: Option<(i32, i32)>,
    at: Option<(i32, i32)>,
) -> impl Iterator<Item = RangePosition> {
    d.portfolio.range_snapshots(after, at).map(
        |(lower, upper, l, [a, b], [unallocated0, unallocated1])| RangePosition {
            lower,
            upper,
            liquidity: limbs(l),
            last0: a.to_vec(),
            last1: b.to_vec(),
            unallocated0,
            unallocated1,
        },
    )
}

#[cdk_rsx::query]
fn range_positions(after: Option<(i32, i32)>, limit: u8) -> Vec<RangePosition> {
    read(|d| {
        ranges(d, after, None)
            .take(usize::from(limit.min(32)))
            .collect()
    })
}

#[cdk_rsx::query]
fn range_position(lower: i32, upper: i32) -> Option<RangePosition> {
    read(|d| ranges(d, None, Some((lower, upper))).next())
}

#[cdk_rsx::dto]
pub struct RestingOrder {
    pub position: u64,
    pub order: u64,
    pub upper_order: bool,
    pub lower: i32,
    pub upper: i32,
    pub limit: i32,
    pub placed: u64,
    pub input0: u64,
    pub input1: u64,
}

// A locked position's liquidity cannot change. Placement was strictly
// outside the range, so recover its original amounts at that same edge,
// even after a trade has converted some of the principal.
fn resting(m: &amm::Market, p: &pos::Position) -> RestingOrder {
    let mut at_placement = *m;
    at_placement.sqrt =
        amm::price_at(if p.upper_order { p.lower } else { p.upper }).expect("valid order edge");
    let [input0, input1] = amm::amounts(&at_placement, p.lower, p.upper, p.liquidity, false)
        .expect("single-sided placement");
    RestingOrder {
        position: p.id,
        order: p.order,
        upper_order: p.upper_order,
        lower: p.lower,
        upper: p.upper,
        limit: p.limit,
        placed: p.placed,
        input0,
        input1,
    }
}

#[cdk_rsx::dto]
pub struct RestingBook {
    pub enabled: bool,
    pub lower: Vec<RestingOrder>,
    pub upper: Vec<RestingOrder>,
}

fn orders(d: &Data, owner: Option<Principal>) -> RestingBook {
    let (mut upper, mut lower): (Vec<_>, Vec<_>) = d
        .portfolio
        .locked()
        .filter(|p| p.state == pos::RESTING && owner.is_none_or(|o| o == p.owner))
        .map(|p| resting(&d.market, p))
        .partition(|p| p.upper_order);
    lower.sort_unstable_by_key(|r| Reverse((r.limit, r.placed, r.order)));
    upper.sort_unstable_by_key(|r| (r.limit, r.placed, r.order));
    RestingBook {
        enabled: d.policy.orders,
        lower,
        upper,
    }
}

#[cdk_rsx::query]
fn limit_orders(mine: bool) -> RestingBook {
    read(|d| orders(d, mine.then(api::msg_caller)))
}

#[cdk_rsx::query]
fn sorted_user_limit_orders() -> Vec<RestingOrder> {
    read(|d| {
        let mut book = orders(d, Some(api::msg_caller()));
        book.upper.append(&mut book.lower);
        book.upper
            .sort_unstable_by_key(|p| Reverse((p.placed, p.order)));
        book.upper
    })
}

#[cdk_rsx::dto]
pub struct OrderProgress {
    pub position: u64,
    pub order: u64,
    pub state: u8,
    pub limit: i32,
    pub placed: u64,
    pub upper_order: bool,
    pub attempts: u8,
    pub retry_at: u64,
    pub remaining: Vec<u64>,
}

fn progress(p: &pos::Position) -> OrderProgress {
    OrderProgress {
        position: p.id,
        order: p.order,
        state: p.state,
        limit: p.limit,
        placed: p.placed,
        upper_order: p.upper_order,
        attempts: p.attempts,
        retry_at: p.retry_at,
        remaining: limbs(p.liquidity),
    }
}

#[cdk_rsx::dto]
pub struct OrderQueue {
    pub pending: Option<OrderProgress>,
    pub stack: Vec<OrderProgress>,
}

#[cdk_rsx::query]
fn limit_order_queue() -> OrderQueue {
    read(|d| {
        let mut stack: Vec<_> = d
            .portfolio
            .locked()
            .filter(|p| p.state == pos::SELECTED)
            .collect();
        stack.sort_unstable_by_key(|p| Reverse(p.stack_rank()));
        OrderQueue {
            pending: d
                .portfolio
                .locked()
                .find(|p| p.state == pos::EXECUTING)
                .map(progress),
            stack: stack.into_iter().map(progress).collect(),
        }
    })
}

// Current failures only: retry, replacement, transfer or closure can
// change this view. The placement history below survives all four.
#[cdk_rsx::query]
fn failed_limit_orders() -> Vec<OrderProgress> {
    let caller = api::msg_caller();
    read(|d| {
        let mut rows: Vec<_> = d.portfolio.failed(caller).map(progress).collect();
        rows.sort_unstable_by_key(|p| p.order);
        rows
    })
}

#[cdk_rsx::dto]
pub struct OrderEvent {
    pub placement: u64,
    pub position: u64,
    pub order: u64,
    pub limit: i32,
    pub state: Option<u8>,
    pub exit: Option<u64>,
    pub settled: bool,
}

#[cdk_rsx::dto]
#[derive(Default)]
pub struct OrderHistory {
    pub rows: Vec<OrderEvent>,
    pub next: Option<u64>,
}

// Scan at most 32 of this owner's retained requests, even if none are
// orders. Continue after 'next' even on an empty page. A replacement has
// no exit receipt. Never substitute its status for an older order's.
fn history(d: &Data, caller: Principal, after: u64, limit: u8) -> OrderHistory {
    let mut page = OrderHistory::default();
    let (Some(user), Some(first)) = (d.user(caller), after.checked_add(1)) else {
        return page;
    };
    let prefix = user as u16;
    let mut requests = d
        .requests
        .range(index::key(prefix, first)..=index::key(prefix, u64::MAX));
    let mut last = None;
    for (key, slot) in requests.by_ref().take(usize::from(limit.min(32))) {
        last = Some(*key as u64);
        let row = &d.rows[slot];
        if row.terms.route != super::LIQUIDITY || row.command.op != pos::PLACE {
            continue;
        }
        let exit = d
            .order_exits
            .get(&index::key(prefix, row.order))
            .map(|s| &d.rows[s]);
        let current = d
            .portfolio
            .get(row.position)
            .filter(|p| p.order == row.order && p.owner == caller);
        page.rows.push(OrderEvent {
            placement: row.terms.id,
            position: row.position,
            order: row.order,
            limit: row.command.limit,
            state: exit
                .map(|r| r.order_state)
                .or_else(|| current.map(|p| p.state)),
            exit: exit.map(|r| r.terms.id),
            settled: exit.is_some_and(|r| r.settled()),
        });
    }
    if requests.next().is_some() {
        page.next = last;
    }
    page
}

#[cdk_rsx::query]
fn order_history(after: u64, limit: u8) -> OrderHistory {
    read(|d| history(d, api::msg_caller(), after, limit))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bitmap_uses_signed_words_and_nonzero_gross_at_shared_edges() {
        let mut market = amm::initial();
        amm::change(&mut market, -120, -60, 1_000_000, true).unwrap();
        let words = bitmaps(&market);
        assert_eq!(words.len(), 2);
        assert_eq!(words[0].word, -1);
        assert_eq!(words[0].bits, [0, 0, 0, 3u64 << 62]);
        assert_eq!(words[1].bits, [2, 0, 0, 0]);
        assert_eq!(market.ticks()[1].net, 0);
        assert_eq!(numerator(market.sqrt), [0, 0, 0, 1]);
    }

    #[test]
    fn placement_amounts_do_not_follow_current_conversion() {
        let m = amm::initial();
        let mut p = pos::Position::default();
        p.lower = 60;
        p.upper = 180;
        p.upper_order = true;
        p.liquidity = 1_000_000;
        let mut moved = m;
        moved.sqrt = amm::price_at(160).unwrap();
        let a = resting(&m, &p);
        let b = resting(&moved, &p);
        assert_eq!(a.input0, b.input0);
        assert_eq!(b.input1, 0);
        assert!(amm::amounts(&moved, 60, 180, p.liquidity, false).unwrap()[0] < b.input0);
    }
}
