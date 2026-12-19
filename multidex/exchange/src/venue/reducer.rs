//! All participants, archived receipts, fills and replacement links change
//! inside the same recorded decision. Only the working book is copied.
use super::{Action, Data, Mem, engine, pool, replacement, seal, stage_replace, staging};

pub(super) enum Plan {
    Activate(u64),
    Seal(seal::Addition),
    Pool(pool::Change),
    ClosePool(pool::Closure),
    Book(Book),
    Replace(replacement::Change),
    StageReplace(stage_replace::Change),
}

pub(super) struct Book {
    next: Box<Data>,
    changes: Vec<Mem::Stage>,
    hard: u64,
    compact: bool,
    first: usize,
    parent: u64,
    direct: Option<((u8, u64), Mem::Direct)>,
    partial: Option<((u8, u64), Mem::Partial)>,
}

pub(super) fn decide(d: &Mem::Data, a: &Action) -> Result<Plan, u8> {
    if a.op == super::guard::ENABLE {
        return super::guard::enable(d, a).map(Plan::Activate);
    }
    super::guard::orders::decide(d, a, project)
}

fn project(d: &Mem::Data, a: &Action) -> Result<Plan, u8> {
    if matches!(a.op, 42..=45) {
        return stage_replace::decide(d, a).map(Plan::StageReplace);
    }
    stage_replace::collision(d, a)?;
    if a.op == replacement::REPLACE {
        return replacement::decide(d, a).map(Plan::Replace);
    }
    replacement::collision(d, a)?;
    if matches!(a.op, pool::CREATE..=pool::RETURN) {
        return pool::decide(d, a, None).map(Plan::Pool);
    }
    if a.op == pool::CLOSE {
        return pool::close(d, a).map(Plan::ClosePool);
    }
    pool::collision(d, a)?;
    if a.op == 36 {
        let addition = seal::decide(d, a)?;
        return Ok(Plan::Seal(addition));
    }
    // Recheck inside the recorded projection, including the completion
    // of an unprepared push claim whose ledger read may have raced a seal.
    seal::collision(d, a)?;
    if matches!(a.op, 29..=35) {
        let e = staging::decide(d, a)?;
        return Ok(Plan::Book(Book {
            hard: e.next.books.hard_deadline(),
            next: e.next,
            changes: e.changes,
            compact: e.compact,
            first: e.first,
            parent: 0,
            direct: None,
            partial: None,
        }));
    }
    staging::collision(d, a)?;
    // The full authorization outlives the working ticket. Check it before
    // deadlines, balances, admission and depth, including on killed orders.
    if a.op == 27
        && let Some(owner) = d.economy.seat(a.who)
        && let Some(old) = d.direct.get(&(owner, a.key))
    {
        return Err(if old.matches(a) { engine::REPLAY } else { 10 });
    }
    if a.op == 28
        && let Some(owner) = d.economy.seat(a.who)
        && let Some(old) = d.partial.get(&(owner, a.key))
    {
        return Err(if old.matches(a) { engine::REPLAY } else { 10 });
    }
    let compact = d.archive.rolls(&d.economy, a)?;
    let mut local = *a;
    if a.op == 26 {
        local.index = d.archive.local_cutoff(&d.economy, a.index)?;
    }
    let packed = compact.then(|| d.economy.packed());
    let base = packed.as_deref().unwrap_or(&d.economy);
    let (mut next, receipt, pair) = match engine::project_with_pools(base, &local, d.pool_cash) {
        Err(engine::REPLAY) if a.op == 24 && d.deadline().is_some_and(|at| at <= a.when) => {
            // A due stage can be the sole reason for the expiry turn.
            let mut next = Box::new(*base);
            next.revision = next.revision.checked_add(1).ok_or(7u8)?;
            (next, None, None)
        }
        result => result?,
    };
    let changes = staging::refunds(d, a, &mut next)?;
    if d.stage_count > 0
        && matches!(a.op, 10 | 14)
        && next.working_occupancy() + d.active().len() > 128
    {
        return Err(7);
    }
    let first = base.head_order() as usize;
    let added = next.head_order().checked_sub(first as u64).ok_or(251u8)?;
    if added > 2
        || d.archive
            .head
            .checked_add(added)
            .is_none_or(|head| head > 2 * crate::history::MAX_RECORDS)
    {
        return Err(251);
    }
    let parent = if a.op == 10 && a.index != 0 {
        // The cancellation in this replacement may itself be retired by the
        // new placement. Validate against the original, uncompressed book.
        if !d.economy.valid_parent(a) {
            return Err(10);
        }
        if added != 1 {
            return Err(251);
        }
        a.index
    } else {
        0
    };
    // Retire the entire old execution prefix on a compaction. Both kinds
    // of receipt use permanent global IDs, including on the triggering action.
    let offset = || {
        d.archive
            .through
            .checked_add(if compact {
                d.economy.working_fills()
            } else {
                0
            })
            .ok_or(251u8)
    };
    let partial = if let Some(mut r) = pair {
        if added != 2 {
            return Err(251);
        }
        let owner = base.seat(a.who).ok_or(251u8)?;
        if r.first_fill != 0 {
            let shift = offset()?;
            r.first_fill = r.first_fill.checked_add(shift).ok_or(251u8)?;
            r.last_sale = r.last_sale.checked_add(shift).ok_or(251u8)?;
            r.last_fill = r.last_fill.checked_add(shift).ok_or(251u8)?;
        }
        Some(((owner, a.key), r))
    } else {
        None
    };
    let direct = if let Some(mut r) = receipt {
        if added != 1 {
            return Err(251);
        }
        let owner = base.seat(a.who).ok_or(251u8)?;
        if r.first_fill != 0 {
            let offset = offset()?;
            r.first_fill = r.first_fill.checked_add(offset).ok_or(251u8)?;
            r.last_fill = r.last_fill.checked_add(offset).ok_or(251u8)?;
        }
        Some(((owner, a.key), r))
    } else {
        None
    };
    let hard = if matches!(a.op, 4 | 10..=14 | 18 | 24 | 26 | 27 | 28) {
        next.books.hard_deadline()
    } else {
        d.hard_deadline
    };
    Ok(Plan::Book(Book {
        changes,
        next,
        hard,
        compact,
        first,
        parent,
        direct,
        partial,
    }))
}

