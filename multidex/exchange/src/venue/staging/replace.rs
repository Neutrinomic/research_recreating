//! One unpublished projection. The caller validates the action envelope and
//! fresh successor key. Never reinterpret either kind of parent ID as the other.
use super::super::{Principal, guard};
use super::{Action, EXTENDED, Effect, LIMIT_POLICY, Mem, cancel, engine, proposal, reserve};

fn cancel_waiting(d: &Mem::Data, a: &Action, owner: u8) -> Result<Effect, u8> {
    let Some(row) = d.stages.get(&(owner, a.index)) else {
        return Err(
            if crate::spot::used(&d.economy, owner, a.index)
                || d.archive.tickets.contains_key(&(owner, a.index))
            {
                13
            } else {
                8
            },
        );
    };
    if !row.waiting() || a.when >= row.deadline_ns {
        return Err(13);
    }
    if row.owner != owner
        || row.key != a.index
        || row.sequence == 0
        || row.sequence > d.stage_head
        || d.stage_keys.get(&(owner, row.ordinal)) != Some(&row.key)
    {
        return Err(251);
    }
    if (row.sequence, row.asset, row.side, row.epoch)
        != (
            a.target_amount as u64,
            a.asset,
            a.side,
            a.target_price as u64,
        )
    {
        return Err(10);
    }
    // Use the ordinary commitment rule with the recorded dispatch watermark.
    cancel(
        d,
        &Action {
            when: a.when,
            index: (a.target_price >> 64) as u64,
            ..Action::new(a.who, 31, a.index)
        },
    )
}

fn cancel_resting(d: &Mem::Data, a: &Action, owner: u8) -> Result<Effect, u8> {
    let base = &d.economy;
    if d.archive.tickets.contains_key(&(owner, a.index)) {
        return Err(13);
    }
    let market = match base.replacement(a.who, a.index, a.key) {
        Err(8) if d.stages.contains_key(&(owner, a.index)) => return Err(13),
        result => result?,
    };
    let ticket = base
        .replacement_ticket(&d.archive, &d.replaced_key, owner, a.index)
        .ok_or(251u8)?;
    if ticket.key != a.index || ticket.id == 0 || ticket.created_ns > a.when {
        return Err(251);
    }
    if ticket.deadline_ns != 0 && a.when >= ticket.deadline_ns {
        return Err(13);
    }
    if ticket.id != a.target_amount as u64 || market != (a.asset, a.side) {
        return Err(10);
    }
    // Check the release receipt against the live ticket in the same
    // snapshot, including both fee phases and the effective sale limit.
    if d.stages.contains_key(&(owner, a.index))
        && d.released_key(a.who, ticket.id) != Ok(Some(a.index))
    {
        return Err(251);
    }
    // A released stage's original reservation is already gone. Close only
    // the live ticket, keeping all fills and releasing its remaining hold.
    let close = Action {
        when: a.when,
        ..Action::new(a.who, 11, a.index)
    };
    let next = engine::decide(base, &close)?;
    if !next.valid_parent(a) {
        return Err(251);
    }
    Ok(Effect {
        next,
        changes: Vec::new(),
        compact: false,
        first: base.head_order() as usize,
    })
}

pub(in crate::venue) fn replace(d: &Mem::Data, a: &Action) -> Result<(Effect, u8), u8> {
    let owner = d.economy.seat(a.who).ok_or(4u8)?;
    let mut effect = match a.op {
        42 | 43 => cancel_waiting(d, a, owner)?,
        44 | 45 => cancel_resting(d, a, owner)?,
        _ => return Err(5),
    };
    let waiting = d
        .active()
        .len()
        .checked_sub(effect.changes.len())
        .ok_or(251u8)?;
    let extended = matches!(a.op, 43 | 45);
    let policy = LIMIT_POLICY | if extended { EXTENDED } else { 0 };
    let order = Action {
        index: a.target_price as u64,
        op: if extended { 35 } else { 33 },
        target_amount: 0,
        target_price: 0,
        peer: Principal::anonymous(),
        minter: Principal::anonymous(),
        ..*a
    };
    // Cancellation already incremented the revision. The successor takes
    // its full reserve from the released wallet and joins the tail or fails.
    let admission = guard::admit(a)
        .and_then(|()| proposal(d, &effect.next, &order, owner, policy, waiting))
        .and_then(|stage| {
            reserve(&mut effect.next, &stage)?;
            Ok(stage)
        });
    match admission {
        Ok(stage) => effect.changes.push(stage),
        Err(code @ (3 | 5 | 6 | 7 | 12 | 24..=26)) => return Ok((effect, code)),
        Err(code) => return Err(code),
    }
    Ok((effect, 0))
}
