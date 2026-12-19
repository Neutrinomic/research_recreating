//! Atomic row, wallet and receipt indexes. Every entry is derivable from
//! retained rows. Rebuild at most 256 of them during the V1 conversion.
use super::*;
use std::ops::{Deref, DerefMut};

impl Deref for Data {
    type Target = Controls;
    fn deref(&self) -> &Controls {
        &self.controls
    }
}
impl DerefMut for Data {
    fn deref_mut(&mut self) -> &mut Controls {
        &mut self.controls
    }
}

fn key(p: Principal, pair: Pair) -> (Principal, Principal, Principal, u32) {
    (p, pair.a, pair.b, pair.tier)
}

impl Data {
    pub(super) fn empty() -> Self {
        Self {
            controls: Controls::empty(),
            count: 0,
            rows: Default::default(),
            users: Default::default(),
            vacant: Default::default(),
            owners: Default::default(),
            stats: Default::default(),
            requests: Default::default(),
            filtered: Default::default(),
            receipts: Default::default(),
            rights: Default::default(),
            free: 0,
            escrow: 0,
            earned: 0,
            transfers: 0,
            exits: Default::default(),
            latest: Default::default(),
            shared_used: 0,
        }
    }
    pub(super) fn summary(&self, owner: Principal) -> Summary {
        self.stats.get(&owner).copied().unwrap_or_default()
    }
    pub(super) fn item(&self, ticket: u64) -> Option<Row> {
        self.rows
            .get(usize::try_from(ticket.checked_sub(1)?).ok()?)
            .copied()
    }
    pub(super) fn request(&self, owner: Principal, id: u64) -> Option<Row> {
        self.requests
            .get(&(owner, id))
            .map(|&i| self.rows[usize::from(i)])
    }
    pub(super) fn account(&self, owner: Principal) -> Option<usize> {
        self.owners.get(&owner).copied().map(usize::from)
    }
    pub(super) fn high(&self, owner: Principal) -> u64 {
        self.summary(owner).high
    }
    pub(super) fn linked_right(&self, owner: Principal, pair: Pair) -> bool {
        self.rights.contains(&key(owner, pair))
    }

    pub(super) fn account_slot(&self, owner: Principal) -> usize {
        self.account(owner)
            .or_else(|| self.vacant.first().copied().map(usize::from))
            .unwrap_or(self.users.len())
    }

    pub(super) fn save_user(&mut self, i: usize, next: Account) {
        if i == self.users.len() {
            self.users.push(Account::default());
        }
        let prev = self.users[i];
        if prev.high != 0 {
            self.free -= prev.free;
            assert_eq!(self.owners.remove(&prev.owner), Some(i as u16));
        }
        if next.high == 0 {
            assert!(self.vacant.insert(i as u16));
        } else {
            self.free = self.free.checked_add(next.free).expect("bounded funding");
            self.vacant.remove(&(i as u16));
            assert!(self.owners.insert(next.owner, i as u16).is_none());
        }
        self.users[i] = next;
    }

    // Only the action reducer can change pending→terminal or READY↔HELD.
    // Write the row, secondary indexes and credit totals in one store commit.
    pub(super) fn save_row(&mut self, r: Row, terminal: bool) {
        let i = (r.ticket - 1) as usize;
        let mut s = self.summary(r.owner);
        if i == self.rows.len() {
            assert!(s.high < r.req.id);
            s.high = r.req.id;
            if terminal && r.req.kind == WITHDRAW {
                s.exits += 1;
            }
            self.rows.push(r);
            self.count += 1;
            assert!(
                self.requests
                    .insert((r.owner, r.req.id), i as u16)
                    .is_none()
            );
            assert!(self.filtered.insert((r.owner, r.req.kind, r.ticket)));
            assert!(
                self.filtered
                    .insert((Principal::anonymous(), r.req.kind, r.ticket))
            );
        } else {
            let prev = self.rows[i];
            assert_eq!(
                (r.owner, r.req, r.ticket),
                (prev.owner, prev.req, prev.ticket)
            );
            if prev.state == PENDING {
                s.pending -= 1;
                if prev.req.kind <= WITHDRAW {
                    self.transfers -= 1;
                }
                if matches!(prev.req.kind, STAGE | PULL) {
                    s.funding = false;
                }
            }
            if matches!(prev.state, READY | HELD) {
                s.rights -= 1;
                self.escrow -= prev.req.amount;
                assert!(self.rights.remove(&key(prev.owner, prev.req.pair)));
            }
            self.rows[i] = r;
        }
        if r.state == PENDING {
            s.pending += 1;
            if r.req.kind <= WITHDRAW {
                self.transfers += 1;
            }
            if matches!(r.req.kind, STAGE | PULL) {
                assert!(!s.funding);
                s.funding = true;
            }
        }
        if r.state == DONE && r.req.kind <= WITHDRAW {
            assert!(self.receipts.insert(r.block));
            if matches!(r.req.kind, STAGE | PULL) {
                s.funded = true;
            }
        }
        if matches!(r.state, READY | HELD) {
            assert!(self.rights.insert(key(r.owner, r.req.pair)));
            s.rights += 1;
            self.escrow = self
                .escrow
                .checked_add(r.req.amount)
                .expect("bounded escrow");
        }
        if r.state == SPENT {
            self.earned = self
                .earned
                .checked_add(r.req.amount)
                .expect("bounded revenue");
        }
        self.stats.insert(r.owner, s);
    }
}

pub(super) struct WalletUpdate {
    pub row: Row,
    pub user: Option<(usize, Account)>,
    pub linked: Option<Row>,
    pub pool: Option<(usize, Pool)>,
    pub terminal: bool,
}

pub(super) enum Change {
    Wallet(Box<WalletUpdate>),
    Control(Box<Controls>),
    Digest(usize, [u8; 32]),
    Spend(usize, Spend),
    Exit(ExitRow),
}

pub(super) fn apply(d: &mut Data, change: Change) {
    match change {
        Change::Control(control) => d.controls = *control,
        Change::Digest(index, hash) => {
            d.pools[index].hash = hash;
            d.changes += 1;
        }
        Change::Spend(i, s) => d.spends[i] = s,
        Change::Exit(row) => d.apply_exit(row),
        Change::Wallet(w) => {
            if let Some((i, p)) = w.pool {
                d.pools[i] = p;
            }
            if let Some((i, a)) = w.user {
                d.save_user(i, a);
            }
            if let Some(r) = w.linked {
                d.save_row(r, false);
            }
            d.save_row(w.row, w.terminal);
        }
    }
}