pub(super) fn apply(d: &mut Mem::Data, plan: Plan) {
    let p = match plan {
        Plan::Activate(revision) => {
            d.economy.revision = revision;
            d.guard_revision = revision;
            return;
        }
        Plan::Seal(addition) => return seal::apply(d, addition),
        Plan::ClosePool(record) => return pool::apply_close(d, record),
        Plan::Pool(change) => return pool::apply(d, change),
        Plan::Replace(change) => return replacement::apply(d, change),
        Plan::StageReplace(change) => return stage_replace::apply(d, change),
        Plan::Book(p) => p,
    };
    if p.compact {
        d.archive.retire(&d.economy, &mut d.replaced_key);
        // The v1 delta installation assumes immutable slot positions.
        // On rollover all offsets may change, including the first fill.
        d.economy = *p.next;
    } else {
        d.economy.install(p.next);
    }
    for i in p.first..d.economy.head_order() as usize {
        assert_eq!(d.archive.ids[i], 0);
        assert_eq!(d.replaced_key[i], 0);
        d.archive.head += 1;
        d.archive.ids[i] = d.archive.head;
        d.replaced_key[i] = p.parent;
    }
    d.hard_deadline = p.hard;
    staging::apply(d, p.changes);
    if let Some((key, receipt)) = p.partial {
        assert!(d.partial.insert(key, receipt).is_none());
    }
    if let Some((key, receipt)) = p.direct {
        assert!(d.direct.insert(key, receipt).is_none());
    }
}
