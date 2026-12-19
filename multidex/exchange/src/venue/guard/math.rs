//! Both bands apply to the submitted E8 limit. The best opposite price
//! only determines whether the tighter band applies.

pub(crate) fn band(side: u8, price: u128, mark: u128, touch: u128) -> u8 {
    if side > 1 || price == 0 {
        return 5;
    }
    if mark == 0 {
        return 22;
    }
    // Test price > 100 * mark and 100 * price < mark without products.
    if price.div_ceil(100) > mark {
        return 24;
    }
    if price < mark.div_ceil(100) {
        return 25;
    }
    let crosses = touch != 0
        && if side == 0 {
            price >= touch
        } else {
            price <= touch
        };
    if crosses && price.abs_diff(mark) > mark / 20 {
        return 26;
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_have_inclusive_wide_edges_and_crossing_takes_both_edges() {
        for side in [0, 1] {
            for (p, code) in [(10, 25), (11, 0), (100_100, 0), (100_101, 24)] {
                assert_eq!(band(side, p, 1_001, 0), code);
            }
            for (p, code) in [(950, 26), (951, 0), (1_051, 0), (1_052, 26)] {
                assert_eq!(band(side, p, 1_001, p), code);
                assert_eq!(
                    band(side, p, 1_001, if side == 0 { 900 } else { 1_100 }),
                    code
                );
                assert_eq!(
                    band(side, p, 1_001, if side == 0 { p + 1 } else { p - 1 }),
                    0
                );
            }
        }
        // The check constrains no maker execution price.
        assert_eq!(band(0, 1_001, 1_001, 11), 0);
        assert_eq!(band(1, 1_001, 1_001, 100_100), 0);
    }

    #[test]
    fn malformed_and_full_width_values_do_not_wrap() {
        assert_eq!(band(2, 1, 1, 0), 5);
        assert_eq!(band(0, 0, 1, 0), 5);
        assert_eq!(band(1, 1, 0, 0), 22);
        let top = u128::MAX;
        let floor = top / 100;
        let lower = top - top / 20;
        for side in [0, 1] {
            assert_eq!(band(side, top, floor, top), 24);
            assert_eq!(band(side, top, floor + 1, 0), 0);
            assert_eq!(band(side, floor, top, floor), 25);
            assert_eq!(band(side, floor + 1, top, 0), 0);
            assert_eq!(band(side, lower - 1, top, lower - 1), 26);
            assert_eq!(band(side, lower, top, lower), 0);
            assert_eq!(band(side, top, top, top), 0);
        }
    }

    #[test]
    fn small_grid_matches_original_price_predicate() {
        // Compare with the direct products in main.mo where they fit.
        for mark in 1..=201 {
            let room = mark * 500 / 10_000;
            for price in 1..=201 {
                for side in [0, 1] {
                    for touch in [0, price - 1, price, price + 1] {
                        let crosses = touch > 0
                            && ((side == 0 && touch <= price) || (side == 1 && touch >= price));
                        let expected = if price > mark * 100 {
                            24
                        } else if price * 100 < mark {
                            25
                        } else if crosses && (price < mark - room || price > mark + room) {
                            26
                        } else {
                            0
                        };
                        assert_eq!(band(side, price, mark, touch), expected);
                    }
                }
            }
        }
    }
}
