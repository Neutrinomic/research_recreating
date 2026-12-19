//! An owner may retire an unused order key. A seal takes no book slot,
//! cannot reserve funds, and is never recycled while old requests may arrive.
use super::{Action, Data, Mem, Principal, View, engine, retired};
use crate::state::{ASSETS, PROFILE, SEATS};
use cdk_rsx_store::Access;
use std::collections::BTreeSet;

pub(super) const LIMIT: u16 = 128;

impl<A: Access> View<'_, A> {
    pub(crate) fn sealed(&self, who: Principal, key: u64) -> super::Result<bool> {
        let d = self.memory.read()?;
        Ok(!d.seals.is_empty()
            && d.economy
                .seat(who)
                .is_some_and(|owner| d.seals.contains_key(&(owner, key))))
    }
}

/// Check only instructions that can allocate new customer keys. In a paired
/// order the second key occupies index. In all other instructions index is
/// an unrelated field (for example a ledger block or pricing epoch).
pub(super) fn collision(d: &Mem::Data, a: &Action) -> Result<(), u8> {
    if !matches!(a.op, 3 | 4 | 9 | 10 | 12..=14 | 16 | 18 | 27..=29 | 33..=35) || d.seals.is_empty()
    {
        return Ok(());
    }
    if let Some(owner) = d.economy.seat(a.who)
        && (d.seals.contains_key(&(owner, a.key))
            || matches!(a.op, 18 | 28) && d.seals.contains_key(&(owner, a.index)))
    {
        return Err(10);
    }
    Ok(())
}

pub(super) fn matches(s: &Mem::Seal, a: &Action) -> bool {
    (
        s.asset,
        s.side,
        u64::from(s.kind),
        s.amount,
        s.price,
        s.deadline_ns,
    ) == (a.asset, a.side, a.index, a.amount, a.price, a.extra)
}

/// The original expiry can already be past. Validate static order terms
/// without conditioning recovery on free funds, market depth or pause.
pub(super) fn validate(d: &Data, a: &Action) -> Result<(), u8> {
    if a.op != 36
        || a.profile != PROFILE
        || a.when == 0
        || a.target_amount != 0
        || a.target_price != 0
        || a.peer != Principal::anonymous()
        || a.minter != Principal::anonymous()
    {
        return Err(5);
    }
    terms(d, a)
}

fn terms(d: &Data, a: &Action) -> Result<(), u8> {
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.key == 0 || a.index > 3 {
        return Err(5);
    }
    if a.asset == 0 || a.asset as usize >= ASSETS {
        return Err(2);
    }
    d.stage_reserve(a)?;
    Ok(())
}

pub(super) fn occupied(d: &Mem::Data, owner: u8, key: u64) -> bool {
    let base = &d.economy;
    let id = (owner, key);
    base.transfer(base.user(owner).who, key).is_some()
        || crate::spot::used(base, owner, key)
        || d.archive.tickets.contains_key(&id)
        || d.stages.contains_key(&id)
        || d.direct.contains_key(&id)
        || d.partial.contains_key(&id)
}

pub(super) struct Addition {
    owner: u8,
    key: u64,
    receipt: Mem::Seal,
}

pub(super) fn decide(d: &Mem::Data, a: &Action) -> Result<Addition, u8> {
    let base = &d.economy;
    // The thunk checks retired payouts before dispatch. It also returns a
    // matching ticket without submitting an action. The reducer itself
    // must reject every occupied key, including a matching live ticket.
    let seat = base.seat(a.who);
    if let Some(owner) = seat {
        if let Some(s) = d.seals.get(&(owner, a.key)) {
            if !matches(s, a) {
                return Err(10);
            }
            validate(base, a)?;
            return Err(engine::REPLAY);
        }
        if occupied(d, owner, a.key) {
            return Err(10);
        }
    }
    validate(base, a)?;
    let owner = seat.ok_or(8u8)?;
    if d.seal_counts[owner as usize - 1] >= LIMIT {
        return Err(7);
    }
    Ok(Addition {
        owner,
        key: a.key,
        receipt: Mem::Seal {
            asset: a.asset,
            side: a.side,
            kind: a.index as u8,
            amount: a.amount,
            price: a.price,
            deadline_ns: a.extra,
            revision: base.revision.checked_add(1).ok_or(7u8)?,
        },
    })
}

pub(super) fn apply(d: &mut Mem::Data, addition: Addition) {
    let Addition {
        owner,
        key,
        receipt,
    } = addition;
    assert!(d.seals.insert((owner, key), receipt).is_none());
    d.seal_counts[owner as usize - 1] += 1;
    d.economy.revision = receipt.revision;
}

/// Rebind validates only the bounded closure index. Working slots and
/// permanent archived identities must all be disjoint from it.
pub(super) fn consistent(d: &Mem::Data, retired: &retired::Index) -> Option<()> {
    let base = &d.economy;
    if d.seals.len() > SEATS * usize::from(LIMIT) || base.count as usize > SEATS {
        return None;
    }
    let mut counts = [0u16; SEATS];
    let mut revisions = BTreeSet::new();
    for (&(owner, key), s) in &d.seals {
        if owner == 0
            || owner > base.count
            || s.revision == 0
            || s.revision > base.revision
            || !revisions.insert(s.revision)
            || occupied(d, owner, key)
        {
            return None;
        }
        let who = base.user(owner).who;
        let count = &mut counts[owner as usize - 1];
        if *count >= LIMIT || retired.get(who, key).is_some() {
            return None;
        }
        *count += 1;
        let a = Action {
            asset: s.asset,
            side: s.side,
            index: s.kind.into(),
            amount: s.amount,
            price: s.price,
            extra: s.deadline_ns,
            ..Action::new(who, 36, key)
        };
        terms(base, &a).ok()?;
    }
    (counts == d.seal_counts).then_some(())
}
