//! One recorded replacement, including a refusal after cancelling the parent.
//! This is an addition to the V1 action space. Legacy 11/10 pairs keep their
//! interpretation, and a lone old cancellation supplies no successor terms.
use super::{Action, Data, Mem, Principal, View, engine, guard, pool, retired, seal};
use crate::state::{ASSETS, PROFILE, SEATS};
use cdk_rsx_store::Access;
use std::collections::BTreeSet;

pub(crate) const REPLACE: u8 = 41;
pub(crate) const RULE: u8 = 1;

fn envelope(a: &Action) -> Result<(), u8> {
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.op != REPLACE
        || a.profile != PROFILE
        || a.when == 0
        || a.key == 0
        || a.index == 0
        || !matches!(a.target_price, 1 | 2)
        || (a.target_price == 1) != (a.target_amount == 0)
        || a.target_amount > u128::from(u64::MAX)
        || !guard::envelope(a)
        || a.asset == 0
        || a.asset as usize >= ASSETS
        || a.side > 1
    {
        return Err(5);
    }
    Ok(())
}

pub(super) fn same(r: &Mem::Replacement, a: &Action) -> bool {
    u128::from(r.rule) == a.target_price
        && (r.asset, r.side) == (a.asset, a.side)
        && (r.old_key, r.amount, r.price, r.deadline_ns) == (a.index, a.amount, a.price, a.extra)
}

impl<A: Access> View<'_, A> {
    pub(crate) fn replacement_receipt(
        &self,
        who: Principal,
        key: u64,
    ) -> super::Result<Option<super::replacement_api::ReplacementReceipt>> {
        let d = self.memory.read()?;
        Ok(d.economy
            .seat(who)
            .and_then(|owner| d.replacements.get(&(owner, key)))
            .map(|r| super::replacement_api::from_row(key, r)))
    }

    pub(crate) fn replacement_key(&self, who: Principal, key: u64) -> super::Result<bool> {
        let d = self.memory.read()?;
        Ok(
            (!d.replacements.is_empty() || !d.stage_replacements.is_empty())
                && d.economy.seat(who).is_some_and(|id| {
                    d.replacements.contains_key(&(id, key))
                        || d.stage_replacements.contains_key(&(id, key))
                }),
        )
    }
}

// Call before the thunk's sweep and inside the pure reducer. The latter is
// essential for a push claim that finishes after the replacement committed.
pub(super) fn collision(d: &Mem::Data, a: &Action) -> Result<(), u8> {
    if a.op == REPLACE {
        envelope(a)?;
    } else if !matches!(a.op,3|4|9|10|12..=14|16|18|27..=29|33..=40) {
        return Ok(());
    }
    if d.replacements.is_empty() {
        return Ok(());
    }
    if let Some(owner) = d.economy.seat(a.who) {
        if let Some(r) = d.replacements.get(&(owner, a.key)) {
            return Err(
                if a.op == REPLACE && same(r, a) && guard::agrees(d, owner, a) {
                    engine::REPLAY
                } else {
                    10
                },
            );
        }
        if matches!(a.op, 18 | 28) && d.replacements.contains_key(&(owner, a.index)) {
            return Err(10);
        }
    }
    Ok(())
}

pub(super) struct Change {
    owner: u8,
    key: u64,
    receipt: Mem::Replacement,
    guard: Option<Mem::GuardReceipt>,
    next: Box<Data>,
    // Only a successful packed placement needs the cancelled, unpacked
    // image. The parent's final state must reach the archive first.
    retire: Option<Box<Data>>,
}

fn place(d: &Mem::Data, cancelled: &Data, a: &Action) -> Result<(Box<Data>, bool), u8> {
    // The approval was checked before cancellation. A price refusal here
    // leaves only the cancellation and does not attempt to fund a successor.
    guard::admit(a)?;
    let order = Action {
        op: 10,
        target_amount: 0,
        target_price: 0,
        peer: Principal::anonymous(),
        minter: Principal::anonymous(),
        ..*a
    };
    let compact = d.archive.rolls(cancelled, &order)?;
    let packed = compact.then(|| cancelled.packed());
    let base = packed.as_deref().unwrap_or(cancelled);
    let (mut next, _, _) = engine::project_with_pools(base, &order, d.pool_cash)?;
    if next.head_order() != base.head_order() + 1
        || d.archive.head >= 2 * crate::history::MAX_RECORDS
    {
        return Err(251);
    }
    if d.stage_count > 0 && next.working_occupancy() + d.active().len() > 128 {
        return Err(7);
    }
    // Both substeps are projections. Only one revision is appended.
    next.revision = cancelled.revision;
    Ok((next, compact))
}

pub(super) fn decide(d: &Mem::Data, a: &Action) -> Result<Change, u8> {
    collision(d, a)?;
    let base = &d.economy;
    let owner = base.seat(a.who).ok_or(4u8)?;
    if d.pool_keys.contains_key(&(owner, a.key)) || pool::occupied(d, owner, a.key) {
        return Err(10);
    }
    if d.archive.closed(base, a.who, a.index).is_some() {
        return Err(13);
    }
    if base.replacement(a.who, a.index, a.key)? != (a.asset, a.side) {
        return Err(10);
    }
    let guard = guard::evidence(d, a)?;
    let cancel = Action {
        when: a.when,
        ..Action::new(a.who, 11, a.index)
    };
    let cancelled = engine::decide(base, &cancel)?;
    if !cancelled.valid_parent(a) {
        return Err(13);
    }
    let (next, retire, code) = match place(d, &cancelled, a) {
        Ok((next, compact)) => (next, compact.then_some(cancelled), 0),
        // Only a business refusal consumes the key with a cancelled parent.
        // Any internal inconsistency rejects the entire proposed transition.
        Err(code @ (3 | 5 | 6 | 7 | 12 | 24..=26)) => (cancelled, None, code),
        Err(_) => return Err(251),
    };
    let receipt = Mem::Replacement {
        rule: a.target_price as u8,
        old_key: a.index,
        asset: a.asset,
        side: a.side,
        amount: a.amount,
        price: a.price,
        deadline_ns: a.extra,
        code,
        revision: next.revision,
        when_ns: a.when,
    };
    Ok(Change {
        owner,
        key: a.key,
        receipt,
        guard,
        next,
        retire,
    })
}

