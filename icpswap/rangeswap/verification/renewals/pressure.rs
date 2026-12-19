// Appended only to the private native test module of a verified source copy.
// The earlier operation count is synthetic. All 196,608 terminal rows below
// are real reducer transitions, including the send and recorded response.
#[test]
fn pressure_all_owner_and_shared_allowances() {
    let mut d = Data::empty();
    apply_event(
        &mut d,
        Action::Configure {
            ledgers: [principal(1), principal(2)],
            fees: [2, 3],
        },
    );
    let count = ROW_LIMIT - 2 * USERS * EXIT_TRIES as usize;
    d.count = count as u32;
    d.expanded = true;
    let mut time = 10_u64;
    let mut paid = [0_u64; 2];
    let actor = |i: usize| {
        let [a, b] = (i as u16).to_be_bytes();
        Principal::from_slice(&[a, b, 5, 1])
    };
    for i in 0..USERS {
        let owner = actor(i);
        let mut a = Account::empty(owner);
        a.available = [25, 41];
        assert_eq!(d.save_account(a), i as u16);
    }
    let mut rows = 0;
    for i in 0..USERS {
        let owner = actor(i);
        let balances = [25, 41];
        // Interleave the other owners' last ordinary withdrawals after
        // the first owner consumes the entire shared allowance.
        for n in 0..16_u64 {
            let slot = d.count;
            let asset = usize::from(n >= 8);
            let terms = Terms {
                id: u64::MAX - 15 + n,
                route: WITHDRAW,
                zero_for_one: asset == 0,
                amount: balances[asset],
                fees: d.fees,
                expires: time + LIFETIME,
                ..Default::default()
            };
            apply_event(
                &mut d,
                Action::Admit {
                    owner,
                    terms,
                    now: time,
                    execution: 0,
                },
            );
            start(&mut d, slot, time + 1);
            finish(&mut d, slot, time + 2, RELEASED);
            time += 3;
        }
        assert_eq!(d.accounts[i].exits, [8, 8]);
        assert_eq!(d.accounts[i].high, u64::MAX);
        let old = d.find(owner, u64::MAX);
        for asset in 0..2 {
            let zero = asset == 0;
            let monopolist = i == 0 && zero;
            let allowance = u64::from(GUARANTEED) + if monopolist { u64::from(SHARED) } else { 0 };
            for id in 1..=allowance {
                let q = d.capacity(owner, zero, time);
                assert_eq!(q.reason, "ready");
                assert_eq!((q.next, q.available), (id, balances[asset]));
                assert_eq!(q.protected_remaining, GUARANTEED - (id - 1).min(8) as u8);
                if !monopolist {
                    assert_eq!(q.shared_remaining, 0);
                }
                let event = Action::Renew {
                    owner,
                    terms: Terms {
                        id,
                        route: ROUTE,
                        amount: q.available,
                        zero_for_one: zero,
                        fees: d.fees,
                        expires: time + LIFETIME,
                        ..Default::default()
                    },
                    ledger: q.ledger,
                    epoch: q.epoch,
                    now: time,
                };
                let slot = d.count;
                apply_event(&mut d, event.clone());
                assert_eq!(d.find_renewal(owner, zero, id), Some(slot));
                assert_eq!(d.find(owner, u64::MAX), old);
                assert_eq!(d.accounts[i].reserved[asset], balances[asset]);
                assert_eq!(d.accounts[i].available[asset], 0);
                assert_eq!(
                    d.capacity(owner, zero, time + COOLDOWN).reason,
                    "pending_obligation"
                );
                start(&mut d, slot, time + 1);
                let pay = !monopolist && id == allowance;
                finish(&mut d, slot, time + 2, if pay { PAID } else { RELEASED });
                assert_eq!(d.accounts[i].reserved[asset], 0);
                assert_eq!(decide(&d, &event).err(), Some(OK));
                if pay {
                    assert_eq!(d.accounts[i].available[asset], 0);
                    paid[asset] += balances[asset];
                } else {
                    assert_eq!(d.accounts[i].available[asset], balances[asset]);
                }
                rows += 1;
                time += COOLDOWN;
            }
            let q = d.capacity(owner, zero, time);
            assert_eq!(q.next, allowance + 1);
            assert_eq!(q.protected_remaining, 0);
            assert_eq!(q.shared_remaining, 0);
            assert_eq!(
                q.reason,
                if monopolist {
                    "capacity_exhausted"
                } else {
                    "below_fee"
                }
            );
            assert_eq!(d.accounts[i].high, u64::MAX);
        }
    }
    assert_eq!(rows, 131_072);
    assert_eq!(d.requests.get(&USED), Some(&65_536));
    assert_eq!(d.requests.get(&TOTAL), Some(&131_072));
    assert_eq!(d.count as usize, 1_206_608);
    assert!(d.ordinary_rows_full());
    assert_eq!(d.rows.len(), 196_608);
    assert_eq!(d.requests.len(), d.rows.len() + 2);
    assert_eq!(d.receipts.len(), 8_191);
    assert!(d.pending.is_empty());
    assert_eq!(d.open_count, [0; 36]);
    assert_eq!(d.open_gross, [0; 36]);
    assert_eq!(paid, [25 * 4095, 41 * 4096]);
    assert_eq!(d.accounts[0].available, [25, 0]);
    println!(
        "Verified {rows} renewals and 65536 ordinary exits for 4096 owners. \
              One side exhausted at 65544 renewals. 8191 payouts and 25 atoms remain available."
    );
}
