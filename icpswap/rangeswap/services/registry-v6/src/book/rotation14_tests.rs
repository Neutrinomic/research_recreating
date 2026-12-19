//! V4 bytes and projections frozen before the fifth rotation was supported.
use super::*;
use crate::observation::{
    CANDIDATE9, UPGRADE910, UPGRADE911, UPGRADE91112, UPGRADE9111213, UPGRADE911121314,
};
fn replay_guarded13() -> Box<Data> {
    let mut d = Box::new(Data::empty());
    let mut count = 0;
    for (i, line) in include_str!("guarded13.trace").lines().enumerate() {
        let (payload, expected) = line.split_once(' ').unwrap();
        assert_eq!(payload.len() % 2, 0);
        let bytes: Vec<_> = (0..payload.len())
            .step_by(2)
            .map(|p| u8::from_str_radix(&payload[p..p + 2], 16).unwrap())
            .collect();
        let event: Action = block::decode(&bytes).unwrap();
        assert_eq!(block::encode(&event).unwrap(), bytes);
        let delta = decide(&d, &event).unwrap();
        apply(&mut d, delta);
        count = i + 1;
        assert_eq!(
            release12_projection(&d),
            expected,
            "strict V4 prefix {count}"
        );
        match count {
            20 => assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE910),
            25 => assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE911),
            27 => assert_eq!(
                (bytes[0], d.by_creation(5).unwrap().hash),
                (16, UPGRADE91112)
            ),
            37 | 39 => {
                assert_eq!((bytes[0], wallet(&d, 4), d.transfers), (17, 0, 1));
                assert_eq!(decide(&d, &event).err(), Some(REPLAY));
            }
            38 | 40 => {
                assert_eq!((bytes[0], d.transfers), (18, 0));
                assert_eq!(decide(&d, &event).err(), Some(USED));
            }
            42 => assert_eq!(
                (bytes[0], d.by_creation(5).unwrap().hash),
                (19, UPGRADE9111213)
            ),
            _ => {}
        }
    }
    assert_eq!(count, 42);
    d
}