pub(super) fn apply(d: &mut Mem::Data, change: Change) {
    let Change {
        owner,
        key,
        receipt,
        guard,
        next,
        retire,
    } = change;
    if let Some(cancelled) = retire {
        d.archive.retire(&cancelled, &mut d.replaced_key);
        d.economy = *next;
    } else {
        d.economy.install(next);
    }
    if receipt.code == 0 {
        let slot = d.economy.head_order() as usize - 1;
        assert_eq!((d.archive.ids[slot], d.replaced_key[slot]), (0, 0));
        d.archive.head += 1;
        d.archive.ids[slot] = d.archive.head;
        d.replaced_key[slot] = receipt.old_key;
    }
    d.hard_deadline = d.economy.books.hard_deadline();
    // MAX_RECORDS bounds the total to 65,536.
    d.replacement_counts[receipt.code as usize] += 1;
    if let Some(evidence) = guard {
        assert!(d.guard_receipts.insert((owner, key), evidence).is_none());
    }
    assert!(d.replacements.insert((owner, key), receipt).is_none());
}

// Both replacement methods share a single cutover. No decision is allowed
// at the activation revision itself. Old rows never acquire new evidence.
pub(super) fn valid_decision(
    d: &Mem::Data,
    id: (u8, u64),
    revision: u64,
    rule: u8,
    code: u8,
) -> bool {
    let ordinary = matches!(code, 0 | 3 | 5 | 6 | 7 | 12);
    match rule {
        1 => {
            ordinary
                && (d.guard_revision == 0 || revision < d.guard_revision)
                && !d.guard_receipts.contains_key(&id)
        }
        2 => {
            (ordinary || matches!(code, 24..=26))
                && d.guard_revision != 0
                && revision > d.guard_revision
                && d.guard_receipts.contains_key(&id)
        }
        _ => false,
    }
}

pub(super) fn matches_evidence(d: &Mem::Data, owner: u8, a: &Action, code: u8) -> bool {
    guard::agrees(d, owner, a)
        && match guard::admit(a) {
            Ok(()) => !matches!(code, 24..=26),
            Err(reason @ (5 | 24..=26)) => code == reason,
            Err(_) => false,
        }
}

pub(super) fn matches_record(d: &Mem::Data, a: &Action, revision: u64) -> bool {
    envelope(a).is_ok()
        && d.economy.seat(a.who).is_some_and(|owner| {
            d.replacements.get(&(owner, a.key)).is_some_and(|r| {
                same(r, a)
                    && (r.revision, r.when_ns) == (revision, a.when)
                    && matches_evidence(d, owner, a, r.code)
            })
        })
}

pub(super) fn consistent(d: &Mem::Data, retired: &retired::Index) -> Option<()> {
    let base = &d.economy;
    if base.count as usize > SEATS || d.replacements.len() as u64 > base.revision {
        return None;
    }
    let mut counts = d.replacement_counts;
    let mut parents = BTreeSet::new();
    let mut revisions = BTreeSet::new();
    for (&(owner, key), r) in &d.replacements {
        if owner == 0
            || owner > base.count
            || key == 0
            || r.old_key == 0
            || key == r.old_key
            || r.when_ns == 0
            || r.revision == 0
            || r.revision > base.revision
            || r.asset == 0
            || r.asset as usize >= ASSETS
            || r.side > 1
            || !valid_decision(d, (owner, key), r.revision, r.rule, r.code)
            || !parents.insert((owner, r.old_key))
            || !revisions.insert(r.revision)
            || d.seals.contains_key(&(owner, key))
            || d.pool_keys.contains_key(&(owner, key))
            || d.stages.contains_key(&(owner, key))
            || d.direct.contains_key(&(owner, key))
            || d.partial.contains_key(&(owner, key))
            || retired.get(base.user(owner).who, key).is_some()
            || base.transfer(base.user(owner).who, key).is_some()
            || !valid_links(d, owner, key, r)?
        {
            return None;
        }
        let count = &mut counts[r.code as usize];
        *count = count.checked_sub(1)?;
        if r.code != 0 && seal::occupied(d, owner, key) {
            return None;
        }
    }
    (counts == [0; 27]).then_some(())
}

fn valid_links(d: &Mem::Data, owner: u8, key: u64, r: &Mem::Replacement) -> Option<bool> {
    let get = |k| {
        d.economy
            .replacement_ticket(&d.archive, &d.replaced_key, owner, k)
    };
    let old = get(r.old_key)?;
    if old.key != r.old_key
        || old.status != 3
        || old.route_peer != 0
        || old.created_ns > r.when_ns
        || old.deadline_ns != 0 && old.deadline_ns <= r.when_ns
        || (old.asset, old.side) != (r.asset, r.side)
    {
        return None;
    }
    if r.code != 0 {
        return Some(get(key).is_none());
    }
    let t = get(key)?;
    Some(
        t.key == key
            && old.id < t.id
            && t.parent == old.key
            && t.kind == 0
            && t.route_peer == 0
            && (
                t.asset,
                t.side,
                t.amount,
                t.price,
                t.created_ns,
                t.deadline_ns,
            ) == (r.asset, r.side, r.amount, r.price, r.when_ns, r.deadline_ns),
    )
}
