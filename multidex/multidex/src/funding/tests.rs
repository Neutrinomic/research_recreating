use super::*;
use crate::engine::{DEPOSIT, GRANT, decide, snapshot};

fn user(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}

fn perform(d: &mut Data, user_id: u8, op: u8, key: u64, side: u8, amount: u64, now: u64) -> u8 {
    let a = Action {
        op,
        key,
        side,
        amount,
        now,
        ..Action::grant(user(user_id))
    };
    match decide(d, &a) {
        Ok(next) => {
            *d = *next;
            0
        }
        Err(code) => code,
    }
}

fn bound() -> Box<Data> {
    let mut d = Box::new(Data::default());
    assert_eq!(perform(&mut d, 1, REQUEST, 1, 0, 0, 0), 0);
    assert_eq!(perform(&mut d, 9, ATTEST, 1, 0, 44, 1), 0);
    d
}

#[test]
fn consent_and_attestation_are_bound_to_the_same_ticket_owner_and_time_window() {
    let mut d = Box::new(Data::default());
    assert_eq!(perform(&mut d, 1, REQUEST, 2, 0, 0, 1), 0);
    assert_eq!(perform(&mut d, 1, REQUEST, 2, 0, 0, 2), REPLAY);
    assert_eq!(perform(&mut d, 1, REQUEST, 3, 0, 0, 2), 13);
    assert_eq!(perform(&mut d, 2, CANCEL, 1, 0, 0, 2), 14);
    assert_eq!(perform(&mut d, 1, CANCEL, 1, 0, 0, 2), 0);
    assert_eq!(perform(&mut d, 1, CANCEL, 1, 0, 0, 2), REPLAY);
    assert_eq!(perform(&mut d, 9, ATTEST, 1, 0, 44, 3), 14);
    assert_eq!(perform(&mut d, 1, REQUEST, 3, 0, 0, 4), 0);
    let expired = 4 + CONSENT_PERIOD;
    assert_eq!(perform(&mut d, 9, ATTEST, 2, 0, 44, expired), 14);
    assert_eq!(perform(&mut d, 1, REQUEST, 4, 0, 0, expired), 0);
    assert_eq!(perform(&mut d, 9, ATTEST, 2, 0, 44, expired), 14);
    assert_eq!(perform(&mut d, 9, ATTEST, 3, 0, 44, expired), 0);
    assert_eq!(
        perform(&mut d, 9, ATTEST, 3, 0, 44, expired + CONSENT_PERIOD),
        REPLAY
    );
    assert_eq!(
        perform(&mut d, 9, ATTEST, 3, 0, 45, expired + CONSENT_PERIOD),
        10
    );
    assert_eq!(perform(&mut d, 2, REQUEST, 4, 0, 0, expired), 0);
    assert_eq!(perform(&mut d, 9, ATTEST, 4, 0, 44, expired), 14);
    assert_eq!(perform(&mut d, 2, SIMULATE, 7, 0, UNIT, expired), 14);
    assert!(status(&d, user(1)).verified);
    assert!(!status(&d, user(2)).verified);
    assert_eq!(d.markets[0].count, 0);
}

#[test]
fn first_reservation_prevents_double_funding_and_only_claim_registers() {
    let mut d = bound();
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 0, 250 * UNIT, 2), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 0, 250 * UNIT, 3), REPLAY);
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 0, 251 * UNIT, 3), 10);
    assert_eq!(perform(&mut d, 1, CLAIM, 3, 0, 0, 4), 13);
    assert_eq!(perform(&mut d, 1, DEPOSIT, 4, 0, UNIT, 5), 4);
    assert_ne!(perform(&mut d, 1, GRANT, 0, 0, 0, 6), 0);
    let account = snapshot(&d, 0, user(1), 7);
    assert_eq!(account.cash, 0);
    assert!(!account.member);
    assert!(account.standings.is_empty());
    assert_eq!(status(&d, user(1)).allowance, LIMIT - 250 * UNIT);
    assert_eq!(perform(&mut d, 1, CONFIRM, 4, 0, 0, 8), 0);
    assert_eq!(perform(&mut d, 1, CLAIM, 4, 0, 0, 9), 10);
    assert_eq!(perform(&mut d, 1, CLAIM, 3, 0, 0, 10), 0);
    assert_eq!(perform(&mut d, 1, CLAIM, 3, 0, 0, 11), REPLAY);
    let account = snapshot(&d, 0, user(1), 12);
    assert!(account.member);
    assert_eq!(account.cash, 250 * UNIT);
    assert_eq!(account.score, 0);
    assert_eq!(account.standings.len(), 1);
    assert_eq!(account.allowance, LIMIT - 250 * UNIT);
    assert!(status(&d, user(2)).receipts.is_empty());
}

