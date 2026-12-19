use super::*;

fn owner(i: u8) -> Principal {
    Principal::from_slice(&[i, 1])
}

fn venue() -> Box<Data> {
    let mut d = Box::<Data>::default();
    let m = &mut d.markets[0];
    m.count = 2;
    for id in 1..=m.count {
        let p = &mut m.players[id as usize - 1];
        p.owner = owner(id);
        p.cash = 250 * UNIT;
    }
    d
}

fn stake(id: u8, key: u64, amount: u64, seconds: u64) -> Action {
    Action {
        op: STAKE,
        key,
        amount,
        price: 1,
        now: seconds * SECOND,
        ..Action::grant(owner(id))
    }
}

fn exit(id: u8, key: u64, amount: u64, seconds: u64) -> Action {
    Action {
        op: UNSTAKE,
        ..stake(id, key, amount, seconds)
    }
}

fn liquid(d: &Data) -> u128 {
    let m = &d.markets[0];
    m.players.iter().map(|p| u128::from(p.cash)).sum::<u128>()
        + u128::from(d.insurance.cash)
        + u128::from(d.insurance.reserve)
        + u128::from(m.vault)
        + u128::from(d.margin.lender_cash)
}

#[test]
fn stake_keeps_score_replays_and_private_receipts_consistent() {
    let d = &mut venue();
    assert!(std::mem::size_of::<State>() <= 12 * 1024);
    let initial = liquid(d);
    let a = stake(1, 1, 100 * UNIT, 10);
    for (test, code) in [
        (Action { amount: 0, ..a }, 5),
        (
            Action {
                amount: 100 * UNIT - 1,
                ..a
            },
            5,
        ),
        (Action { key: 0, ..a }, 5),
        (
            Action {
                amount: 251 * UNIT,
                ..a
            },
            6,
        ),
        (
            Action {
                price: 100 * UNIT + 1,
                ..a
            },
            17,
        ),
        (Action { price: 0, ..a }, 5),
        (Action { now: u64::MAX, ..a }, 5),
        (Action { who: owner(3), ..a }, 4),
    ] {
        assert_eq!(apply(d, &test), Err(code));
    }
    assert_eq!(d.insurance.supply, 0);
    assert_eq!(d.markets[0].players[0].cash, 250 * UNIT);
    apply(d, &a).unwrap();
    assert_eq!(
        apply(
            d,
            &Action {
                now: 610 * SECOND,
                ..a
            }
        ),
        Err(REPLAY)
    );
    for change in [
        Action { amount: 1, ..a },
        Action { price: 2, ..a },
        Action { side: 1, ..a },
        Action { op: UNSTAKE, ..a },
    ] {
        assert_eq!(apply(d, &change), Err(10));
    }
    let mine = view(d, owner(1), 0, a.amount);
    assert_eq!(mine.shares, a.amount);
    assert_eq!(mine.unlock_ns, 610 * SECOND);
    assert_eq!(mine.receipts.len(), 1);
    assert_eq!(mine.receipts[0].received, a.amount);
    assert_eq!(mine.value, mine.redeem_preview);
    assert_eq!(value(d, 1), mine.value);
    assert_eq!(mine.value + mine.available, 250 * UNIT);
    for other in [owner(2), Principal::anonymous()] {
        let theirs = view(d, other, 0, a.amount);
        assert!(theirs.receipts.is_empty());
        assert_eq!(
            (theirs.shares, theirs.unlock_ns, theirs.redeem_preview),
            (0, 0, 0)
        );
        assert_eq!(theirs.supply, a.amount);
    }
    apply(d, &stake(2, 1, 10 * UNIT, 15)).unwrap();
    assert_eq!(liquid(d), initial);
}