#[test]
fn guarded13_admits_the_fifth_upgrade_only_on_the_original_approved_chain() {
    use rotation::{Evidence, Hop, Link, RequestPin};
    let mut d = replay_guarded13();
    let paid = d.exit_row(p(4), 2);
    commit(
        &mut d,
        Action::Govern(auth(), Admin::Approve(UPGRADE911121314)),
    );
    let pin = RequestPin {
        revision: d.changes,
        creation: 5,
        pool: p(13),
        from: UPGRADE9111213,
        to: UPGRADE911121314,
    };
    let link = Link {
        initial_hash: CANDIDATE9,
        initial_at: 0,
        initial_version: 1,
        prior_version: 160,
        prior_by: p(1),
    };
    let hops = [
        Hop {
            hash: UPGRADE91112,
            at: 6,
            version: 120,
            by: p(1),
        },
        Hop {
            hash: UPGRADE911,
            at: 4,
            version: 80,
            by: p(1),
        },
        Hop {
            hash: UPGRADE910,
            at: 2,
            version: 40,
            by: p(1),
        },
    ];
    let ev = Evidence {
        checked: Checked {
            hash: UPGRADE911121314,
            ..checked(13)
        },
        prior_hash: UPGRADE9111213,
        prior_at: 8,
        upgraded_at: 10,
        upgraded_by: p(1),
        deployed_version: 200,
        before: 201,
        after: 202,
        activation: 5,
    };
    let prior = release12_projection(&d);
    for skipped in [
        Action::RecordUpgrade(auth(), pin, ev),
        Action::RecordLinkedUpgrade(auth(), pin, ev, link),
        Action::RecordTrailUpgrade(auth(), pin, ev, link, hops[0]),
        Action::RecordTrailUpgrade(auth(), pin, ev, link, hops[1]),
        Action::RecordTrailUpgrade(auth(), pin, ev, link, hops[2]),
        Action::RecordSeriesUpgrade(auth(), pin, ev, link, [hops[0], hops[1]]),
        Action::RecordSeriesUpgrade(auth(), pin, ev, link, [hops[0], hops[2]]),
        Action::RecordSeriesUpgrade(auth(), pin, ev, link, [hops[1], hops[2]]),
    ] {
        assert_eq!(decide(&d, &skipped).err(), Some(CONFLICT));
    }
    for i in 0..3 {
        for fault in 0..18 {
            let (mut chain, mut first, mut evidence) = (hops, link, ev);
            let mut request = pin;
            match fault {
                0 => chain[i].hash[0] ^= 1,
                1 => chain[i].by = p(2),
                2 => chain[i].at = 1,
                3 => chain[i].at = ev.prior_at,
                4 => chain[i].version = link.initial_version,
                5 => chain[i].version = link.prior_version,
                6 => chain[i] = hops[(i + 1) % 3],
                7 => chain.swap(i, (i + 1) % 3),
                8 => first.initial_hash = hops[i].hash,
                9 => evidence.after += 1,
                10 => first.prior_by = p(2),
                11 => chain[i].at = hops[(i + 1) % 3].at,
                12 => chain[i].version = hops[(i + 1) % 3].version,
                13 => request.revision -= 1,
                14 => first.initial_at = hops[i].at,
                15 => evidence.upgraded_by = p(2),
                16 => evidence.activation -= 1,
                _ => evidence.upgraded_at = hops[i].at,
            }
            assert_eq!(
                decide(
                    &d,
                    &Action::RecordChainUpgrade(auth(), request, evidence, first, chain)
                )
                .err(),
                Some(CONFLICT)
            );
        }
    }
    assert_eq!(release12_projection(&d), prior);
    let event = Action::RecordChainUpgrade(auth(), pin, ev, link, hops);
    assert_eq!(block::encode(&event).unwrap()[0], 20);

    // Check journal headroom with full-length principals, digests and
    // integer encodings. These are size probes, not admitted commands.
    let principal = Principal::from_slice(&[0xff; 29]);
    let hash = [0xff; 32];
    let max = u64::MAX;
    let step = Hop {
        hash,
        at: max,
        version: max,
        by: principal,
    };
    let largest = Action::RecordChainUpgrade(
        Authority {
            caller: principal,
            controller: true,
        },
        RequestPin {
            revision: u16::MAX,
            creation: max,
            pool: principal,
            from: hash,
            to: hash,
        },
        Evidence {
            checked: Checked {
                id: principal,
                hash,
                governance: principal,
            },
            prior_hash: hash,
            prior_at: max,
            upgraded_at: max,
            upgraded_by: principal,
            deployed_version: max,
            before: max,
            after: max,
            activation: max,
        },
        Link {
            initial_hash: hash,
            initial_at: max,
            initial_version: max,
            prior_version: max,
            prior_by: principal,
        },
        [step; 3],
    );
    let encoded = block::encode(&largest).unwrap();
    assert!(
        encoded.len() <= 1024,
        "{} bytes of the 2048-byte payload budget",
        encoded.len()
    );
    assert_eq!(
        block::encode(&block::decode::<Action>(&encoded).unwrap()).unwrap(),
        encoded
    );

    let saved = block::encode(&event).unwrap();
    let mut again = replay_guarded13();
    commit(
        &mut again,
        Action::Govern(auth(), Admin::Approve(UPGRADE911121314)),
    );
    commit(&mut again, block::decode(&saved).unwrap());
    assert_eq!(
        decide(
            &d,
            &Action::RecordChainUpgrade(
                Authority {
                    caller: p(4),
                    controller: false
                },
                pin,
                ev,
                link,
                hops
            )
        )
        .err(),
        Some(UNAUTHORIZED)
    );
    commit(&mut d, event);
    assert_eq!(release12_projection(&d), release12_projection(&again));
    assert_eq!(d.changes, pin.revision + 1);
    assert_eq!(d.by_creation(5).unwrap().hash, UPGRADE911121314);
    assert_eq!(d.exit_row(p(4), 2), paid);
    assert_eq!(decide(&d, &event).err(), Some(CONFLICT));
}
