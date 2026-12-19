use super::*;
use crate::{
    history::VenueLog,
    workflows::grant::{
        Operations,
        memory::current::{Claim, Progress},
    },
};
use cdk_rsx_rechain::{Chain, Disclosure, ReadContext, TransactionRange, block};
use cdk_rsx_takt::Status;

#[test]
fn grant_refused_by_full_history_keeps_wallet_and_sequence_unchanged() {
    let mut chains = crate::history::config(source());
    chains[0].limits.max_local_records = 1;
    install_with_history(&chains).unwrap();
    let alice = Principal::from_slice(&[42, 1]);
    let bob = Principal::from_slice(&[43, 1]);
    let submit = |player| crate::runtime::submit(&crate::Action::grant(player));
    assert_eq!(submit(alice), 0);
    let stats = || read(|app| Ok(app.history().stats(VenueLog::ID)?.unwrap()));
    let before = stats();
    assert_eq!(before.next_index, 1);
    assert_eq!(submit(bob), 251);
    assert_eq!(submit(alice), crate::engine::REPLAY);
    assert_eq!(stats(), before);
    crate::runtime::inspect(|data| {
        assert!(crate::engine::funded(data, alice));
        assert!(!crate::engine::funded(data, bob));
        assert_eq!(data.markets[0].count, 1);
        assert_eq!(data.markets[0].players[0].cash, 250 * crate::engine::UNIT);
    });
    shutdown().unwrap();
}

fn enqueue(player: Principal) -> u64 {
    with(|app| {
        let workflow = generated::Workflow::new(Operations {
            venue: app.venue(),
            history: app.history(),
        });
        let id = app
            .grants()
            .send(&workflow, Progress::Claim(Claim { player }), 10, 0)?
            .unwrap();
        Ok(id)
    })
}
fn drain() {
    for _ in 0..4 {
        with(|app| {
            let runtime = app.grants().runtime_handle();
            runtime.scheduler().run(app.access, || 11, || 0)?;
            Ok(())
        });
        if read(|app| app.grants().pending()) == 0 {
            break;
        }
    }
    assert_eq!(read(|app| app.grants().pending()), 0);
}

#[test]
fn pending_deposit_wins_race_without_falsely_confirming_a_grant() {
    install(()).unwrap();
    let player = Principal::from_slice(&[42, 1]);
    let grant = enqueue(player);
    // Replay the local consent, attestation and first cash reservation
    // between Takt admission and the scheduled grant operation.
    let send = |who, op, key, amount| {
        crate::runtime::submit(&crate::Action {
            op,
            key,
            amount,
            now: 10,
            ..crate::Action::grant(who)
        })
    };
    const REQUEST: u8 = 70;
    const SIMULATE: u8 = 72;
    assert_eq!(send(player, REQUEST, 1, 0), 0);
    assert_eq!(
        send(
            Principal::from_slice(&[43, 1]),
            crate::funding::ATTEST,
            1,
            7
        ),
        0
    );
    assert_eq!(send(player, SIMULATE, 2, crate::engine::UNIT), 0);
    drain();
    read(|app| {
        assert!(matches!(
            app.grants().status(grant, 12)?.unwrap().status,
            Status::Failed(cdk_rsx_takt::Failure::App(13))
        ));
        assert_eq!(app.history().stats(VenueLog::ID)?.unwrap().next_index, 3);
        app.venue().inspect(|data| {
            assert!(crate::engine::funded(data, player));
            assert!(!crate::engine::granted(data, player));
            assert_eq!(data.markets[0].players[0].cash, 0);
            assert_eq!(data.markets[0].players[0].pending_cost, crate::engine::UNIT);
        })
    });
    shutdown().unwrap();
}

#[test]
fn concurrent_grant_continuations_commit_exactly_once() {
    install(()).unwrap();
    let player = Principal::from_slice(&[42, 1]);
    // Bypass ingress deduplication to exercise two retained continuations
    // for the same player, both admitted before the first can post.
    let first = enqueue(player);
    let second = enqueue(player);
    assert_ne!(first, second);
    let count = || read(|app| Ok(app.history().stats(VenueLog::ID)?.unwrap().next_index));
    assert_eq!(count(), 0);
    drain();
    read(|app| {
        for id in [first, second] {
            assert!(matches!(
                app.grants().status(id, 12)?.unwrap().status,
                Status::Succeeded(_)
            ));
        }
        app.venue().inspect(|data| {
            assert!(crate::engine::funded(data, player));
            assert_eq!(data.markets[0].count, 1);
            assert_eq!(data.markets[0].players[0].cash, 250 * crate::engine::UNIT);
            assert_eq!(data.markets[1].count, 0);
        })?;
        let records = app
            .history()
            .get_blocks(
                VenueLog::ID,
                &[TransactionRange {
                    start: 0,
                    length: 2,
                }],
                &ReadContext {
                    caller: player,
                    now_ns: 12,
                },
            )?
            .unwrap();
        assert_eq!(records.blocks.len(), 1);
        let record = &records.blocks[0].block;
        assert_eq!(record.header.context.committed_at_ns, 11);
        let Disclosure::Original { payload, .. } = &record.disclosure else {
            panic!("internal record must contain the original action");
        };
        let grant = crate::Action {
            now: 11,
            ..crate::Action::grant(player)
        };
        assert_eq!(*payload, block::encode(&grant).unwrap());
        Ok(())
    });
    assert_eq!(count(), 1);
    shutdown().unwrap();
}
