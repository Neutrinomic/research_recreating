//! One read of the same committed execution prefix used by private receipts.
//! No pending intent, indicative quote or unfilled FOK contributes a print.
//! IDs are one-based global fill positions, never ticket IDs or player keys.
use super::*;
use crate::venue::memory::current::Archive;
use std::ops::Bound::{Excluded, Included};

const LIMIT_ROWS: u8 = 100;
const DAY: u64 = 86_400 * SECOND;

#[cdk_rsx::dto]
pub struct PublicTrade {
    pub id: u64,
    pub at_ns: u64,
    pub amount: u128,
    pub price: u128,
}

#[cdk_rsx::dto]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub struct Candle {
    pub start_ns: u64,
    pub open: u128,
    pub high: u128,
    pub low: u128,
    pub close: u128,
    pub volume: u128,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct MarketData {
    pub code: u8,
    pub asset: u8,
    pub interval_secs: u32,
    pub high_water: u64,
    pub next_after: u64,
    pub has_more: bool,
    pub now_ns: u64,
    pub last: u128,
    pub volume_24h: u128,
    pub open_24h: u128,
    pub trades: Vec<PublicTrade>,
    pub candles: Vec<Candle>,
}

// A page and its market statistics must use the same read-only Store
// image. Compaction moves the split between the two runs, never their IDs.
struct Tape<'a> {
    d: &'a Data,
    h: &'a Archive,
    asset: u8,
}

enum View {
    Chart(u32),
    Trades,
    Recent,
}

impl Tape<'_> {
    fn valid(&self, id: u64) -> bool {
        if id == 0 {
            return true;
        }
        if id <= self.h.through {
            return self.h.tapes.contains(&(self.asset, id));
        }
        let offset = id - self.h.through - 1;
        let book = &self.d.books;
        offset < u64::from(book.fills)
            && book.orders[book.trades[offset as usize].maker as usize].asset == self.asset
    }

    // Only the requested market's retained IDs in (after, end]. The
    // current run has at most 128 rows, including all other markets.
    fn rows(
        &self,
        after: u64,
        end: u64,
    ) -> impl DoubleEndedIterator<Item = (PublicTrade, u128)> + '_ {
        let archived_end = end.min(self.h.through);
        let archived = self
            .h
            .tapes
            .range((
                Excluded((self.asset, after.min(archived_end))),
                Included((self.asset, archived_end)),
            ))
            .map(|&(_, id)| {
                let f = &self.h.fills[&id];
                assert_eq!(f.asset, self.asset, "invalid market tape index");
                (
                    PublicTrade {
                        id,
                        at_ns: f.at_ns,
                        price: f.price,
                        amount: f.amount,
                    },
                    f.gross,
                )
            });
        let start = after.saturating_sub(self.h.through) as usize;
        let stop = end.saturating_sub(self.h.through) as usize;
        let book = &self.d.books;
        let current = book.trades[start..stop]
            .iter()
            .enumerate()
            .filter_map(move |(offset, f)| {
                if book.orders[f.maker as usize].asset != self.asset {
                    return None;
                }
                let id = self.h.through + (start + offset) as u64 + 1;
                Some((
                    PublicTrade {
                        id,
                        at_ns: f.at_ns,
                        price: f.price,
                        amount: f.amount,
                    },
                    f.gross,
                ))
            });
        archived.chain(current)
    }

    fn page(&self, cursor: u64, through: u64, limit: u8, view: View, now: u64) -> MarketData {
        let mut page = MarketData {
            asset: self.asset,
            interval_secs: match view {
                View::Chart(seconds) => seconds,
                _ => 0,
            },
            now_ns: now,
            ..Default::default()
        };
        if self.asset == 0
            || self.asset as usize >= ASSETS
            || !self.valid(cursor)
            || !self.valid(through)
            || (through != 0 && cursor > through)
        {
            page.code = 2;
            return page;
        }
        if !(1..=LIMIT_ROWS).contains(&limit)
            || matches!(view, View::Chart(n) if !matches!(n, 60 | 300 | 900 | 3600 | 14400 | 86400 | 604800))
        {
            page.code = 5;
            return page;
        }

        page.next_after = cursor;
        page.high_water = if through != 0 {
            through
        } else {
            let tip = self
                .h
                .through
                .checked_add(u64::from(self.d.books.fills))
                .expect("fill IDs");
            self.rows(0, tip).next_back().map_or(0, |(t, _)| t.id)
        };
        if let View::Recent = view {
            let end = if cursor == 0 {
                page.high_water
            } else {
                cursor - 1
            };
            page.take_page(self.rows(0, end).rev(), limit);
        } else {
            page.take_page(self.rows(cursor, page.high_water), limit);
        }
        if let View::Chart(_) = view {
            // Newest first lets us stop as soon as both windows are
            // complete. Never discard an older print in the 100th bar.
            let cutoff = now.saturating_sub(DAY);
            let width = u64::from(page.interval_secs) * SECOND;
            for (f, gross) in self.rows(0, page.high_water).rev() {
                if f.id == page.high_water {
                    page.last = f.price;
                }
                // Quote atoms are floored per fill, never on a volume sum.
                // The bounded journal and per-order atom cap bound both sums.
                if (cutoff..=now).contains(&f.at_ns) {
                    page.open_24h = f.price;
                    page.volume_24h += gross;
                }
                let start_ns = f.at_ns / width * width;
                if let Some(bar) = page
                    .candles
                    .last_mut()
                    .filter(|bar| bar.start_ns == start_ns)
                {
                    // Reverse global ID order preserves the first and last
                    // committed prices even for equal timestamps.
                    bar.open = f.price;
                    bar.high = bar.high.max(f.price);
                    bar.low = bar.low.min(f.price);
                    bar.volume += f.amount;
                } else if page.candles.len() < usize::from(LIMIT_ROWS) {
                    page.candles.push(Candle {
                        start_ns,
                        open: f.price,
                        high: f.price,
                        low: f.price,
                        close: f.price,
                        volume: f.amount,
                    });
                } else if f.at_ns < cutoff {
                    break;
                }
            }
            page.candles.reverse();
        }
        page
    }
}

