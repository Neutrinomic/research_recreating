//! A phase-pinned cancellation and a fresh staged limit share one revision.
//! The existing action's upper words carry the rule and dispatch watermark.
//! Neither comes from the caller. A retry compares only the signed terms.
use super::{Action, Mem, engine, guard, pool, replacement, retired, seal, staging, stall};
use crate::state::{ASSETS, PROFILE, SEATS, SECOND};
use std::collections::BTreeSet;

pub(super) const RULE: u8 = 1;

fn envelope(a: &Action) -> Result<(), u8> {
    if !engine::personal(a.who) {
        return Err(1);
    }
    let dispatch = (a.target_price >> 64) as u64;
    if !matches!(a.op, 42..=45)
        || a.when == 0
        || a.profile != PROFILE
        || a.key == 0
        || a.index == 0
        || a.target_amount as u64 == 0
        || !matches!(a.target_amount >> 64, 1 | 2)
        || dispatch > a.when
        || a.op >= 44 && dispatch != 0
        || !guard::envelope(a)
        || a.asset == 0
        || a.asset as usize >= ASSETS
        || a.side > 1
    {
        return Err(5);
    }
    if a.index == a.key || a.target_price as u64 == 0 {
        return Err(10);
    }
    Ok(())
}

pub(super) fn same(r: &Mem::StageReplacement, a: &Action) -> bool {
    u128::from(r.rule) == a.target_amount >> 64
        && r.old_key == a.index
        && r.parent_id == a.target_amount as u64
        && r.waiting == (a.op <= 43)
        && r.extended == matches!(a.op, 43 | 45)
        && r.epoch == a.target_price as u64
        && (r.asset, r.side, r.amount, r.price, r.deadline_ns)
            == (a.asset, a.side, a.amount, a.price, a.extra)
}

// Run before the independent expiry sweep and again inside the reducer.
// A parked row may be cancelled or replaced, never claimed as a new stage.
pub(super) fn collision(d: &Mem::Data, a: &Action) -> Result<(), u8> {
    let replace = matches!(a.op, 42..=45);
    if replace {
        envelope(a)?;
    } else if !matches!(a.op, 3|4|9|10|12..=14|16|18|27..=29|33..=41) {
        return Ok(());
    }
    if d.stage_replacements.is_empty() {
        return Ok(());
    }
    if let Some(owner) = d.economy.seat(a.who) {
        if let Some(r) = d.stage_replacements.get(&(owner, a.key)) {
            return Err(if replace && same(r, a) && guard::agrees(d, owner, a) {
                engine::REPLAY
            } else {
                10
            });
        }
        if matches!(a.op, 18 | 28) && d.stage_replacements.contains_key(&(owner, a.index)) {
            return Err(10);
        }
    }
    Ok(())
}

pub(super) struct Change {
    owner: u8,
    key: u64,
    receipt: Mem::StageReplacement,
    guard: Option<Mem::GuardReceipt>,
    effect: staging::Effect,
}

pub(super) fn decide(d: &Mem::Data, a: &Action) -> Result<Change, u8> {
    collision(d, a)?;
    let owner = d.economy.seat(a.who).ok_or(4u8)?;
    if d.pool_keys.contains_key(&(owner, a.key)) || pool::occupied(d, owner, a.key) {
        return Err(10);
    }
    let guard = guard::evidence(d, a)?;
    let (effect, code) = staging::replace(d, a)?;
    if effect.compact || effect.next.head_order() != d.economy.head_order() {
        return Err(251);
    }
    let sequence = if code == 0 {
        effect
            .changes
            .last()
            .filter(|s| s.waiting() && s.owner == owner && s.key == a.key)
            .ok_or(251u8)?
            .sequence
    } else {
        0
    };
    let receipt = Mem::StageReplacement {
        code,
        rule: (a.target_amount >> 64) as u8,
        old_key: a.index,
        parent_id: a.target_amount as u64,
        waiting: a.op <= 43,
        asset: a.asset,
        side: a.side,
        amount: a.amount,
        price: a.price,
        epoch: a.target_price as u64,
        deadline_ns: a.extra,
        extended: matches!(a.op, 43 | 45),
        sequence,
        revision: effect.next.revision,
        when_ns: a.when,
    };
    Ok(Change {
        owner,
        key: a.key,
        receipt,
        guard,
        effect,
    })
}

