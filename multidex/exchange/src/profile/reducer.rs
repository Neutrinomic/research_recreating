//! Local profile writes never spend a record in the bounded custody log.
//! The only input from custody is verified first-credit eligibility.
use super::{
    GRACE,
    Mem::{Card, Data},
    SWEEP_BATCH,
};
use crate::state::SECOND;
use cdk_rsx::Principal;
use cdk_rsx_store::Error;

const MAX_DRAFTS: usize = 10_000;

#[derive(Default, Clone)]
pub(super) struct Settings {
    pub last: String,
    pub recent: Vec<String>,
}

impl Settings {
    pub fn valid(&self) -> bool {
        self.recent.len() <= 8
            && self.last.chars().count() <= 32
            && self.recent.iter().all(|s| s.chars().count() <= 32)
    }

    fn populated(&self) -> bool {
        !self.last.is_empty() || !self.recent.is_empty()
    }
}

pub(super) enum Edit {
    Open(Option<[u32; 6]>, Settings),
    Rename(u64),
    Save(u64, Settings),
}

pub(super) struct Request {
    pub who: Principal,
    pub now: u64,
    pub funded: bool,
    pub edit: Edit,
}

pub(super) fn expired(card: &Card, now: u64) -> bool {
    card.touch != 0 && now.saturating_sub(card.seen) >= GRACE
}

pub(super) struct Change {
    who: Principal,
    now: u64,
    sequence: u64,
    funded: bool,
    victim: Option<Principal>,
    create: Option<[u32; 6]>,
    rename: bool,
    settings: Option<Settings>,
}

pub(super) fn decide(d: &Data, a: &Request) -> Result<Change, u8> {
    let old = d.cards.get(&a.who);
    let live = old.filter(|row| !expired(row, a.now));
    let mut create = None;
    let settings = match &a.edit {
        Edit::Open(draws, fallback) => {
            if !fallback.valid() {
                return Err(5);
            }
            if live.is_none() {
                create = Some(super::names::unique(draws.ok_or(7u8)?));
            }
            // One local preference may be uploaded only to a blank card.
            let empty = live.is_none_or(|c| c.last.is_empty() && c.recent.is_empty());
            (empty && fallback.populated()).then(|| fallback.clone())
        }
        Edit::Rename(expected) | Edit::Save(expected, _) => {
            let card = live.ok_or(8u8)?;
            if *expected != card.revision {
                return Err(10);
            }
            if let Edit::Save(_, value) = &a.edit {
                if !value.valid() {
                    return Err(5);
                }
                Some(value.clone())
            } else {
                if card.changes >= 5 {
                    return Err(13);
                }
                None
            }
        }
    };
    let victim = if old.is_none() && !a.funded && d.drafts.len() >= MAX_DRAFTS {
        Some(*d.drafts.first_key_value().ok_or(251u8)?.1)
    } else {
        None
    };
    Ok(Change {
        who: a.who,
        now: a.now,
        sequence: d.sequence.checked_add(1).ok_or(7u8)?,
        funded: a.funded,
        victim,
        create,
        rename: matches!(a.edit, Edit::Rename(_)),
        settings,
    })
}

fn unindex(d: &mut Data, who: Principal) {
    if let Some(old) = d.cards.get(&who)
        && old.touch != 0
    {
        assert_eq!(d.drafts.remove(&(old.seen, old.touch)), Some(who));
    }
}

pub(super) fn apply(d: &mut Data, change: Change) {
    let Change {
        who,
        now,
        sequence,
        funded,
        victim,
        create,
        rename,
        settings,
    } = change;
    if let Some(id) = victim {
        unindex(d, id);
        d.cards.remove(&id);
    }
    unindex(d, who);
    d.sequence = sequence;
    if let Some(choices) = create {
        d.cards.insert(
            who,
            Card {
                created_ns: now,
                revision: sequence,
                seen: now,
                touch: 0,
                choices,
                changes: 0,
                last: Default::default(),
                recent: Default::default(),
            },
        );
    }
    let card = d.cards.get_mut(&who).expect("admitted profile");
    if rename {
        card.changes += 1;
        card.revision = sequence;
    }
    if let Some(data) = settings {
        card.last = data.last.into();
        card.recent = data.recent.into_iter().map(Into::into).collect();
        card.revision = sequence;
    }
    card.seen = now;
    card.touch = if funded { 0 } else { sequence };
    if !funded {
        assert!(d.drafts.insert((now, sequence), who).is_none());
    }
}

pub(super) enum Maintenance {
    Credit(Principal, u64),
    Expire(u64),
}

pub(super) enum Plan {
    Unchanged,
    Promote(Principal),
    Forget(Vec<Principal>, u64),
}

pub(super) fn maintain(d: &Data, action: &Maintenance) -> Result<Plan, Error> {
    Ok(match *action {
        Maintenance::Credit(who, now) => match d.cards.get(&who) {
            Some(row) if expired(row, now) => Plan::Forget(vec![who], 0),
            Some(row) if row.touch != 0 => Plan::Promote(who),
            _ => Plan::Unchanged,
        },
        Maintenance::Expire(now) if now >= d.next_sweep_ns => {
            let due: Vec<_> = d
                .drafts
                .iter()
                .take(SWEEP_BATCH)
                .take_while(|((at, _), _)| now.saturating_sub(*at) >= GRACE)
                .map(|(_, who)| *who)
                .collect();
            // A full batch yields to other scheduler work. Persist the
            // earliest permitted return so KEEP cannot bypass the bound.
            let after = if due.len() == SWEEP_BATCH {
                now.saturating_add(2 * SECOND)
            } else {
                0
            };
            Plan::Forget(due, after)
        }
        _ => Plan::Unchanged,
    })
}

pub(super) fn commit(d: &mut Data, plan: Plan) {
    match plan {
        Plan::Unchanged => (),
        Plan::Promote(who) => {
            unindex(d, who);
            d.cards.get_mut(&who).expect("promoted draft").touch = 0;
        }
        Plan::Forget(due, after) => {
            for who in due {
                unindex(d, who);
                d.cards.remove(&who);
            }
            d.next_sweep_ns = d.next_sweep_ns.max(after);
        }
    }
}