#[test]
fn mark_boundaries_round_up_and_preserve_pending_cost_across_repricing() {
    let mut d = bound();
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 1, 1, 2), 17);
    d.markets[0].last_tick_ns = 10;
    d.markets[0].mark = 100 * UNIT + 1;
    let close = 10 + MARK_LIFETIME;
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 1, 1, 9), 17);
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 1, 1, close), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 3, 1, 1, close + 1), 17);
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 1, 1, close + 2), REPLAY);
    assert_eq!(status(&d, user(1)).reserved, 101);
    assert_eq!(
        perform(&mut d, 1, SIMULATE, 3, 0, LIMIT - 100, close + 3),
        12
    );
    assert_eq!(
        perform(&mut d, 1, SIMULATE, 3, 0, LIMIT - 101, close + 4),
        0
    );
    d.markets[0].mark = LIMIT;
    assert_eq!(perform(&mut d, 1, CONFIRM, 4, 0, 0, close + 5), 0);
    assert_eq!(perform(&mut d, 1, CLAIM, 5, 1, 0, close + 6), 0);
    let p = d.markets[0].players[0];
    assert_eq!(
        (p.used, p.pending_cost, p.sol, p.pending_sol),
        (101, LIMIT - 101, 1, 0)
    );
    assert_eq!(perform(&mut d, 1, DEPOSIT, 8, 0, 1, close + 7), 12);
    assert_eq!(perform(&mut d, 1, CLAIM, 6, 0, 0, close + 8), 0);
    assert_eq!(status(&d, user(1)).allowance, 0);
    assert_eq!(snapshot(&d, 0, user(1), close + 9).score, 0);
}

#[test]
fn malformed_or_overflowing_inputs_do_not_allocate_a_seat() {
    let mut d = bound();
    d.markets[0].last_tick_ns = 2;
    for (key, asset, amount, code) in [
        (2, 5, 1, 5),
        (0, 1, 1, 5),
        (2, 0, 0, 5),
        (2, 0, u64::MAX, 12),
        (2, 1, u64::MAX, 12),
    ] {
        assert_eq!(perform(&mut d, 1, SIMULATE, key, asset, amount, 2), code);
        assert_eq!(d.markets[0].count, 0);
    }
    d.markets[0].mark = UNIT;
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 1, BASE_LIMIT, 3), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 3, 1, 1, 3), 12);
    assert_eq!(perform(&mut d, 1, CONFIRM, 4, 0, 0, 4), 0);
    assert_eq!(perform(&mut d, 1, CLAIM, 5, 1, 0, 5), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 3, 1, 1, 6), 12);
}

#[test]
fn capacity_cannot_strand_a_confirmation_or_claim_and_replay_stays_inert() {
    assert!(size_of::<State>() <= 15 * 1024);
    let mut d = bound();
    for i in 0..RECEIPTS as u64 {
        assert_eq!(perform(&mut d, 1, SIMULATE, 10 + i, 0, UNIT, 2), 0);
    }
    assert_eq!(perform(&mut d, 1, SIMULATE, 100, 0, UNIT, 2), 7);
    assert_eq!(perform(&mut d, 1, CONFIRM, 101, 0, 0, 3), 0);
    assert_eq!(perform(&mut d, 1, CLAIM, 102, 0, 0, 4), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 10, 0, UNIT, 5), REPLAY);
    assert_eq!(perform(&mut d, 1, CONFIRM, 101, 0, 0, 6), REPLAY);
    assert_eq!(perform(&mut d, 1, CLAIM, 102, 0, 0, 7), REPLAY);
    assert_eq!(perform(&mut d, 1, CLAIM, 102, 1, 0, 8), 10);
    assert_eq!(
        status(&d, user(1)).assets[0].claimed,
        UNIT * RECEIPTS as u64
    );
    assert_eq!(d.markets[0].players[0].cash, UNIT * RECEIPTS as u64);
    let claims = status(&d, user(1)).claims;
    assert_eq!(claims.len(), 1);
    assert_eq!(claims[0].acknowledged, UNIT * RECEIPTS as u64);
    assert_eq!(claims[0].credited, UNIT * RECEIPTS as u64);
}

