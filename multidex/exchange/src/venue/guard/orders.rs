//! Explicit order and swap limits. Only the authenticated thunk can
//! capture fresh marks. Rechain stores the marks and the reducer derives
//! crossing from the book preceding the decision, also on replay.
use super::{Action, Market, Mem, Principal, STALE, math, publication};

pub(in crate::venue) fn explicit(a: &Action) -> bool {
    matches!(a.op,10|12..=14|18|27..=29|33..=35)
}
fn pair(a: &Action) -> bool {
    matches!(a.op, 18 | 28)
}
pub(super) fn retry(d: &Mem::Data, a: &Action) -> bool {
    a.key != 0
        && (d.staged(a.who, a.key).is_some()
            || d.economy
                .seat(a.who)
                .is_some_and(|owner| crate::spot::used(&d.economy, owner, a.key))
            || d.archive.closed(&d.economy, a.who, a.key).is_some())
}

fn check(d: &Mem::Data, a: &Action, marks: [u128; 2], mask: u64) -> Result<(), u8> {
    if a.amount == 0 {
        return Err(5);
    }
    let limit = |asset, side, price, mark| {
        let touch = d.economy.guard_touch(asset, side, a.when, mask)?;
        match math::band(side, price, mark, touch) {
            0 => Ok(()),
            code => Err(code),
        }
    };
    if pair(a) {
        limit(a.asset, 1, a.price, marks[0])?;
        limit(a.side, 0, a.target_price, marks[1])
    } else {
        limit(a.asset, a.side, a.price, marks[0])
    }
}

// Both the primary cap and the maximum u64 anchor scaled by 10^8
// fit in 96 bits. Fail closed if a future profile exceeds this bound.
// The paired minimum in minter is independent and never overwritten.
pub(super) fn capture(
    d: &Mem::Data,
    a: &mut Action,
    epoch: u64,
    markets: &[Market; 4],
    mask: u64,
) -> Result<(), u8> {
    let mark = |asset: u8| {
        let i = usize::from(asset).checked_sub(1).ok_or(2u8)?;
        let p = publication(epoch, markets.get(i).ok_or(2u8)?, a.when)?.mark;
        if p >> 96 != 0 {
            return Err(STALE);
        }
        Ok(p)
    };
    let marks = [mark(a.asset)?, if pair(a) { mark(a.side)? } else { 0 }];
    // Queries also pass through this function with a nonzero lease mask.
    // Updates re-evaluate the exact record inside the pure reducer.
    if a.key == 0 {
        check(d, a, marks, mask)?;
    }
    let mut field = [0u8; 27];
    field[..2].copy_from_slice(b"P2");
    field[2..14].copy_from_slice(&marks[0].to_be_bytes()[4..]);
    field[14..26].copy_from_slice(&marks[1].to_be_bytes()[4..]);
    field[26] = 0x7f;
    a.peer = Principal::from_slice(&field);
    Ok(())
}

fn read(a: &Action) -> Option<[u128; 2]> {
    let b = a.peer.as_slice();
    if b.len() != 27 || &b[..2] != b"P2" || b[26] != 0x7f {
        return None;
    }
    let value = |part: &[u8]| {
        let mut bytes = [0u8; 16];
        bytes[4..].copy_from_slice(part);
        u128::from_be_bytes(bytes)
    };
    let marks = [value(&b[2..14]), value(&b[14..26])];
    (marks[0] != 0 && (marks[1] != 0) == pair(a)).then_some(marks)
}
pub(super) fn recorded(a: &Action, active: bool) -> bool {
    if active {
        read(a).is_some()
    } else {
        a.peer == Principal::anonymous()
    }
}

pub(in crate::venue) fn decide<T>(
    d: &Mem::Data,
    a: &Action,
    project: impl FnOnce(&Mem::Data, &Action) -> Result<T, u8>,
) -> Result<T, u8> {
    if !explicit(a) {
        return project(d, a);
    }
    if d.guard_revision == 0 {
        if a.peer != Principal::anonymous() {
            return Err(5);
        }
        return project(d, a);
    }
    if a.peer == Principal::anonymous() && retry(d, a) {
        // A replay or key conflict can never install a fresh plan.
        return Err(project(d, a).err().unwrap_or(251));
    }
    let marks = read(a).ok_or(STALE)?;
    check(d, a, marks, 0)?;
    let mut order = *a;
    order.peer = Principal::anonymous();
    project(d, &order)
}