impl MarketData {
    fn take_page(&mut self, mut rows: impl Iterator<Item = (PublicTrade, u128)>, limit: u8) {
        for (f, _) in rows.by_ref().take(usize::from(limit)) {
            self.next_after = f.id;
            self.trades.push(f);
        }
        self.has_more = rows.next().is_some();
    }
}

fn query(asset: u8, cursor: u64, through: u64, limit: u8, view: View) -> MarketData {
    let now = api::time();
    crate::root::read(|app| {
        app.venue()
            .inspect_archive(|d, h| Tape { d, h, asset }.page(cursor, through, limit, view, now))
    })
}

/// Pass (after, through) = (0, 0) to start. While has_more, pass
/// (next_after, high_water). To poll new fills, pass (high_water, 0).
/// Prices use E8, candle volume uses base atoms and volume_24h quote atoms.
#[cdk_rsx::query]
fn market_data(asset: u8, after: u64, through: u64, limit: u8, interval_secs: u32) -> MarketData {
    query(asset, after, through, limit, View::Chart(interval_secs))
}

/// Ascending trade IDs only. Retain the initial market_data statistics.
/// Interval, price and volume summaries are zero. Candles are empty.
#[cdk_rsx::query]
fn market_trades(asset: u8, after: u64, through: u64, limit: u8) -> MarketData {
    query(asset, after, through, limit, View::Trades)
}

