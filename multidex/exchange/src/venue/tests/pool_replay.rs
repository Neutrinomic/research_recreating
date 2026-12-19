//! Reconstruct pool changes from the private history and immutable display
//! names. No thunk, scheduler, external payment or code in the desk runs here.
use super::*;

#[derive(PartialEq)]
struct Prefix {
    venue: Snapshot,
    pools: Vec<(u64, Mem::Pool)>,
    keys: Vec<((u8, u64), Mem::PoolMove)>,
    ids: Vec<((u8, u8), u64)>,
    head: u64,
    cash: u128,
    funded: u16,
    counts: [u8; 16],
    closures: [u16; 16],
}
fn prefix() -> Prefix {
    let venue = snapshot();
    root::read(|app| {
        let v = app.venue();
        let d = v.memory.read()?;
        Ok(Prefix {
            venue,
            pools: d.pools.iter().map(|(i, p)| (*i, *p)).collect(),
            keys: d.pool_keys.iter().map(|(k, r)| (*k, *r)).collect(),
            ids: d.pool_ids.iter().map(|(i, k)| (*i, *k)).collect(),
            head: d.pool_head,
            cash: d.pool_cash,
            funded: d.funded_pools,
            counts: d.pool_counts,
            closures: d.pool_closures,
        })
    })
}

#[test]
fn old_and_pool_records_rebuild_every_balance_and_receipt_from_original_bytes() {
    root::install(()).unwrap();
    let mut checkpoints = Vec::new();
    let mut step = |a: Action| {
        assert_eq!(runtime::submit(&a), 0);
        checkpoints.push(prefix());
    };
    setup_with(&mut step);
    step(Action {
        asset: 0,
        amount: 250_000_000,
        index: 1,
        ..base(9, 2, 2)
    });
    step(order(3, 2));
    let name = "Escrow ✓";
    let creation = pool::creation(trader(), 4, name, true, 3 * SECOND).unwrap();
    assert_eq!(runtime::submit(&creation), 5);
    assert_eq!(
        root::with(|app| app.venue().create_named(app.history(), creation, "another")),
        5
    );
    assert_eq!(
        root::with(|app| app.venue().create_named(app.history(), creation, name)),
        0
    );
    checkpoints.push(prefix());
    for a in [
        Action {
            index: 1,
            amount: 50_000_000,
            ..base(38, 5, 3)
        },
        Action {
            asset: 0,
            amount: 1_000_000,
            extra: 50 * SECOND,
            ..base(4, 6, 3)
        },
        Action {
            side: 1,
            ..base(2, 0, 3)
        },
        Action {
            index: 1,
            amount: 49_999_999,
            ..base(39, 7, 3)
        },
        Action {
            index: 1,
            amount: 1,
            ..base(39, 8, 3)
        },
        base(40, 9, 3),
    ] {
        assert_eq!(runtime::submit(&a), 0);
        checkpoints.push(prefix());
    }
    let bytes = records();
    assert_eq!(bytes.len(), checkpoints.len());
    let label = pool::name(&prefix().pools[0].1).unwrap().to_owned();
    root::shutdown().unwrap();
    std::thread::spawn(move || {
        root::install(()).unwrap();
        for (i, (body, expected)) in bytes.iter().zip(checkpoints).enumerate() {
            let action = block::decode::<Action>(body).unwrap();
            assert_eq!(block::encode(&action).unwrap(), *body);
            root::with(|app| {
                let v = app.venue();
                let reserve = v.service.reserve.view(v.access()).reducer();
                let maker = v.service.maker.view(v.access()).reducer();
                let witness = (action.op == pool::CREATE).then_some(label.as_str());
                let venue = pool::Witness(pure(v.memory, pool::with_name, reducer::apply), witness);
                let tree = (venue, (reserve, maker));
                cdk_rsx_store::reducer::dispatch(&action, &tree)?.unwrap();
                Ok(())
            });
            assert!(prefix() == expected, "replayed prefix {}", i + 1);
        }
        assert!(records().is_empty());
        root::shutdown().unwrap();
    })
    .join()
    .unwrap();
}
