use super::*;
use crate::{
    swap::Command,
    types::{Config, UNIT},
};
use cdk_rsx::Principal;
use cdk_rsx_rechain::{RecordHeader, block::encode_header};

fn config_fixture() -> Config {
    let principal = |n| Principal::from_slice(&[n, 1]);
    Config {
        governance: principal(1),
        root: principal(2),
        swap: principal(3),
        token: principal(4),
        icp: principal(5),
        apps: vec![principal(6)],
        opens: 100,
        closes: 600,
        pool: 1_000_000 * UNIT,
        reserve: 250_000 * UNIT,
        min_raise: 3 * UNIT,
        min_buyers: 3,
        min_bid: UNIT / 5,
        max_bid: 3 * UNIT,
        cap: 12 * UNIT,
        token_fee: 10_000,
        icp_fee: 10_000,
    }
}

#[test]
fn invalid_constructor_cannot_mix_roles_or_create_unfundable_neurons() {
    let cfg = config_fixture();
    assert!(cfg.validate(cfg.swap).is_ok());
    assert!(cfg.validate(cfg.apps[0]).is_err());
    for bad in [
        Config {
            apps: vec![cfg.token],
            ..cfg.clone()
        },
        Config {
            icp: cfg.governance,
            ..cfg.clone()
        },
        Config {
            root: Principal::anonymous(),
            ..cfg.clone()
        },
        Config {
            pool: UNIT,
            ..cfg.clone()
        },
        Config {
            min_bid: 0,
            ..cfg.clone()
        },
        Config {
            min_buyers: 6,
            ..cfg.clone()
        },
        Config {
            closes: u64::MAX,
            ..cfg.clone()
        },
        Config {
            reserve: u64::MAX,
            ..cfg.clone()
        },
        Config {
            min_raise: cfg.cap,
            ..cfg.clone()
        },
    ] {
        assert!(bad.validate(cfg.swap).is_err());
    }
}

#[test]
fn worst_case_public_record_fits_reserved_bytes() {
    let header = RecordHeader {
        format: 3,
        context: RecordContext {
            source: Principal::from_slice(&[255; 29]),
            genesis: [255; 32],
            chain: 5,
            index: u64::MAX,
            phash: Some([255; 32]),
            committed_at_ns: u64::MAX,
            contract: Stream::<Command>::CONTRACT,
            blinding_epoch: 0,
        },
        read_policy: vec![],
    };
    let owner = header.context.source;
    let bid = |amount| {
        payload(&Command::Bid {
            owner,
            epoch: 1,
            now: u64::MAX,
            balance: amount,
        })
        .unwrap()
    };
    let record = bid(u64::MAX);
    assert_eq!(record.len(), PAYLOAD_LEN as usize);
    assert_ne!(record, bid(u64::MAX - 1));
    assert!(encode_header(&header).unwrap().len() + record.len() + 32 <= BYTES_PER_RECORD as usize);
}

#[derive(serde::Serialize)]
struct Effect<const DOMAIN: u8> {
    kind: u8,
    delta: i32,
}
impl<const ID: u8> Record for Effect<ID> {
    const ID: u8 = ID;
    fn metadata(&self) -> (u8, u64, i32) {
        (self.kind, 0, self.delta)
    }
}

#[test]
fn two_jobs_finish_at_capacity_and_cannot_spend_each_others_slots() {
    let mut state = Mem::Data::default();
    state.chains[2].written = MAX_RECORDS - 6;
    for delta in [3, 1] {
        let plan = prepare(&state, &Effect::<3> { kind: 1, delta }).unwrap();
        apply(&mut state, plan);
    }
    for delta in [0, 1, -5] {
        assert!(prepare(&state, &Effect::<3> { kind: 1, delta }).is_err());
    }
    for _ in 0..4 {
        let p = prepare(&state, &Effect::<3> { kind: 3, delta: -1 }).unwrap();
        apply(&mut state, p);
    }
    assert_eq!(
        state.chains[2],
        Quota {
            written: MAX_RECORDS,
            pending: 0
        }
    );
    assert!(prepare(&state, &Effect::<3> { kind: 3, delta: -1 }).is_err());
    assert!(prepare(&state, &Effect::<4> { kind: 1, delta: 1 }).is_ok());
}