#[test]
fn e04_top_up_relocks_all_partial_exit_keeps_clock_and_full_exit_clears_it() {
    let d = &mut venue();
    let initial = liquid(d);
    apply(d, &stake(1, 1, 100 * UNIT, 0)).unwrap();
    apply(d, &stake(1, 2, 10 * UNIT, 540)).unwrap();
    let take = exit(1, 3, 10 * UNIT, 1140);
    for now in [600 * SECOND, 1140 * SECOND - 1] {
        assert_eq!(apply(d, &Action { now, ..take }), Err(9));
    }
    assert_eq!(
        apply(
            d,
            &Action {
                amount: 111 * UNIT,
                ..take
            }
        ),
        Err(6)
    );
    assert_eq!(
        apply(
            d,
            &Action {
                price: 10 * UNIT + 1,
                ..take
            }
        ),
        Err(17)
    );
    assert_eq!(d.insurance.cash, 110 * UNIT);
    apply(d, &take).unwrap();
    assert_eq!(d.insurance.holders[0].unlock_ns, take.now);
    let final_take = exit(1, 4, 100 * UNIT, 1140);
    apply(d, &final_take).unwrap();
    assert_eq!(apply(d, &final_take), Err(REPLAY));
    assert_eq!(d.insurance.holders[0].unlock_ns, 0);
    assert_eq!(d.insurance.supply, 0);
    assert_eq!(d.markets[0].players[0].cash, 250 * UNIT);
    assert_eq!(liquid(d), initial);
}

#[test]
fn e04_book_includes_receivables_but_cash_quote_and_coverage_exclude_them() {
    let d = &mut venue();
    d.markets[0].vault = 10 * UNIT;
    let initial = liquid(d);
    penalty(d, 100 * UNIT).unwrap();
    assert_eq!(d.markets[0].vault, 10 * UNIT);
    apply(d, &stake(1, 1, 100 * UNIT, 0)).unwrap();
    penalty(d, 100 * UNIT).unwrap();
    assert_eq!(
        (d.insurance.cash, d.insurance.arrears),
        (110 * UNIT, 90 * UNIT)
    );
    assert_eq!(d.markets[0].vault, 0);
    let mine = view(d, owner(1), 0, 100 * UNIT);
    assert_eq!(mine.value, 100 * UNIT * 111 / 101);
    let other = view(d, owner(2), 100 * UNIT, 0);
    assert_eq!(other.mint_preview, 100 * UNIT * 101 / 201);
    assert!(other.immediate_value < other.book_preview);
    assert!(other.book_preview <= 100 * UNIT);
    let entry = stake(2, 1, 100 * UNIT, 10);
    assert_eq!(apply(d, &entry), Err(17));
    apply(d, &Action { side: 1, ..entry }).unwrap();
    assert_eq!(other.immediate_value, value(d, 2));
    let take = exit(2, 2, other.mint_preview, 610);
    assert_eq!(apply(d, &take), Err(17));
    let before = d.markets[0].players[1].cash;
    apply(d, &Action { side: 1, ..take }).unwrap();
    assert_eq!(d.markets[0].players[1].cash - before, other.immediate_value);
    assert_eq!(liquid(d), initial);

    // Recovered vault cash reduces the debt atom for atom. A second tick
    // without more cash cannot pay the same penalty twice.
    d.markets[0].vault = 25 * UNIT;
    settle(d).unwrap();
    settle(d).unwrap();
    assert_eq!(d.insurance.arrears, 65 * UNIT);
    assert_eq!(d.markets[0].vault, 0);
    let final_quote = value(d, 1);
    apply(
        d,
        &Action {
            side: 1,
            price: final_quote,
            ..exit(1, 2, 100 * UNIT, 610)
        },
    )
    .unwrap();
    assert_eq!(d.markets[0].players[0].cash, 150 * UNIT + final_quote);
    assert_eq!(d.insurance.forfeited, 65 * UNIT);
    assert!(d.insurance.reserve > 0);
    assert_eq!(
        (d.insurance.supply, d.insurance.cash, d.insurance.arrears),
        (0, 0, 0)
    );
    apply(d, &stake(1, 3, 100 * UNIT, 620)).unwrap();
    assert_eq!(value(d, 1), 100 * UNIT);
    assert_eq!(liquid(d), initial + u128::from(25 * UNIT));
}