/// Descending trade IDs only. Start at before=0, optionally pinned by
/// through. Continue with before=next_after, through=high_water. The
/// before cursor is exclusive. No statistics are computed.
#[cdk_rsx::query]
fn market_recent(asset: u8, before: u64, through: u64, limit: u8) -> MarketData {
    query(asset, before, through, limit, View::Recent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::decide;

    fn read(
        d: &Data,
        asset: u8,
        after: u64,
        through: u64,
        limit: u8,
        interval: u32,
        now: u64,
    ) -> MarketData {
        Tape {
            d,
            h: &Archive::empty(0),
            asset,
        }
        .page(after, through, limit, View::Chart(interval), now)
    }

    fn who(i: u8) -> Principal {
        Principal::from_slice(&[i, 1])
    }

    fn accounts() -> Box<Data> {
        let mut d = Box::new(Data::default());
        d.count = 3;
        for id in 1..=3 {
            d.user_mut(id).who = who(id)
        }
        for s in 0..ASSETS {
            d.ledger[s] = who(100 + s as u8);
            d.mint[s] = who(200 + s as u8);
        }
        d.user_mut(1).free[0] = 10_000_000;
        d.user_mut(2).free[1] = 100_000;
        d.user_mut(2).free[2] = 10u128.pow(18);
        d.user_mut(3).free[1] = 100_000;
        d
    }
    fn order(d: &mut Box<Data>, id: u8, asset: u8, amount: u128, price: u128, when: u64) {
        let key = d.books.count as u64 + 700;
        let buy = id == 1;
        *d = decide(
            d,
            &Action {
                asset,
                side: if buy { BUY } else { SELL },
                amount,
                price: price * PRICE,
                when,
                ..Action::new(who(id), if buy { 13 } else { 10 }, key)
            },
        )
        .unwrap();
    }
    fn ids(page: &MarketData) -> Vec<u64> {
        page.trades.iter().map(|t| t.id).collect()
    }

    #[test]
    fn tape_is_public_fills_only_in_price_then_fifo_order() {
        let mut d = accounts();
        // One price improvement, then two equal-price makers accepted in
        // sequence at the exact same time. All slices share the taker's time.
        let now = 60 * SECOND - 1;
        order(&mut d, 2, 1, 40, 101, now);
        order(&mut d, 3, 1, 50, 101, now);
        order(&mut d, 3, 1, 30, 100, now);
        order(&mut d, 1, 1, 121, 101, now); // killed FOK
        let empty = read(&d, 1, 0, 0, 100, 60, now);
        assert!(empty.trades.is_empty() && empty.candles.is_empty());
        order(&mut d, 1, 1, 120, 101, now);
        let p = read(&d, 1, 0, 0, 100, 60, now);
        assert_eq!(ids(&p), vec![1, 2, 3]);
        assert_eq!(
            p.trades
                .iter()
                .map(|t| (t.amount, t.price, t.at_ns))
                .collect::<Vec<_>>(),
            vec![
                (30, 100 * PRICE, now),
                (40, 101 * PRICE, now),
                (50, 101 * PRICE, now)
            ]
        );
        assert_eq!(
            (p.open_24h, p.last, p.volume_24h),
            (100 * PRICE, 101 * PRICE, 120)
        );
        let c = &p.candles[0];
        assert_eq!(
            (c.start_ns, c.open, c.high, c.low, c.close, c.volume),
            (0, 100 * PRICE, 101 * PRICE, 100 * PRICE, 101 * PRICE, 120)
        );
        let rows = serde_json::to_value(&p.trades).unwrap();
        for row in rows.as_array().unwrap() {
            let mut fields = row
                .as_object()
                .unwrap()
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>();
            fields.sort_unstable();
            assert_eq!(fields, ["amount", "at_ns", "id", "price"]);
        }
        let other = snapshot(&d, Principal::anonymous(), 1, now);
        assert!(other.fills.is_empty() && other.orders.is_empty());
    }

    #[test]
    fn append_during_paging_and_another_market_do_not_move_snapshot() {
        let mut d = accounts();
        let now = 60 * SECOND;
        for (asset, quantity, price, when) in [
            (1, 100, 100, now - 1),
            (2, 10u128.pow(16), 1, now),
            (1, 100, 101, now),
        ] {
            order(&mut d, 2, asset, quantity, price, when);
            order(&mut d, 1, asset, quantity, price, when);
        }
        let first = read(&d, 1, 0, 0, 1, 60, now);
        assert_eq!(
            (
                ids(&first),
                first.high_water,
                first.next_after,
                first.has_more
            ),
            (vec![1], 3, 1, true)
        );
        assert_eq!(first.candles.len(), 2);
        assert_eq!(first.candles[1].start_ns, now);
        assert_eq!(ids(&read(&d, 2, 0, 0, 1, 60, now)), vec![2]);
        order(&mut d, 2, 1, 100, 99, now);
        order(&mut d, 1, 1, 100, 99, now);
        let last = read(&d, 1, first.next_after, first.high_water, 1, 60, now);
        assert_eq!(
            (ids(&last), last.next_after, last.has_more, last.last),
            (vec![3], 3, false, 101 * PRICE)
        );
        assert_eq!(last.candles[1].volume, 100);
        let added = read(&d, 1, last.next_after, 0, 1, 60, now);
        assert_eq!(
            (ids(&added), added.high_water, added.has_more),
            (vec![4], 4, false)
        );
        assert_eq!(added.candles[1].volume, 200);
        let idle = read(&d, 1, added.high_water, 0, 1, 60, now + DAY + 1);
        assert_eq!(
            (
                idle.trades.len(),
                idle.candles.len(),
                idle.volume_24h,
                idle.open_24h,
                idle.last
            ),
            (0, 2, 0, 0, 99 * PRICE)
        );
        for (asset, after, through) in [
            (0, 0, 0),
            (5, 0, 0),
            (1, 2, 0),
            (1, 0, 2),
            (1, 4, 3),
            (1, u64::MAX, 0),
        ] {
            assert_eq!(read(&d, asset, after, through, 1, 60, now).code, 2);
        }
        for (limit, interval) in [(0, 60), (101, 60), (1, 1), (1, u32::MAX)] {
            assert_eq!(read(&d, 1, 0, 0, limit, interval, now).code, 5);
        }
    }

    #[test]
    fn page_full_then_tail_and_latest_hundred_occupied_buckets() {
        let mut d = accounts();
        order(&mut d, 2, 1, 102, 100, SECOND);
        for n in 1..=102 {
            order(&mut d, 1, 1, 1, 100, n * 60 * SECOND)
        }
        let now = 103 * 60 * SECOND;
        let first = read(&d, 1, 0, 0, 100, 60, now);
        assert_eq!(
            (
                first.trades.len(),
                first.has_more,
                first.next_after,
                first.high_water
            ),
            (100, true, 100, 102)
        );
        assert_eq!(first.candles.len(), 100);
        assert_eq!(
            (first.candles[0].start_ns, first.candles[99].start_ns),
            (3 * 60 * SECOND, 102 * 60 * SECOND)
        );
        let tail = read(&d, 1, first.next_after, first.high_water, 100, 60, now);
        assert_eq!(
            (ids(&tail), tail.has_more, tail.next_after),
            (vec![101, 102], false, 102)
        );
        for interval in [300, 900, 3600, 14400, 86400, 604800] {
            let view = read(&d, 1, 0, 0, 1, interval, now);
            assert_eq!(view.candles.iter().map(|c| c.volume).sum::<u128>(), 102);
        }
    }

    // Move the committed executions into the retained fill projection.
    // Order packing and owner indexes are exercised in the venue tests.
    fn retain(d: &mut Data, h: &mut Archive) {
        use crate::venue::memory::current::Print;
        let book = &mut d.books;
        for f in &book.trades[..book.fills as usize] {
            let maker = book.orders[f.maker as usize];
            let taker = book.orders[f.taker as usize];
            let p = Print {
                asset: maker.asset,
                maker: maker.owner,
                taker: taker.owner,
                maker_key: maker.key,
                taker_key: taker.key,
                maker_side: maker.side,
                amount: f.amount,
                price: f.price,
                gross: f.gross,
                at_ns: f.at_ns,
            };
            h.through += 1;
            assert!(h.tapes.insert((p.asset, h.through)));
            assert!(h.fills.insert(h.through, p).is_none());
        }
        book.fills = 0;
    }

    #[test]
    fn retained_cursor_and_ohlcv_span_the_split_in_both_directions() {
        let mut d = accounts();
        let mut h = Archive::empty(0);
        let minute = 60 * SECOND;
        let now = DAY + minute - 1;
        let execute = |d: &mut Box<Data>, asset, amount, price, when| {
            order(d, 2, asset, amount, price, when);
            order(d, 1, asset, amount, price, when);
        };
        execute(&mut d, 1, 40, 101, minute - 1);
        execute(&mut d, 2, 10u128.pow(16), 1, minute - 1);
        execute(&mut d, 1, 60, 103, minute);
        let first = read(&d, 1, 0, 0, 1, 60, now);
        assert_eq!(
            (
                ids(&first),
                first.high_water,
                first.next_after,
                first.has_more
            ),
            (vec![1], 3, 1, true)
        );
        retain(&mut d, &mut h);
        execute(&mut d, 1, 70, 97, minute);
        execute(&mut d, 1, 40, 102, minute);
        execute(&mut d, 2, 10u128.pow(16), 2, minute);
        {
            let tape = Tape {
                d: &d,
                h: &h,
                asset: 1,
            };
            let pinned = tape.page(first.next_after, first.high_water, 1, View::Chart(60), now);
            assert_eq!(
                (
                    ids(&pinned),
                    pinned.high_water,
                    pinned.next_after,
                    pinned.has_more
                ),
                (vec![3], 3, 3, false)
            );
            assert_eq!(
                (pinned.candles, pinned.volume_24h, pinned.last),
                (first.candles, 101, 103 * PRICE)
            );
            let full = tape.page(0, 0, 2, View::Chart(60), now);
            assert_eq!(
                (ids(&full), full.high_water, full.next_after, full.has_more),
                (vec![1, 3], 5, 3, true)
            );
            assert_eq!(
                (full.open_24h, full.volume_24h, full.last),
                (101 * PRICE, 208, 102 * PRICE)
            );
            assert_eq!(full.candles.len(), 2);
            let last = &full.candles[1];
            assert_eq!(
                (
                    last.start_ns,
                    last.open,
                    last.high,
                    last.low,
                    last.close,
                    last.volume
                ),
                (
                    minute,
                    103 * PRICE,
                    103 * PRICE,
                    97 * PRICE,
                    102 * PRICE,
                    170
                )
            );
            let tick = tape.page(5, 0, 100, View::Chart(60), now + 1);
            assert_eq!(
                (tick.open_24h, tick.volume_24h, tick.last),
                (103 * PRICE, 168, 102 * PRICE)
            );
            assert_eq!(tick.candles, full.candles);
            let recent = tape.page(0, 0, 3, View::Recent, now);
            assert_eq!(
                (
                    ids(&recent),
                    recent.high_water,
                    recent.next_after,
                    recent.has_more
                ),
                (vec![5, 4, 3], 5, 3, true)
            );
            let forward = tape.page(1, 5, 2, View::Trades, now);
            assert_eq!(
                (ids(&forward), forward.next_after, forward.has_more),
                (vec![3, 4], 4, true)
            );
            for page in [recent, forward] {
                assert_eq!(
                    (
                        page.interval_secs,
                        page.open_24h,
                        page.volume_24h,
                        page.last
                    ),
                    (0, 0, 0, 0)
                );
                assert!(page.candles.is_empty());
            }
            for (cursor, pin) in [
                (2, 0),
                (0, 2),
                (0, 6),
                (6, 0),
                (5, 4),
                (u64::MAX, 0),
                (0, u64::MAX),
            ] {
                for view in [View::Trades, View::Recent, View::Chart(60)] {
                    assert_eq!(tape.page(cursor, pin, 4, view, now).code, 2);
                }
            }
        }
        // Both prior cursors are retained now. A new trade belongs only
        // to an unpinned poll; descending before=1 omits the first fill.
        retain(&mut d, &mut h);
        execute(&mut d, 1, 100, 104, minute + SECOND);
        let tape = Tape {
            d: &d,
            h: &h,
            asset: 1,
        };
        let older = tape.page(3, 5, 3, View::Recent, now);
        assert_eq!(
            (
                ids(&older),
                older.high_water,
                older.next_after,
                older.has_more
            ),
            (vec![1], 5, 1, false)
        );
        let tail = tape.page(4, 5, 2, View::Trades, now);
        assert_eq!(
            (ids(&tail), tail.high_water, tail.next_after, tail.has_more),
            (vec![5], 5, 5, false)
        );
        let poll = tape.page(5, 0, 2, View::Trades, now);
        assert_eq!(
            (ids(&poll), poll.high_water, poll.next_after, poll.has_more),
            (vec![7], 7, 7, false)
        );
        for (cursor, view) in [(1, View::Recent), (5, View::Trades)] {
            let empty = tape.page(cursor, 5, 4, view, now);
            assert_eq!(
                (
                    ids(&empty),
                    empty.high_water,
                    empty.next_after,
                    empty.has_more
                ),
                (vec![], 5, cursor, false)
            );
        }
        let other = Tape {
            d: &d,
            h: &h,
            asset: 2,
        };
        assert_eq!(ids(&other.page(0, 0, 100, View::Recent, now)), vec![6, 2]);
        assert_eq!(other.page(0, 0, 0, View::Trades, now).code, 5);
        assert_eq!(other.page(0, 0, 101, View::Recent, now).code, 5);
        let empty = Tape {
            d: &d,
            h: &h,
            asset: 3,
        }
        .page(0, 0, 100, View::Recent, now);
        assert_eq!(
            (
                empty.code,
                empty.high_water,
                empty.next_after,
                empty.has_more
            ),
            (0, 0, 0, false)
        );
    }

    #[test]
    fn candle_cap_never_trims_rolling_volume_or_part_of_the_oldest_visible_bar() {
        let mut h = Archive::empty(0);
        let minute = 60 * SECOND;
        // Two complete runs. Each run has 100 distinct occupied minutes.
        // The extra print in minute 101 shares its timestamp with ID 102.
        for start in [1u64, 101] {
            let mut d = accounts();
            let count = if start == 1 { 100 } else { 101 };
            order(&mut d, 2, 1, count, 100, start * minute);
            for i in 0..count {
                let t = start + (i as u64).saturating_sub(u64::from(start == 101));
                order(&mut d, 1, 1, 1, 100, t * minute);
            }
            retain(&mut d, &mut h);
        }
        let d = accounts();
        let tape = Tape {
            d: &d,
            h: &h,
            asset: 1,
        };
        let now = 200 * minute;
        let page = tape.page(0, 0, 100, View::Chart(60), now);
        assert_eq!(
            (page.high_water, page.volume_24h, page.candles.len()),
            (201, 201, 100)
        );
        assert_eq!(
            (page.candles[0].start_ns, page.candles[0].volume),
            (101 * minute, 2)
        );
        let idle = tape.page(200, 201, 100, View::Chart(60), now + DAY + 1);
        assert_eq!(
            (idle.open_24h, idle.volume_24h, idle.last),
            (0, 0, 100 * PRICE)
        );
        assert_eq!(idle.candles, page.candles);
        let mut before = 0;
        let mut all = Vec::new();
        loop {
            let rows = tape.page(before, 201, 100, View::Recent, now);
            all.extend(ids(&rows));
            if !rows.has_more {
                break;
            }
            assert!(before == 0 || rows.next_after < before);
            before = rows.next_after;
        }
        assert_eq!(all, (1..=201).rev().collect::<Vec<_>>());
    }
}