#[test]
fn last_reserved_vote_and_ten_thousand_paired_exits_fit_to_the_final_slot() {
    let mut state = Mem::Data::default();
    state.chains[0] = Quota {
        written: 2_049_999,
        pending: 1,
    };
    let dispatch = |data: &mut Mem::Data, kind, delta| {
        let plan = prepare(data, &Effect::<1> { kind, delta }).unwrap();
        apply(data, plan);
    };
    // Sample the Council side of the final VoteRoom and Runway schedules.
    // Each exit dissolves, admits its fee, then settles both paired debits.
    for _ in 0..10_000 {
        dispatch(&mut state, 6, 0);
        dispatch(&mut state, 80, 3);
    }
    assert!(prepare(&state, &Effect::<1> { kind: 6, delta: 0 }).is_err());
    assert_eq!(state.chains[0].pending, 30_001);
    for _ in 0..10_000 {
        dispatch(&mut state, 83, -1);
        dispatch(&mut state, 81, -1);
        dispatch(&mut state, 84, -1);
    }
    dispatch(&mut state, 23, -1);
    assert_eq!(state.chains[0].written, 2_100_000);
    assert_eq!(state.chains[0].pending, 0);
    assert!(prepare(&state, &Effect::<1> { kind: 6, delta: 0 }).is_err());
}

#[test]
fn exit_headroom_cannot_be_consumed_by_votes_or_resends() {
    let mut state = Mem::Data::default();
    state.chains[0].written = COUNCIL_RECORDS - COUNCIL_EXIT_SLOTS;
    state.chains[2].written = MAX_RECORDS - SWAP_FUNDS_SLOTS;
    assert!(prepare(&state, &Effect::<1> { kind: 9, delta: 0 }).is_err());
    assert!(prepare(&state, &Effect::<1> { kind: 6, delta: 0 }).is_ok());
    assert!(prepare(&state, &Effect::<1> { kind: 80, delta: 3 }).is_ok());
    assert!(prepare(&state, &Effect::<3> { kind: 2, delta: 0 }).is_err());
    assert!(prepare(&state, &Effect::<3> { kind: 1, delta: 3 }).is_ok());
}

#[test]
fn later_quota_refusal_keeps_real_swap_and_rechain_unchanged() {
    let cfg = crate::types::Network::from(config_fixture());
    root::reset_for_role(cfg.clone(), cfg.swap);
    root::with(|app| {
        // Simulate other outstanding holds. Only this test fixture has
        // access to the private capacity memory without recorded dispatch.
        let seed = pure(
            app.reserve().memory,
            |_: &Mem::Data, n: &u64| {
                Ok::<_, String>((
                    1,
                    Quota {
                        written: 0,
                        pending: *n,
                    },
                ))
            },
            apply,
        );
        cdk_rsx_store::reducer::dispatch(&(MAX_RECORDS - 1), &seed)?.unwrap();
        let open = Command::Open {
            terms: (&cfg).into(),
            now: cfg.opens,
        };
        let swap = app.swap();
        assert!(
            swap.dispatch(app.audit(), &open)?
                .unwrap_err()
                .contains("history full")
        );
        assert_eq!(swap.sale()?.phase, "Pending");
        assert_eq!(app.history().stats(2)?.unwrap().next_index, 0);
        assert!(app.audit().available(2, 1)?);
        cdk_rsx_store::reducer::dispatch(&(MAX_RECORDS - 2), &seed)?.unwrap();
        assert_eq!(swap.dispatch(app.audit(), &open)?, Ok(0));
        assert_eq!(swap.sale()?.phase, "Open");
        assert!(swap.dispatch(app.audit(), &open)?.is_err());
        assert_eq!(app.history().stats(2)?.unwrap().next_index, 1);
        assert!(!app.audit().available(2, 1)?);
        Ok(())
    });
}

