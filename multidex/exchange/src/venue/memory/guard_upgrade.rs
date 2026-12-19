//! Build a populated v13 root independently of the new admission code.
use super::{current, v11};
use crate::{Action, engine, history::VenueLog};
use cdk_rsx_rechain::reducer::recorded;
use cdk_rsx_store::{Access, ModuleRef, Result, Scope, binding, reducer::pure};

pub(crate) type Snapshot = (v11::Replacement, [v11::StageReplacement; 2], v11::Stage);

/// Three resting bids, each cancelled once. The first two successors are
/// unaffordable. The final successor holds the customer's quote currency.
pub(crate) fn seed(
    scope: &Scope<'_>,
    source: ModuleRef<v11::Memory>,
    history: cdk_rsx_rechain::View<'_, Scope<'_>>,
    maker: &crate::maker::Maker,
    reserve: &crate::reserve::Reserve,
    actions: &[Action; 9],
) -> Result<Snapshot> {
    assert_eq!(actions.map(|a| a.op), [1, 1, 9, 10, 10, 10, 41, 44, 44]);
    let memory = binding::Memory::bind(source, &v11::KEY);
    let venue = pure(
        memory.view(scope),
        |d: &v11::Data, a: &Action| {
            if a.op < 41 {
                return Ok((engine::decide(&d.economy, a)?, *a, 0, 0));
            }
            let mut next = engine::decide(
                &d.economy,
                &Action {
                    when: a.when,
                    ..Action::new(a.who, 11, a.index)
                },
            )?;
            let reserved = next.stage_reserve(a)?;
            let wallet = next.user_mut(1);
            let code = if wallet.free[0] < reserved {
                6
            } else {
                assert_eq!(a.op, 44);
                wallet.free[0] -= reserved;
                wallet.held[0] += reserved;
                0
            };
            Ok::<_, u8>((next, *a, code, reserved))
        },
        |d, (next, a, code, reserved)| {
            d.economy.install(next);
            d.hard_deadline = d.economy.books.hard_deadline();
            let revision = d.economy.revision;
            if a.op == 10 {
                let i = d.archive.head as usize;
                d.archive.head += 1;
                d.archive.ids[i] = d.archive.head;
            } else if a.op == 41 {
                d.replacement_counts[usize::from(code)] += 1;
                d.replacements.insert(
                    (1, a.key),
                    v11::Replacement {
                        code,
                        rule: 1,
                        old_key: a.index,
                        asset: a.asset,
                        side: a.side,
                        amount: a.amount,
                        price: a.price,
                        deadline_ns: a.extra,
                        revision,
                        when_ns: a.when,
                    },
                );
            } else if a.op == 44 {
                d.stage_replacement_counts[usize::from(code)] += 1;
                d.stage_replacements.insert(
                    (1, a.key),
                    v11::StageReplacement {
                        code,
                        rule: 1,
                        old_key: a.index,
                        parent_id: a.target_amount as u64,
                        waiting: false,
                        asset: a.asset,
                        side: a.side,
                        amount: a.amount,
                        price: a.price,
                        epoch: 1,
                        deadline_ns: a.extra,
                        extended: false,
                        sequence: u64::from(code == 0),
                        revision,
                        when_ns: a.when,
                    },
                );
                if code == 0 {
                    d.stages.insert(
                        (1, a.key),
                        v11::Stage {
                            owner: 1,
                            asset: a.asset,
                            side: a.side,
                            key: a.key,
                            status: 17,
                            sequence: 1,
                            ordinal: 1,
                            epoch: 1,
                            created_ns: a.when,
                            deadline_ns: a.extra,
                            amount: a.amount,
                            price: a.price,
                            reserved,
                            ..Default::default()
                        },
                    );
                    d.stage_keys.insert((1, 1), a.key);
                    d.stage_totals[0] = 1;
                    d.stage_head = 1;
                    d.stage_count = 1;
                    d.waiting_limits = 1;
                    d.pending[0] = v11::OpenStage {
                        owner: 1,
                        asset: a.asset,
                        key: a.key,
                        epoch: 1,
                        created_ns: a.when,
                        deadline_ns: a.extra,
                    };
                }
            }
        },
    );
    let tree = recorded::<VenueLog, _>((
        venue,
        (reserve.view(scope).reducer(), maker.view(scope).reducer()),
    ));
    for a in actions {
        history
            .dispatch::<VenueLog, _>(a, &tree, a.when, |_, _| Ok(()))
            .unwrap()
            .unwrap();
    }
    let d = source.read(scope, &v11::KEY)?;
    Ok((
        d.replacements[&(1, 5)],
        [6, 7].map(|key| d.stage_replacements[&(1, key)]),
        d.stages[&(1, 7)],
    ))
}

pub(crate) fn verify(
    scope: &impl Access,
    venue: ModuleRef<current::Memory>,
    snapshot: Snapshot,
) -> Result<()> {
    let d = venue.read(scope, &current::KEY)?;
    assert_eq!(d.guard_revision, 0);
    assert!(d.guard_receipts.is_empty());
    assert_eq!((d.replacements.len(), d.stage_replacements.len()), (1, 2));
    assert_eq!(d.replacements[&(1, 5)], snapshot.0);
    assert_eq!(
        [6, 7].map(|key| d.stage_replacements[&(1, key)]),
        snapshot.1
    );
    let mut counts = [0; 27];
    counts[6] = 1;
    assert_eq!(d.replacement_counts, counts);
    counts[0] = 1;
    assert_eq!(d.stage_replacement_counts, counts);
    assert_eq!((d.stage_count, d.waiting_limits, d.stage_head), (1, 1, 1));
    assert_eq!(d.pending[0].key, 7);
    assert_eq!(d.stages[&(1, 7)], snapshot.2);
    Ok(())
}
