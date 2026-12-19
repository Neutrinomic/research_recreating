use super::*;

impl Data {
    /// Best opposite price visible in the book, or zero for no quote.
    /// Include the caller's own quotes. Self-trade prevention runs later.
    pub(crate) fn guard_touch(&self, asset: u8, side: u8, now: u64, due: u64) -> Result<u128, u8> {
        if asset == 0 || asset as usize >= ASSETS {
            return Err(2);
        }
        if side > SELL {
            return Err(5);
        }
        let prices = self.books.orders().iter().filter_map(|t| {
            (t.asset == asset && t.side != side && effective_status(t, now, due) == RESTING)
                .then_some(t.price)
        });
        let best = if side == BUY {
            prices.min()
        } else {
            prices.max()
        };
        Ok(best.unwrap_or(0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn guard_touch_validates_the_market_and_side_even_on_empty_books() {
        let d = Data::default();
        assert_eq!(d.guard_touch(0, BUY, 1, 0), Err(2));
        assert_eq!(d.guard_touch(ASSETS as u8, SELL, 1, 0), Err(2));
        assert_eq!(d.guard_touch(1, 2, 1, 0), Err(5));
        for asset in 1..ASSETS as u8 {
            for side in [BUY, SELL] {
                assert_eq!(d.guard_touch(asset, side, 1, 0), Ok(0));
            }
        }
    }

    #[test]
    fn partial_self_quote_is_visible_until_deadline_or_disconnect() {
        const BTC: u128 = 100_000_000;
        let mut d = Data {
            count: 2,
            ..Data::default()
        };
        let alice = Principal::from_slice(&[1, 1]);
        let bo = Principal::from_slice(&[2, 1]);
        d.user_mut(1).who = alice;
        d.user_mut(2).who = bo;
        d.user_mut(1).free[1] = 2 * BTC;
        d.user_mut(2).free[0] = 200_000_000;
        let ask = Action {
            asset: 1,
            side: SELL,
            amount: 2 * BTC,
            price: 99 * PRICE,
            when: SECOND,
            extra: 2 * SECOND,
            ..Action::new(alice, 10, 1)
        };
        apply(&mut d, &ask).unwrap();
        apply(
            &mut d,
            &Action {
                who: bo,
                side: BUY,
                amount: BTC,
                ..ask
            },
        )
        .unwrap();
        assert_eq!(d.books.orders[0].filled, BTC);
        assert_eq!(d.guard_touch(1, BUY, SECOND, 0), Ok(99 * PRICE));
        assert_eq!(d.guard_touch(1, SELL, SECOND, 0), Ok(0));
        assert_eq!(d.guard_touch(2, BUY, SECOND, 0), Ok(0));
        assert_eq!(d.guard_touch(1, BUY, 2 * SECOND - 1, 2), Ok(99 * PRICE));
        assert_eq!(d.guard_touch(1, BUY, 2 * SECOND, 0), Ok(0));
        assert_eq!(d.guard_touch(1, BUY, SECOND, 1), Ok(0));
        assert_eq!(d.user(1).held[1], BTC);
    }

    #[test]
    fn full_book_lookup_matches_visible_levels_and_post_sweep_quotes() {
        // Each owner contributes one bid and ask per market. Include tied
        // prices, cancelled tickets, and a best price at the final slot.
        let mut d = Data {
            count: SEATS as u8,
            ..Data::default()
        };
        for owner in 1..=SEATS as u8 {
            let who = Principal::from_slice(&[owner, 1]);
            d.user_mut(owner).who = who;
            d.user_mut(owner).free = [10u128.pow(18); ASSETS];
            for asset in 1..ASSETS as u8 {
                for side in [BUY, SELL] {
                    let edge = u128::from(owner / 2);
                    let key = d.head_order() + 1;
                    let order = Action {
                        asset,
                        side,
                        amount: 10u128.pow(DECIMALS[asset as usize].into()),
                        price: if side == BUY { 100 + edge } else { 150 - edge } * PRICE,
                        when: 1,
                        extra: if key % 3 == 0 { 10 } else { 0 },
                        ..Action::new(who, 10, key)
                    };
                    apply(&mut d, &order).unwrap();
                    if key % 13 == 0 {
                        apply(&mut d, &Action { op: 11, ..order }).unwrap();
                    }
                }
            }
        }
        assert_eq!(d.head_order(), ORDERS as u64);
        assert_eq!(d.guard_touch(4, BUY, 9, 0), Ok(142 * PRICE));
        assert_eq!(d.guard_touch(4, BUY, 9, 1 << 15), Ok(143 * PRICE));
        for now in [9, 10] {
            for due in [0, 1, 1 << (SEATS - 1), 0x5555, 0xaaaa, 0xffff] {
                let mut after = d;
                let sweep = Action {
                    index: due,
                    when: now,
                    ..Action::new(Principal::anonymous(), 0, 0)
                };
                assert!(matches!(after.books_expire(&sweep), Ok(()) | Err(REPLAY)));
                for asset in 1..ASSETS as u8 {
                    let book = effective_snapshot(&d, Principal::anonymous(), asset, now, due);
                    for (side, levels) in [(BUY, book.asks), (SELL, book.bids)] {
                        let expected = levels.first().map_or(0, |row| row.price);
                        assert_eq!(d.guard_touch(asset, side, now, due), Ok(expected));
                        assert_eq!(after.guard_touch(asset, side, now, 0), Ok(expected));
                    }
                }
            }
        }
    }
}
