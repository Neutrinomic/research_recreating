use super::*;

fn preview(d: &Data, a: &Action, mask: u64) -> Result<Direct, u8> {
    Ok(preview_plan(Box::new(*d), a, mask)?.0.receipt)
}

#[test]
fn rebuild_requires_a_receipt_matching_the_working_ticket_and_fill_range() {
    let a = buy();
    let mut start = market();
    start.user_mut(1).free[0] = a.amount;
    start.user_mut(2).free[2] = a.target_amount;
    let book = engine::decide(&start, &maker(a.target_amount, a.price)).unwrap();
    let (d, receipt, _) = engine::project(&book, &a).unwrap();
    let r = receipt.unwrap();
    assert!(d.check_direct_receipts(0, |o, k| ((o, k) == (1, a.key)).then_some(r)));
    assert!(!d.check_direct_receipts(0, |_, _| None));
    assert!(!d.check_direct_receipts(1, |_, _| Some(r)));
    for changed in [
        Direct { input: 1, ..r },
        Direct { fee: 0, ..r },
        Direct { base: 0, ..r },
        Direct { exact: false, ..r },
        Direct { last_fill: 2, ..r },
    ] {
        assert!(!d.check_direct_receipts(0, |_, _| Some(changed)));
    }
}

fn owner(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn market() -> Box<Data> {
    let mut d = Box::<Data>::default();
    d.count = 3;
    for i in 1..=3 {
        d.user_mut(i).who = owner(i);
    }
    for i in 0..ASSETS {
        d.ledger[i] = owner(50 + i as u8);
        d.mint[i] = owner(90 + i as u8);
    }
    d
}

fn buy() -> Action {
    Action {
        asset: 2,
        index: 1,
        amount: MAX_AMOUNT,
        price: u128::MAX,
        target_amount: 2_935_800_076,
        when: 3 * SECOND,
        extra: 5 * SECOND,
        ..Action::new(owner(1), 27, 4)
    }
}

fn maker(qty: u128, price: u128) -> Action {
    Action {
        asset: 2,
        side: SELL,
        amount: qty,
        price,
        when: SECOND,
        ..Action::new(owner(2), 10, 1)
    }
}

#[test]
fn eth_inverse_preserves_both_floors_across_full_width_products() {
    // Independent integer reference values with unbounded products.
    for (cash, price, quantity, gross) in [
        (
            MAX_AMOUNT,
            u128::MAX,
            2_935_800_076,
            9990009986679510270270983957,
        ),
        (
            MAX_AMOUNT,
            (1u128 << 127) + 103,
            5_871_600_153,
            9990009988380922104875676274,
        ),
        (
            MAX_AMOUNT,
            100000000000000000037,
            9990009990009990006293706293,
            9990009990009990009990009989,
        ),
        (
            MAX_AMOUNT,
            99999999999999999999,
            9990009990009990010089910089,
            9990009990009990009990009989,
        ),
        (
            12345678901234567890123456,
            234567890123456789012345,
            5257900196479430432304,
            12333345555678889001120654,
        ),
    ] {
        assert!((cash * 1000 / 1001).checked_mul(10u128.pow(20)).is_none());
        assert_eq!(units::affordable(2, cash, price), Ok(quantity));
        assert_eq!(cost(2, quantity, price), Ok((gross, true)));
        assert!(hold(2, BUY, quantity, price).unwrap() <= cash);
    }
    assert_eq!(units::affordable(2, MAX_AMOUNT, 0), Err(5));
    assert_eq!(units::affordable(2, MAX_AMOUNT, 1), Err(5));
}

#[test]
fn extreme_price_fill_or_kill_matches_preview_and_conserves_both_claims() {
    let a = buy();
    let mut start = market();
    start.user_mut(1).free[0] = a.amount;
    start.user_mut(2).free[2] = a.target_amount;
    let book = engine::decide(&start, &maker(a.target_amount, a.price)).unwrap();
    let quote = preview(&book, &a, 0).unwrap();
    assert_eq!(
        (quote.status, quote.base, quote.first_fill),
        (FILLED, a.target_amount, 0)
    );
    let (next, result, _) = engine::project(&book, &a).unwrap();
    let paid = result.unwrap();
    assert_eq!(
        paid,
        Direct {
            first_fill: 1,
            last_fill: 1,
            ..quote
        }
    );
    let gross = 9990009986679510270270983957u128;
    let charges = gross / 1000 + gross / 2000;
    assert_eq!(next.user(1).free[0], MAX_AMOUNT - gross - gross / 1000);
    assert_eq!(next.user(1).free[2], a.target_amount);
    assert_eq!(next.user(2).free[2], 0);
    assert_eq!(next.user(2).held[2], 0);
    assert_eq!(next.user(2).free[0], gross - gross / 2000);
    assert_eq!(next.vault[0], charges / 2);
    assert_eq!(next.treasury[0], charges - charges / 2);
    assert_eq!(
        next.user(1).free[0] + next.user(2).free[0] + charges,
        MAX_AMOUNT
    );
    let above = Action {
        target_amount: a.target_amount + 1,
        ..a
    };
    let (killed, result, _) = engine::project(&book, &above).unwrap();
    assert_eq!(result.unwrap().reason, MINIMUM);
    assert!(killed.users == book.users);
    assert_eq!(killed.vault, book.vault);
    assert_eq!(killed.treasury, book.treasury);
    assert_eq!(killed.books.fills, 0);
}

#[test]
fn due_lease_and_hard_deadline_leave_no_phantom_preview() {
    let mut start = market();
    let a = buy();
    start.user_mut(1).free[0] = a.amount;
    start.user_mut(2).free[2] = a.target_amount;
    let m = Action {
        extra: 4 * SECOND,
        ..maker(a.target_amount, a.price)
    };
    let book = engine::decide(&start, &m).unwrap();
    assert_eq!(preview(&book, &a, 0).unwrap().status, FILLED);
    assert_eq!(preview(&book, &a, 2).unwrap().reason, DEPTH);
    assert_eq!(
        preview(&book, &Action { when: m.extra, ..a }, 0)
            .unwrap()
            .reason,
        DEPTH
    );
    assert_eq!(preview(&book, &Action { when: a.extra, ..a }, 0), Err(12));
    // The maker cannot reuse held tokens until the cutoff. At equality the
    // query projects the release without changing the retained balance.
    let sale = Action {
        who: owner(2),
        side: SELL,
        amount: a.target_amount,
        target_amount: 1,
        ..a
    };
    assert_eq!(preview(&book, &sale, 0), Err(6));
    let (_, free_input, free_output) = preview_plan(
        book.clone(),
        &Action {
            when: m.extra,
            ..sale
        },
        0,
    )
    .unwrap();
    assert_eq!((free_input, free_output), (a.target_amount, 0));
    assert_eq!(book.user(2).held[2], a.target_amount);
    assert_eq!(book.books.orders[0].status, RESTING);
}

#[test]
fn overwide_parameters_and_noncustomer_requests_do_not_move_collateral() {
    let a = buy();
    let mut d = market();
    d.user_mut(1).free[0] = a.amount;
    for (bad, code) in [
        (Action { key: 0, ..a }, 5),
        (
            Action {
                who: Principal::anonymous(),
                ..a
            },
            1,
        ),
        (
            Action {
                who: d.ledger[2],
                ..a
            },
            2,
        ),
        (
            Action {
                who: d.mint[0],
                ..a
            },
            2,
        ),
        (
            Action {
                who: d.mint[2],
                ..a
            },
            2,
        ),
        (Action { asset: 0, ..a }, 2),
        (Action { asset: 255, ..a }, 2),
        (Action { side: 2, ..a }, 5),
        (Action { index: 2, ..a }, 5),
        (
            Action {
                amount: MAX_AMOUNT + 1,
                ..a
            },
            5,
        ),
        (
            Action {
                target_amount: MAX_AMOUNT + 1,
                ..a
            },
            5,
        ),
        (Action { price: 0, ..a }, 5),
        (Action { price: 1, ..a }, 5),
        (Action { extra: a.when, ..a }, 12),
    ] {
        assert_eq!(engine::project(&d, &bad).err(), Some(code));
        assert_eq!(d.books.count, 0);
        assert_eq!(d.user(1).free[0], a.amount);
    }
}