#[test]
fn spend_all_exception_uses_only_free_cash_and_journal_rollover_preserves_exits() {
    let d = &mut venue();
    d.markets[0].players[0].lp_cash = 5 * UNIT;
    apply(d, &stake(1, 1, 100 * UNIT, 0)).unwrap();
    assert_eq!(apply(d, &stake(1, 2, 146 * UNIT, 0)), Err(6));
    assert_eq!(apply(d, &stake(1, 2, 5 * UNIT, 0)), Err(5));
    apply(d, &stake(1, 2, 140 * UNIT, 0)).unwrap();
    apply(d, &stake(1, 3, 5 * UNIT, 0)).unwrap();
    assert_eq!(d.markets[0].players[0].cash, 5 * UNIT);
    let key = RECEIPTS as u64 + 2;
    for key in 4..key {
        apply(d, &exit(1, key, UNIT, 600)).unwrap();
    }
    let recent = view(d, owner(1), 0, 0);
    assert_eq!(recent.next_key, key);
    assert_eq!(recent.receipts.len(), RECEIPTS);
    assert_eq!(recent.receipts[0].key, 2);
    assert_eq!(apply(d, &stake(1, 1, 100 * UNIT, 0)), Err(13));
    assert_eq!(apply(d, &exit(1, key + 1, UNIT, 600)), Err(5));
    let last = exit(1, key, d.insurance.supply, 600);
    apply(d, &last).unwrap();
    assert_eq!(apply(d, &last), Err(REPLAY));
    assert_eq!(d.markets[0].players[0].cash, 250 * UNIT);
    apply(d, &stake(2, 1, 100 * UNIT, 601)).unwrap();
}

#[test]
fn reference_sequential_loss_quotes_and_wiped_stakes() {
    let d = &mut venue();
    let initial = liquid(d);
    apply(d, &stake(1, 1, 100 * UNIT, 0)).unwrap();
    apply(d, &stake(2, 1, 100 * UNIT, 0)).unwrap();
    assert_eq!(absorb(d, 180 * UNIT), Ok(180 * UNIT));
    assert_eq!(value(d, 1), 1_044_776_119);
    apply(d, &exit(1, 2, 100 * UNIT, 600)).unwrap();
    assert_eq!(value(d, 2), 955_223_881);
    assert_eq!(absorb(d, 10 * UNIT), Ok(955_223_881));
    assert_eq!(d.insurance.uncovered, 44_776_119);
    assert_eq!(apply(d, &stake(1, 3, 100 * UNIT, 601)), Err(17));
    assert_eq!(apply(d, &exit(2, 2, 100 * UNIT, 601)), Err(17));
    assert_eq!(d.insurance.holders[1].shares, 100 * UNIT);
    assert_eq!(liquid(d), initial);
}

#[test]
fn isolated_lender_credits_and_debits_only_real_cash() {
    let d = &mut venue();
    d.margin.lender_cash = 20 * UNIT;
    let initial = liquid(d);
    margin_penalty(d, UNIT).unwrap();
    assert_eq!(d.margin.lender_cash, 20 * UNIT);
    apply(d, &stake(1, 1, 100 * UNIT, 0)).unwrap();
    margin_penalty(d, 21 * UNIT).unwrap();
    assert_eq!(d.margin.lender_cash, 0);
    assert_eq!(d.insurance.cash, 120 * UNIT);
    assert_eq!(d.insurance.margin_arrears, UNIT);
    assert_eq!(d.insurance.arrears, 0);
    assert_eq!(view(d, owner(1), 0, 0).arrears, UNIT);
    assert_eq!(margin_absorb(d, 130 * UNIT), Ok(120 * UNIT));
    assert_eq!(d.margin.lender_cash, 120 * UNIT);
    assert_eq!(d.markets[0].vault, 0);
    assert_eq!(d.insurance.uncovered, 10 * UNIT);
    settle_margin(d).unwrap();
    assert_eq!(d.margin.lender_cash, 119 * UNIT);
    assert_eq!(d.insurance.margin_arrears, 0);
    assert_eq!(d.insurance.cash, UNIT);
    assert_eq!(liquid(d), initial);
}

#[test]
fn virtual_ratio_bounds_and_zero_issue() {
    let f = State {
        supply: 1,
        cash: 1_000_000 * UNIT,
        ..State::default()
    };
    assert!(mint(&f, 1).is_err());
    assert!(mint(&f, u64::MAX).is_err());
    assert_eq!(
        ratio(u64::MAX, u64::MAX - UNIT, u64::MAX - UNIT),
        Ok(u64::MAX)
    );
    assert_eq!(ratio(1, u64::MAX, 1), Err(5));
    assert_eq!(redeem(u64::MAX, u64::MAX, 1), 0);
    for cash in [0, 1, 3, UNIT, 10 * UNIT, u64::MAX - UNIT] {
        for supply in [1, 10, UNIT, 100 * UNIT, u64::MAX - UNIT] {
            for shares in [1, supply / 2, supply] {
                let expected =
                    u128::from(shares) * u128::from(cash + UNIT) / u128::from(supply + UNIT);
                assert_eq!(
                    redeem(shares, cash, supply),
                    expected.min(u128::from(cash)) as u64
                );
            }
        }
    }
}