// Independent aggregate model for each prefix of up to six admissions,
// confirmations and claims. Keys never repeat except in the replay probe.
#[test]
fn cumulative_accounting_matches_every_short_two_asset_interleaving() {
    #[derive(Clone, Copy, Default)]
    struct Model {
        pending: [u64; 2],
        confirmed: [u64; 2],
        credited: [u64; 2],
    }

    fn explore(d: &Data, model: Model, depth: u64) {
        let s = status(d, user(1));
        let mut reserved = 0;
        let mut used = 0;
        for asset in 0..2 {
            let a = &s.assets[asset];
            assert_eq!(a.pending, model.pending[asset]);
            assert_eq!(a.claimable, model.confirmed[asset]);
            assert_eq!(a.claimed, model.credited[asset]);
            let price = [1, 100][asset];
            reserved += price * (a.pending + a.claimable);
            used += price * (a.pending + a.claimable + a.claimed);
            let mut total = 0;
            for c in s.claims.iter().filter(|c| c.asset as usize == asset) {
                total += c.credited;
                assert_eq!(c.acknowledged, total);
                assert_eq!(c.wallet_after, total);
            }
            assert_eq!(total, a.claimed);
        }
        assert_eq!(
            (s.reserved, s.used, s.allowance),
            (reserved, used, LIMIT - used)
        );
        let p = d.markets[0].players[0];
        assert_eq!([p.cash, p.sol], model.credited);
        assert_eq!(p.pending_sol, model.pending[1] + model.confirmed[1]);
        assert_eq!(s.registered, model.credited != [0, 0]);
        if depth == 6 {
            return;
        }
        for (op, side) in [
            (SIMULATE, 0),
            (SIMULATE, 1),
            (CONFIRM, 0),
            (CLAIM, 0),
            (CLAIM, 1),
        ] {
            let mut m = model;
            let index = side as usize;
            let valid = match op {
                SIMULATE => {
                    m.pending[index] += UNIT;
                    true
                }
                CONFIRM => {
                    for asset in 0..2 {
                        m.confirmed[asset] += m.pending[asset];
                    }
                    m.pending = [0; 2];
                    model.pending != m.pending
                }
                _ => {
                    m.credited[index] += m.confirmed[index];
                    m.confirmed[index] = 0;
                    model.confirmed[index] != 0
                }
            };
            let a = Action {
                op,
                side,
                key: 10 + depth,
                now: 10 + depth,
                amount: if op == SIMULATE { UNIT } else { 0 },
                ..Action::grant(user(1))
            };
            if valid {
                let next = decide(d, &a).unwrap();
                assert_eq!(decide(&next, &a).err(), Some(REPLAY));
                explore(&next, m, depth + 1);
            } else {
                assert_eq!(decide(d, &a).err(), Some(13));
                // A failed preflight has no state transition. All shorter
                // prefixes will be explored from this same state.
            }
        }
    }
    let mut d = bound();
    d.markets[0].last_tick_ns = 2;
    explore(&d, Model::default(), 0);
}

fn publish(d: &mut Data, asset: u8, price: u64, now: u64) {
    let a = Action {
        op: 83,
        side: asset,
        price,
        now,
        ..Action::grant(user(9))
    };
    *d = *decide(d, &a).unwrap();
}