#[test]
fn installation_requires_real_canister_id_shapes_for_every_peer() {
    let id = |n| Principal::from_slice(&[0, 0, 0, 0, 0, 0, 0, n, 1, 1]);
    let c = Config {
        governance: id(1),
        swap: id(2),
        root: id(3),
        icp: id(4),
        token: id(5),
        apps: vec![id(6)],
        ..config_fixture()
    };
    assert!(c.validate_peer_ids().is_ok());
    let user = Principal::self_authenticating(b"member");
    assert!(crate::valid_id(user));
    for peer in [
        user,
        Principal::from_slice(&[1, 1]),
        Principal::from_slice(&[0; 10]),
    ] {
        assert!(
            Config {
                swap: peer,
                ..c.clone()
            }
            .validate_peer_ids()
            .is_err()
        );
        assert!(
            Config {
                token: peer,
                ..c.clone()
            }
            .validate_peer_ids()
            .is_err()
        );
        assert!(
            Config {
                apps: vec![peer],
                ..c.clone()
            }
            .validate_peer_ids()
            .is_err()
        );
    }
}

// Simulate other outstanding obligations in a native test. Keep the actual
// written count tied to Rechain, so the complete admission path still runs.
impl Log<'_, '_> {
    pub(crate) fn leave_funds_room(&self, slots: u64) -> Frame<()> {
        let seed = pure(
            self.reserve.memory,
            |data: &Mem::Data, n: &u64| {
                assert_eq!(data.chains[2], Quota::default());
                Ok::<_, String>((
                    2,
                    Quota {
                        written: 0,
                        pending: MAX_RECORDS - n,
                    },
                ))
            },
            apply,
        );
        cdk_rsx_store::reducer::dispatch(&slots, &seed)?.unwrap();
        Ok(())
    }

    pub(crate) fn leave_council_room(&self, ordinary: u64) -> Frame<()> {
        let seed = pure(
            self.reserve.memory,
            |data: &Mem::Data, n: &u64| {
                let written = data.chains[0].written;
                let pending = COUNCIL_RECORDS - COUNCIL_EXIT_SLOTS - written - n;
                Ok::<_, String>((0, Quota { written, pending }))
            },
            apply,
        );
        cdk_rsx_store::reducer::dispatch(&ordinary, &seed)?.unwrap();
        Ok(())
    }
}

#[test]
fn a_governance_retry_uses_the_last_ordinary_funds_slot_only_for_its_own_role() {
    for (kind, floor) in [(2, SWAP_FUNDS_SLOTS), (6, FUNDS_EXIT_SLOTS)] {
        for left in [40_000, 40_001, 50_000, 60_002, 60_003] {
            let mut d = Mem::Data::default();
            d.chains[2] = Quota {
                written: MAX_RECORDS - left - 1,
                pending: 1,
            };
            assert_eq!(
                prepare(&d, &Effect::<3> { kind, delta: 0 }).is_ok(),
                left > floor
            );
            let receipt = prepare(&d, &Effect::<3> { kind: 3, delta: -1 }).unwrap();
            apply(&mut d, receipt);
            assert_eq!(d.chains[2].written, MAX_RECORDS - left);
            assert_eq!(d.chains[2].pending, 0);
        }
    }
}

#[test]
fn legacy_config_bytes_and_peer_identity_survive_directory_changes() {
    use crate::types::Network;
    let c = config_fixture();
    let bytes = postcard::to_allocvec(&c).unwrap();
    let mut n = Network::from(c.clone());
    assert_eq!(postcard::to_allocvec(&n).unwrap(), bytes);
    n.index = Some(Principal::from_slice(&[7, 1]));
    assert_ne!(postcard::to_allocvec(&n).unwrap(), bytes);
    assert_eq!(postcard::to_allocvec(&n.config).unwrap(), bytes);
    let other = Network {
        index: Some(Principal::from_slice(&[8, 1])),
        ..n.clone()
    };
    assert_ne!(
        postcard::to_allocvec(&n).unwrap(),
        postcard::to_allocvec(&other).unwrap()
    );
}