pub(super) fn apply(d: &mut Mem::Data, change: Change) {
    let code = change.receipt.code;
    d.economy.install(change.effect.next);
    d.hard_deadline = d.economy.books.hard_deadline();
    staging::apply(d, change.effect.changes);
    d.stage_replacement_counts[code as usize] += 1;
    if let Some(evidence) = change.guard {
        assert!(
            d.guard_receipts
                .insert((change.owner, change.key), evidence)
                .is_none()
        );
    }
    assert!(
        d.stage_replacements
            .insert((change.owner, change.key), change.receipt)
            .is_none()
    );
}

pub(super) fn matches_record(d: &Mem::Data, a: &Action, revision: u64) -> bool {
    envelope(a).is_ok()
        && d.economy.seat(a.who).is_some_and(|owner| {
            d.stage_replacements.get(&(owner, a.key)).is_some_and(|r| {
                same(r, a)
                    && (r.revision, r.when_ns) == (revision, a.when)
                    && replacement::matches_evidence(d, owner, a, r.code)
                    && (!r.waiting
                        || d.stages.get(&(owner, r.old_key)).is_some_and(|p| {
                            (a.target_price >> 64) as u64 <= p.created_ns
                                || a.when.saturating_sub(p.created_ns) >= stall::STALL
                        }))
            })
        })
}

fn links(d: &Mem::Data, owner: u8, key: u64, r: &Mem::StageReplacement) -> Option<()> {
    if r.waiting {
        let p = d.stages.get(&(owner, r.old_key))?;
        if (p.sequence, p.asset, p.side, p.epoch) != (r.parent_id, r.asset, r.side, r.epoch)
            || p.status & !(stall::EXTENDED | staging::LIMIT_POLICY) != 4
            || p.final_ns != r.when_ns
            || r.when_ns.saturating_sub(p.created_ns) < 3 * SECOND
            || r.when_ns >= p.deadline_ns
            || r.code == 0 && r.sequence <= p.sequence
        {
            return None;
        }
    } else {
        let t = d
            .economy
            .replacement_ticket(&d.archive, &d.replaced_key, owner, r.old_key)?;
        if (t.key, t.id, t.status, t.route_peer) != (r.old_key, r.parent_id, 3, 0)
            || t.created_ns > r.when_ns
            || t.deadline_ns != 0 && t.deadline_ns <= r.when_ns
            || (t.asset, t.side) != (r.asset, r.side)
        {
            return None;
        }
    }
    if r.code != 0 {
        return (r.sequence == 0 && !seal::occupied(d, owner, key)).then_some(());
    }
    let s = d.stages.get(&(owner, key))?;
    (s.limit()
        && (s.status & stall::EXTENDED != 0) == r.extended
        && s.sequence != 0
        && s.sequence == r.sequence
        && (
            s.asset,
            s.side,
            s.amount,
            s.price,
            s.epoch,
            s.created_ns,
            s.deadline_ns,
        ) == (
            r.asset,
            r.side,
            r.amount,
            r.price,
            r.epoch,
            r.when_ns,
            r.deadline_ns,
        ))
        .then_some(())
}

pub(super) fn consistent(d: &Mem::Data, retired: &retired::Index) -> Option<()> {
    let base = &d.economy;
    if base.count as usize > SEATS || d.stage_replacements.len() as u64 > base.revision {
        return None;
    }
    let mut counts = d.stage_replacement_counts;
    let mut parents = BTreeSet::new();
    let mut revisions = BTreeSet::new();
    for (&(owner, key), r) in &d.stage_replacements {
        let id = (owner, key);
        if owner == 0
            || owner > base.count
            || key == 0
            || r.old_key == 0
            || r.old_key == key
            || r.epoch == 0
            || r.parent_id == 0
            || r.when_ns == 0
            || r.revision == 0
            || r.revision > base.revision
            || r.asset == 0
            || r.asset as usize >= ASSETS
            || r.side > 1
            || !replacement::valid_decision(d, id, r.revision, r.rule, r.code)
            || !parents.insert((owner, r.old_key))
            || !revisions.insert(r.revision)
            || d.seals.contains_key(&id)
            || d.pool_keys.contains_key(&id)
            || d.replacements.contains_key(&id)
            || d.direct.contains_key(&id)
            || d.partial.contains_key(&id)
            || retired.get(base.user(owner).who, key).is_some()
            || base.transfer(base.user(owner).who, key).is_some()
        {
            return None;
        }
        links(d, owner, key, r)?;
        let count = &mut counts[r.code as usize];
        *count = count.checked_sub(1)?;
    }
    (counts == [0; 27]).then_some(())
}