#[test]
fn additional_assets_share_allowance_and_track_marked_net_flows_through_withdrawal_rollover() {
    let mut d = bound();
    for (asset, price) in [(2, 10), (3, 3_000), (4, 60_000)] {
        assert_eq!(
            perform(&mut d, 1, SIMULATE, asset as u64, asset, UNIT, 10),
            17
        );
        publish(&mut d, asset, price * UNIT, 11);
        assert_eq!(
            perform(&mut d, 1, SIMULATE, asset as u64, asset, UNIT, 12),
            0
        );
    }
    assert_eq!(status(&d, user(1)).reserved, 63_010 * UNIT);
    assert_eq!(perform(&mut d, 1, SIMULATE, 5, 0, 37_000 * UNIT, 13), 12);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 1, 2, 1, 14), 4);
    assert_eq!(perform(&mut d, 1, CONFIRM, 6, 0, 0, 15), 0);
    for asset in 2..ASSETS {
        publish(&mut d, asset, 100 * UNIT, 16);
        assert_eq!(
            perform(&mut d, 1, CLAIM, 10 + asset as u64, asset, 0, 17),
            0
        );
        assert_eq!(*crate::swap::wallet(&mut d, 1, asset), UNIT);
    }
    assert_eq!(benchmark(&d, 1), 300 * UNIT as i64);
    assert_eq!(snapshot(&d, 0, user(1), 17).score, 0);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 2, 2, 1, 18), 5);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 1, 2, UNIT + 1, 19), 6);
    for key in 1..=10 {
        assert_eq!(
            perform(&mut d, 1, WITHDRAW_ASSET, key, 2, UNIT / 10, 20 + key),
            0
        );
    }
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 1, 2, UNIT / 10, 31), 13);
    assert_eq!(
        perform(&mut d, 1, WITHDRAW_ASSET, 10, 2, UNIT / 10, 32),
        REPLAY
    );
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 10, 3, UNIT / 10, 33), 10);
    let s = status(&d, user(1));
    assert_eq!(s.next_withdrawal, 11);
    assert_eq!(s.withdrawals.len(), 8);
    assert_eq!(s.withdrawals[0].key, 3);
    assert_eq!(s.withdrawals[7].wallet_after, 0);
    assert_eq!(s.used, 63_010 * UNIT);
    assert_eq!(s.reserved, 0);
    publish(&mut d, 2, 120 * UNIT, 34);
    publish(&mut d, 3, 5 * UNIT, 34);
    assert_eq!(benchmark(&d, 1), 105 * UNIT as i64);
    assert_eq!(snapshot(&d, 0, user(1), 35).score, 0);
}

#[test]
fn extra_asset_exit_requires_a_funded_wallet_but_no_verification_or_new_mark() {
    let mut d = Box::new(Data::default());
    assert_eq!(perform(&mut d, 1, GRANT, 0, 0, 0, 1), 0);
    // Stand-in for a received swap balance. The owner did not deposit ICP.
    *crate::swap::wallet(&mut d, 1, 2) = UNIT;
    assert!(!status(&d, user(1)).verified);
    assert_eq!(
        perform(&mut d, 1, WITHDRAW_ASSET, 1, 2, UNIT, 500 * SECOND),
        0
    );
    assert_eq!(benchmark(&d, 1), -10 * (UNIT as i64));
    assert_eq!(status(&d, user(1)).used, 250 * UNIT);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 2, 2, 1, 501 * SECOND), 6);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 2, 5, 1, 502 * SECOND), 5);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 2, 1, 1, 502 * SECOND), 5);
}

#[test]
fn extra_unit_ceiling_counts_every_admission_even_after_exit() {
    let mut d = bound();
    publish(&mut d, 2, UNIT, 2);
    assert_eq!(perform(&mut d, 1, SIMULATE, 2, 2, BASE_LIMIT, 3), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 3, 2, 1, 4), 12);
    assert_eq!(perform(&mut d, 1, CONFIRM, 4, 0, 0, 5), 0);
    assert_eq!(perform(&mut d, 1, CLAIM, 5, 2, 0, 6), 0);
    assert_eq!(perform(&mut d, 1, WITHDRAW_ASSET, 1, 2, BASE_LIMIT, 7), 0);
    assert_eq!(perform(&mut d, 1, SIMULATE, 3, 2, 1, 8), 12);
    assert_eq!(perform(&mut d, 1, SIMULATE, 3, 3, 1, 9), 17);
    publish(&mut d, 3, UNIT, 10);
    assert_eq!(
        perform(&mut d, 1, SIMULATE, 3, 3, 1, 11 + MARK_LIFETIME),
        17
    );
}
