//! The registry and passcode wallet share a private transactional owner.
//! Each operation retains the original owner, arguments, price and receipt.
mod activity;
pub mod consent;
pub mod exit;
pub mod governance;
mod growth;
mod index;
pub(crate) mod upgrade;
use index::{Change, WalletUpdate, apply};
pub mod memory;
pub mod provision;
pub mod rotation;
#[cfg(test)]
mod tests;
pub mod treasury;

use crate::{history::Journal, ledger};
use cdk_rsx::Principal;
use cdk_rsx_reactor::Result;
use cdk_rsx_rechain::{DispatchError, reducer::recorded};
use cdk_rsx_store::{Access, Detached, Scope, reducer::pure};
use memory::current as Mem;
pub(crate) use memory::current::*;
use serde::{Deserialize, Serialize};

#[cdk_rsx::service(memory=Mem, view=View)]
pub(crate) struct Book;
pub fn create<'s>(scope: &Scope<'s>) -> cdk_rsx_store::Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Data::empty())
}

pub type Verdict<T> = std::result::Result<T, u8>;
pub const INVALID: u8 = 1;
pub const CONFLICT: u8 = 2;
pub const UNAUTHORIZED: u8 = 3;
pub const DISABLED: u8 = 4;
pub const INSUFFICIENT: u8 = 5;
pub const BUSY: u8 = 6;
pub const USED: u8 = 7;
pub const MISSING: u8 = 8;
pub const REPLAY: u8 = 9;

pub const STAGE: u8 = 1;
pub const PULL: u8 = 2;
pub const WITHDRAW: u8 = 3;
pub const ISSUE: u8 = 4;
pub const RETURN: u8 = 5;
pub const CREATE: u8 = 6;

pub const PENDING: u8 = 1;
pub const DONE: u8 = 2;
pub const REFUSED: u8 = 3;
pub const READY: u8 = 4;
pub const HELD: u8 = 5;
pub const SPENT: u8 = 6;
pub const RETURNED: u8 = 7;
pub const EXISTS: u8 = 8;

pub const FREE: u8 = 1;
pub const ACTIVATING: u8 = 2;
pub const ACTIVE: u8 = 3;
pub const RETIRING: u8 = 4;
pub const RETIRED: u8 = 5;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Authority {
    pub caller: Principal,
    pub controller: bool,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Checked {
    pub id: Principal,
    pub hash: [u8; 32],
    pub governance: Principal,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Funding {
    pub ledger: Principal,
    pub owner: Principal,
    pub route: u8,
    pub high: u64,
    pub fee: u64,
    pub balance: u64,
    pub allowance: u64,
    pub expires: Option<u64>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[expect(
    clippy::large_enum_variant,
    reason = "Keep the bounded 16-principal staff record inline for Copy action replay and preserve the existing journal representation"
)]
pub(crate) enum Admin {
    Configure {
        ledger: Principal,
        fee: u64,
        price: u64,
        governance: Principal,
    },
    Policy {
        price: u64,
        enabled: bool,
        ready: bool,
        operator: Principal,
    },
    Token {
        ledger: Principal,
        fee: u64,
        enabled: bool,
    },
    Fee {
        ledger: Principal,
        revision: u16,
        fee: u64,
    },
    Staff(Roles),
    Approve([u8; 32]),
    Queue(Checked),
    Remove(Principal),
    Retire(u64),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) enum Action {
    BatchStart(Authority, Proposal),
    BatchSend(Authority, u64, u8, Checked, u64, u64),
    BatchObserved {
        auth: Authority,
        id: u64,
        step: u8,
        checked: Checked,
        index: u64,
        digest: [u8; 32],
    },
    BatchSkip(u64),
    BatchReply(u64, u8, bool),
    Treasury(Principal, Spend),
    TreasuryReply(u64, bool, u64),
    Provision(Authority, provision::Step),
    Provisioned(provision::Event),
    Govern(Authority, Admin),
    Submit {
        owner: Principal,
        req: Request,
        now: u64,
        checked: Option<Checked>,
        funding: Option<Funding>,
    },
    Finish {
        ticket: u64,
        accepted: bool,
        block: u64,
    },
    Retired {
        creation: u64,
        accepted: bool,
    },
    // Append only. Existing Rechain action discriminants are retained.
    RecordUpgrade(Authority, rotation::RequestPin, rotation::Evidence),
    RecordLinkedUpgrade(
        Authority,
        rotation::RequestPin,
        rotation::Evidence,
        rotation::Link,
    ),
    Expanded {
        owner: Principal,
        req: Request,
        now: u64,
        checked: Option<Checked>,
        funding: Option<Funding>,
    },
    // Tag 16 is append-only. Earlier one- and two-deployment records keep
    // their original payloads and private journal meaning.
    RecordTrailUpgrade(
        Authority,
        rotation::RequestPin,
        rotation::Evidence,
        rotation::Link,
        rotation::Hop,
    ),
    Exit(Principal, ExitTerms, u64),
    ExitReply(Principal, u32, bool, u64, u64),
    // Tag 19. Intermediates are stored newest first, in the order
    // received from the bounded history walk.
    RecordSeriesUpgrade(
        Authority,
        rotation::RequestPin,
        rotation::Evidence,
        rotation::Link,
        [rotation::Hop; 2],
    ),
    // Tag 20 adds one more intermediate without widening tag 19.
    RecordChainUpgrade(
        Authority,
        rotation::RequestPin,
        rotation::Evidence,
        rotation::Link,
        [rotation::Hop; 3],
    ),
}

pub fn valid(p: Principal) -> bool {
    p != Principal::anonymous() && p != Principal::management_canister()
}

pub fn spacing(tier: u32) -> Option<i32> {
    match tier {
        500 => Some(10),
        3000 => Some(60),
        10000 => Some(200),
        _ => None,
    }
}

pub fn canonical(a: Principal, b: Principal, tier: u32) -> Option<Pair> {
    if a == b || !valid(a) || !valid(b) {
        return None;
    }
    spacing(tier)?;
    Some(if a.to_text() < b.to_text() {
        Pair { a, b, tier }
    } else {
        Pair { a: b, b: a, tier }
    })
}

fn price_in_range([lo, mid, hi]: [u64; 3]) -> bool {
    let v = [hi, mid, lo];
    ([0, 0, 4_295_128_739]..[0xfffd8963, 0xefd1fc6a50648849, 0x5d951d5263988d26]).contains(&v)
}

impl Controls {
    fn empty() -> Self {
        Self {
            roles: Roles::default(),
            batches: [Batch::default(); 16],
            spends: [Spend::default(); 16],
            release: Release::default(),
            jobs: [Job::default(); POOLS],
            weights: [0; POOLS],
            ledger: Principal::anonymous(),
            governance: Principal::anonymous(),
            operator: Principal::anonymous(),
            enabled: false,
            ready: false,
            hash: [0; 32],
            price: 0,
            fee: 0,
            changes: 0,
            pools: [Pool::default(); POOLS],
            tokens: [Token::default(); TOKENS],
        }
    }
    fn token(&self, ledger: Principal) -> Verdict<u64> {
        self.tokens
            .iter()
            .find(|t| t.ledger == ledger && t.enabled)
            .map(|t| t.fee)
            .ok_or(DISABLED)
    }
    fn by_creation(&self, creation: u64) -> Option<Pool> {
        self.pools
            .iter()
            .find(|p| p.creation == creation && creation != 0)
            .copied()
    }
    fn current(&self, key: Pair) -> Option<Pool> {
        self.pools
            .iter()
            .find(|p| matches!(p.phase, ACTIVATING | ACTIVE | RETIRING) && p.pair == key)
            .copied()
    }
    fn find(&self, key: Pair) -> Option<Pool> {
        self.current(key).or_else(|| {
            self.pools
                .iter()
                .filter(|p| p.phase == RETIRED && p.pair == key)
                .max_by_key(|p| p.creation)
                .copied()
        })
    }
    fn verify(&self, id: Principal, checked: Checked) -> Verdict<()> {
        if checked.id != id
            || checked.hash == [0; 32]
            || self.hash != checked.hash
            || self.governance != checked.governance
        {
            return Err(DISABLED);
        }
        Ok(())
    }
    fn govern(&mut self, auth: Authority, action: Admin) -> Verdict<()> {
        if !valid(auth.caller) {
            return Err(UNAUTHORIZED);
        }
        let governor = auth.controller || auth.caller == self.governance;
        if !governor && auth.caller != self.operator && !self.roles.admins.contains(&auth.caller) {
            return Err(UNAUTHORIZED);
        }
        if self.changes == 0 && !matches!(action, Admin::Configure { .. }) {
            return Err(DISABLED);
        }
        if !matches!(action, Admin::Retire(_)) {
            if self.changes >= EDITS {
                return Err(BUSY);
            }
            self.changes += 1;
        }
        match action {
            Admin::Configure {
                ledger,
                fee,
                price,
                governance,
            } => {
                if !auth.controller
                    || self.changes != 1
                    || !valid(ledger)
                    || price == 0
                    || price > 1_000_000_000_000
                    || fee > 1_000_000_000
                    || !valid(governance)
                {
                    return Err(INVALID);
                }
                self.ledger = ledger;
                self.fee = fee;
                self.price = price;
                self.governance = governance;
            }
            Admin::Fee {
                ledger,
                revision,
                fee,
            } => {
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                if self.ledger != ledger || revision.checked_add(1) != Some(self.changes) {
                    return Err(CONFLICT);
                }
                if fee > 1_000_000_000 {
                    return Err(INVALID);
                }
                if fee == self.fee {
                    return Err(REPLAY);
                }
                self.fee = fee;
                // The manager's ledger can also be one of the pool tokens.
                // Keep the accepted fees on all previously admitted rows.
                if let Some(t) = self.tokens.iter_mut().find(|t| t.ledger == ledger) {
                    t.fee = fee;
                }
            }
            Admin::Staff(roles) => {
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                self.validate_staff(roles)?;
                self.roles = roles;
            }
            Admin::Policy {
                price,
                enabled,
                ready,
                operator,
            } => {
                if !governor && (operator != self.operator || price != self.price) {
                    return Err(UNAUTHORIZED);
                }
                if price == 0
                    || price > 1_000_000_000_000
                    || operator == Principal::management_canister()
                    || (valid(operator)
                        && (self.roles.admins.contains(&operator)
                            || self.roles.validators.contains(&operator)))
                {
                    return Err(INVALID);
                }
                self.enabled = enabled;
                self.ready = ready;
                self.operator = operator;
                self.price = price;
            }
            Admin::Token {
                ledger,
                fee,
                enabled,
            } => {
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                if !valid(ledger)
                    || fee > 1_000_000_000
                    || self.pools.iter().any(|p| p.id == ledger)
                    || self.jobs.iter().any(|j| j.target == ledger)
                {
                    return Err(INVALID);
                }
                let slot = self
                    .tokens
                    .iter()
                    .position(|t| t.ledger == ledger)
                    .or_else(|| self.tokens.iter().position(|t| !valid(t.ledger)))
                    .ok_or(BUSY)?;
                self.tokens[slot] = Token {
                    ledger,
                    fee,
                    enabled,
                };
            }
            Admin::Approve(hash) => {
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                if hash == [0; 32] {
                    return Err(INVALID);
                }
                self.hash = hash;
            }
            Admin::Remove(id) => {
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                let slot = self
                    .pools
                    .iter_mut()
                    .find(|p| p.id == id && p.phase == FREE)
                    .ok_or(MISSING)?;
                *slot = Pool::default();
            }
            Admin::Queue(checked) => {
                let id = checked.id;
                self.verify(id, checked)?;
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                if !valid(id)
                    || id == self.ledger
                    || self.tokens.iter().any(|t| t.ledger == id)
                    || self.pools.iter().any(|p| p.id == id)
                    || self
                        .jobs
                        .iter()
                        .any(|j| j.target == id && j.phase != provision::QUEUED)
                    || (self.jobs.iter().any(|j| matches!(j.phase, 1..=4))
                        && self.pools.iter().filter(|p| p.phase == 0).count() <= 1)
                {
                    return Err(INVALID);
                }
                let index = self.pools.iter().position(|p| p.phase == 0).ok_or(BUSY)?;
                self.weights[index] = 0;
                self.pools[index] = Pool {
                    id,
                    phase: FREE,
                    hash: checked.hash,
                    ..Pool::default()
                };
            }
            Admin::Retire(creation) => {
                if !governor {
                    return Err(UNAUTHORIZED);
                }
                if self.locked(creation) {
                    return Err(BUSY);
                }
                let slot = self
                    .pools
                    .iter_mut()
                    .find(|p| p.creation == creation && creation != 0)
                    .ok_or(MISSING)?;
                if slot.phase != ACTIVE {
                    return Err(USED);
                }
                slot.phase = RETIRING;
            }
        }
        Ok(())
    }
}
impl Data {
    fn submit(
        &self,
        owner: Principal,
        req: Request,
        now: u64,
        checked: Option<Checked>,
        funding: Option<Funding>,
        legacy: bool,
    ) -> Verdict<Change> {
        let (idx, mut user, n) = self.check_for(owner, req, now, legacy)?;
        let mut linked = None;
        let mut pool_update = None;
        let mut row = Row {
            owner,
            req,
            ticket: n as u64 + 1,
            state: PENDING,
            timestamp: now,
            ..Row::default()
        };
        match req.kind {
            STAGE | PULL => {
                let f = funding.ok_or(DISABLED)?;
                if f.owner != owner
                    || f.ledger != self.ledger
                    || f.route != req.kind
                    || f.high != user.high
                    || f.fee != self.fee
                {
                    return Err(CONFLICT);
                }
                let gross = if req.kind == PULL {
                    req.amount.checked_add(req.fee).ok_or(INVALID)?
                } else {
                    req.amount
                };
                if f.balance < gross
                    || (req.kind == PULL
                        && (f.allowance < gross || f.expires.is_some_and(|t| t <= now)))
                {
                    return Err(INSUFFICIENT);
                }
            }
            WITHDRAW => {
                user.free = user.free.checked_sub(req.amount).ok_or(INSUFFICIENT)?;
            }
            ISSUE => {
                if !self.enabled {
                    return Err(DISABLED);
                }
                if req.amount != self.price
                    || canonical(req.pair.a, req.pair.b, req.pair.tier) != Some(req.pair)
                {
                    return Err(INVALID);
                }
                self.token(req.pair.a)?;
                self.token(req.pair.b)?;
                if self.current(req.pair).is_some() || self.linked_right(owner, req.pair) {
                    return Err(USED);
                }
                if self.rights.len()
                    >= if legacy {
                        memory::v1::MAX_RIGHTS
                    } else {
                        MAX_RIGHTS
                    }
                {
                    return Err(BUSY);
                }
                user.free = user.free.checked_sub(req.amount).ok_or(INSUFFICIENT)?;
                row.state = READY;
            }
            RETURN | CREATE => {
                let code = self
                    .item(req.link)
                    .filter(|r| r.owner == owner && r.req.kind == ISSUE)
                    .ok_or(MISSING)?;
                if code.state != READY {
                    return Err(USED);
                }
                if req.kind == RETURN {
                    linked = Some(Row {
                        state: RETURNED,
                        ..code
                    });
                    user.free = user.free.checked_add(code.req.amount).ok_or(INVALID)?;
                    row.state = DONE;
                } else {
                    if !(self.enabled && self.ready) {
                        return Err(DISABLED);
                    }
                    if !price_in_range(req.sqrt) {
                        return Err(INVALID);
                    }
                    let pair = code.req.pair;
                    row.fees = [self.token(pair.a)?, self.token(pair.b)?];
                    if let Some(pool) = self.current(pair) {
                        if pool.phase != ACTIVE {
                            return Err(BUSY);
                        }
                        row.pool = pool.id;
                        row.state = EXISTS;
                        row.creation = pool.creation;
                    } else {
                        let i = self.next_pool().ok_or_else(|| {
                            if self.pools.iter().any(|p| p.phase == FREE) {
                                DISABLED
                            } else {
                                BUSY
                            }
                        })?;
                        self.verify(self.pools[i].id, checked.ok_or(DISABLED)?)?;
                        row.slot = i as u8;
                        row.pool = self.pools[i].id;
                        row.creation = row.ticket;
                        linked = Some(Row {
                            state: HELD,
                            ..code
                        });
                        pool_update = Some((
                            i,
                            Pool {
                                id: row.pool,
                                pair,
                                creator: owner,
                                creation: row.ticket,
                                phase: ACTIVATING,
                                hash: self.hash,
                            },
                        ));
                    }
                }
            }
            _ => return Err(INVALID),
        }
        user.high = req.id;
        user.owner = owner;
        let terminal = if legacy {
            n >= memory::v1::GENERAL
        } else {
            self.terminal(owner)
        };
        Ok(Change::Wallet(Box::new(WalletUpdate {
            row,
            user: Some((idx, user)),
            linked,
            pool: pool_update,
            terminal,
        })))
    }
    fn finish(&self, ticket: u64, accepted: bool, block: u64) -> Verdict<Change> {
        let mut linked = None;
        let mut pool_update = None;
        let mut user = None;
        let r = self.item(ticket).ok_or(MISSING)?;
        if r.state != PENDING {
            return Err(USED);
        }
        match r.req.kind {
            CREATE => {
                let code = self
                    .item(r.req.link)
                    .filter(|c| c.owner == r.owner && c.state == HELD)
                    .ok_or(MISSING)?;
                let mut pool = self.pools[r.slot as usize];
                if pool.creation != ticket
                    || pool.phase != ACTIVATING
                    || pool.creator != r.owner
                    || pool.id != r.pool
                    || pool.pair != code.req.pair
                {
                    return Err(CONFLICT);
                }
                if accepted {
                    linked = Some(Row {
                        state: SPENT,
                        ..code
                    });
                    pool.phase = ACTIVE;
                } else {
                    linked = Some(Row {
                        state: READY,
                        ..code
                    });
                    pool = Pool {
                        id: pool.id,
                        phase: FREE,
                        hash: pool.hash,
                        ..Pool::default()
                    };
                }
                pool_update = Some((r.slot as usize, pool));
            }
            STAGE | PULL | WITHDRAW => {
                if accepted && self.block_seen(block) {
                    return Err(CONFLICT);
                }
                let amount = match (r.req.kind, accepted) {
                    (STAGE, true) => r.req.amount - r.req.fee,
                    (PULL, true) | (WITHDRAW, false) => r.req.amount,
                    _ => 0,
                };
                let idx = self.account(r.owner).ok_or(MISSING)?;
                let mut u = self.users[idx];
                u.free = u.free.checked_add(amount).ok_or(INVALID)?;
                if !accepted && matches!(r.req.kind, STAGE | PULL) && !self.summary(r.owner).funded
                {
                    if u.free != 0 {
                        return Err(CONFLICT);
                    }
                    u = Account::default();
                }
                user = Some((idx, u));
            }
            _ => return Err(INVALID),
        }
        let row = Row {
            state: if accepted { DONE } else { REFUSED },
            block,
            ..r
        };
        Ok(Change::Wallet(Box::new(WalletUpdate {
            row,
            user,
            linked,
            pool: pool_update,
            terminal: false,
        })))
    }
}
impl Controls {
    fn transition(&mut self, action: Action) -> Verdict<()> {
        match action {
            Action::BatchStart(auth, p) => self.start_batch(auth, p),
            Action::BatchObserved {
                auth,
                id,
                step,
                checked,
                index,
                digest,
            } => self.batch_observed(auth, id, step, checked, index, digest),
            Action::BatchSend(auth, id, i, checked, version, floor) => {
                self.batch_send(auth, id, i, checked, version, floor)
            }
            Action::BatchSkip(id) => self.batch_skip(id),
            Action::BatchReply(id, i, ok) => self.batch_reply(id, i, ok),
            Action::Provision(auth, step) => self.provision(auth, step),
            Action::Provisioned(event) => self.provisioned(event),
            Action::Govern(auth, admin) => self.govern(auth, admin),
            Action::RecordUpgrade(..)
            | Action::RecordLinkedUpgrade(..)
            | Action::RecordTrailUpgrade(..)
            | Action::RecordSeriesUpgrade(..)
            | Action::RecordChainUpgrade(..)
            | Action::Treasury(..)
            | Action::TreasuryReply(..)
            | Action::Finish { .. }
            | Action::Submit { .. }
            | Action::Exit(..)
            | Action::ExitReply(..)
            | Action::Expanded { .. } => Err(INVALID),
            Action::Retired { creation, accepted } => {
                let p = self
                    .pools
                    .iter_mut()
                    .find(|p| p.creation == creation && creation != 0 && p.phase == RETIRING)
                    .ok_or(MISSING)?;
                if accepted {
                    p.phase = RETIRED;
                    self.recovered_retirement(creation);
                } else {
                    // A refused fence may be re-requested. Count each failure
                    // against the same finite budget as admin operations.
                    if self.changes >= EDITS {
                        return Err(BUSY);
                    }
                    self.changes += 1;
                    p.phase = ACTIVE;
                }
                Ok(())
            }
        }
    }
}

fn decide(d: &Data, e: &Action) -> Verdict<Change> {
    match *e {
        Action::Submit {
            owner,
            req,
            now,
            checked,
            funding,
        }
        | Action::Expanded {
            owner,
            req,
            now,
            checked,
            funding,
        } => d.submit(
            owner,
            req,
            now,
            checked,
            funding,
            matches!(e, Action::Submit { .. }),
        ),
        Action::Finish {
            ticket,
            accepted,
            block,
        } => d.finish(ticket, accepted, block),
        Action::RecordUpgrade(auth, req, ev) => {
            let (i, hash) = d.record_upgrade(auth, req, ev, None)?;
            Ok(Change::Digest(i, hash))
        }
        Action::RecordLinkedUpgrade(auth, req, ev, link) => {
            let (i, hash) = d.record_upgrade(auth, req, ev, Some((link, &[])))?;
            Ok(Change::Digest(i, hash))
        }
        Action::RecordTrailUpgrade(auth, req, ev, link, hop) => {
            let (i, hash) = d.record_upgrade(auth, req, ev, Some((link, &[hop])))?;
            Ok(Change::Digest(i, hash))
        }
        Action::RecordSeriesUpgrade(auth, req, ev, link, hops) => {
            let (i, hash) = d.record_upgrade(auth, req, ev, Some((link, &hops)))?;
            Ok(Change::Digest(i, hash))
        }
        Action::RecordChainUpgrade(auth, req, ev, link, hops) => {
            let (i, hash) = d.record_upgrade(auth, req, ev, Some((link, &hops)))?;
            Ok(Change::Digest(i, hash))
        }
        Action::Exit(caller, terms, now) => d.start_exit(caller, terms, now).map(Change::Exit),
        Action::ExitReply(owner, seq, accepted, block, now) => d
            .finish_exit(owner, seq, accepted, block, now)
            .map(Change::Exit),
        Action::Treasury(owner, s) => d.spend(owner, s),
        Action::TreasuryReply(id, ok, block) => d.settle_spend(id, ok, block),
        _ => {
            let mut next = Box::new(d.controls);
            next.transition(*e)?;
            Ok(Change::Control(next))
        }
    }
}

impl Row {
    pub fn transfer(self, pool: Principal, ledger: Principal) -> ledger::Transfer {
        let mut memo = [0; 24];
        memo[..8].copy_from_slice(b"rsxreg01");
        memo[8..16].copy_from_slice(&self.ticket.to_be_bytes());
        memo[16..24].copy_from_slice(&self.req.id.to_be_bytes());
        ledger::Transfer {
            ledger,
            pool,
            owner: self.owner,
            kind: self.req.kind - 1,
            subaccount: None,
            amount: if self.req.kind == PULL {
                self.req.amount
            } else {
                self.req.amount - self.req.fee
            },
            fee: self.req.fee,
            memo,
            created_at: self.timestamp,
        }
    }
}

impl<A: Access> View<'_, A> {
    pub fn metadata(&self) -> Result<crate::Config> {
        let d = self.memory.read()?;
        Ok(crate::Config {
            ledger: d.ledger,
            governance: d.governance,
            operator: d.operator,
            fee: d.fee,
            price: d.price,
            enabled: d.enabled,
            ready: d.ready,
            hash: d.hash.to_vec(),
            available: d
                .pools
                .iter()
                .filter(|p| p.phase == FREE && p.hash == d.hash)
                .count() as u8,
            changes: d.changes,
            admissions: d.count,
        })
    }
    pub fn candidate(&self, owner: Principal, req: Request, now: u64) -> Result<Option<Principal>> {
        let d = self.memory.read()?;
        let Some(code) = d.item(req.link) else {
            return Ok(None);
        };
        if !d.enabled
            || !d.ready
            || req.id == 0
            || req.expires <= now
            || code.owner != owner
            || code.state != READY
            || !price_in_range(req.sqrt)
            || d.request(owner, req.id).is_some()
            || d.current(code.req.pair).is_some()
        {
            return Ok(None);
        }
        Ok(d.next_pool().map(|i| d.pools[i].id))
    }
    pub fn token_fee(&self, ledger: Principal) -> Result<Option<u64>> {
        Ok(self.memory.read()?.token(ledger).ok())
    }
    pub fn account(&self, owner: Principal) -> Result<Account> {
        let d = self.memory.read()?;
        Ok(d.account(owner)
            .map(|i| d.users[i])
            .unwrap_or_else(|| Account {
                owner,
                high: d.high(owner),
                free: 0,
            }))
    }
    pub fn funding_start(
        &self,
        owner: Principal,
        req: Request,
        now: u64,
    ) -> Result<Verdict<(Principal, u64)>> {
        let d = self.memory.read()?;
        Ok(d.precheck(owner, req, now)
            .map(|(_, user, _)| (d.ledger, user.high)))
    }
    pub fn request(&self, owner: Principal, id: u64) -> Result<Option<Row>> {
        let d = self.memory.read()?;
        let Some(mut row) = d.request(owner, id) else {
            return Ok(None);
        };
        // A projection may display the linked issuance price and pair.
        // Leave the original command bytes untouched for replay checks.
        if matches!(row.req.kind, CREATE | RETURN) {
            let code = d.item(row.req.link).expect("retained issuance");
            row.req.pair = code.req.pair;
            row.req.amount = code.req.amount;
        }
        Ok(Some(row))
    }
    pub fn replay(&self, owner: Principal, req: Request) -> Result<u8> {
        Ok(match self.memory.read()?.request(owner, req.id) {
            Some(row) if row.req == req => REPLAY,
            Some(_) => CONFLICT,
            None => BUSY,
        })
    }
    pub fn ids(&self, owner: Principal, after: u64, limit: u8) -> Result<Vec<u64>> {
        use std::ops::Bound::{Excluded, Included};
        Ok(self
            .memory
            .read()?
            .requests
            .range((Excluded((owner, after)), Included((owner, u64::MAX))))
            .take(limit.min(32) as usize)
            .map(|(&(.., id), _)| id)
            .collect())
    }
    pub fn by_creation(&self, creation: u64) -> Result<Option<Pool>> {
        Ok(self.memory.read()?.by_creation(creation))
    }
    pub fn find(&self, key: Pair) -> Result<Option<Pool>> {
        Ok(self.memory.read()?.find(key))
    }
    pub fn pools(&self, phase: u8, after: u64, limit: u8) -> Result<Vec<crate::Entry>> {
        let d = self.memory.read()?;
        let mut rows: Vec<_> = d
            .pools
            .iter()
            .filter(|p| p.creation > after && p.phase == phase)
            .copied()
            .collect();
        rows.sort_unstable_by_key(|p| p.creation);
        Ok(rows
            .into_iter()
            .take(limit.min(32) as usize)
            .map(crate::Entry::from)
            .collect())
    }
}
impl View<'_, Scope<'_>> {
    pub fn record(
        &self,
        history: cdk_rsx_rechain::View<'_, Scope<'_>>,
        action: Action,
    ) -> Result<u8> {
        // Recheck the live-only direction guard after the final await.
        if let Action::RecordUpgrade(auth, request, _)
        | Action::RecordLinkedUpgrade(auth, request, _, _)
        | Action::RecordTrailUpgrade(auth, request, _, _, _)
        | Action::RecordSeriesUpgrade(auth, request, _, _, _)
        | Action::RecordChainUpgrade(auth, request, _, _, _) = action
            && let Err(code) = self.memory.read()?.check_live_upgrade(auth, request)
        {
            return Ok(code);
        }
        // V1 Submit is decoded on replay only. Every new admission has an
        // explicit marker, including one made before the original ceiling.
        let action = match action {
            Action::Submit {
                owner,
                req,
                now,
                checked,
                funding,
            } => Action::Expanded {
                owner,
                req,
                now,
                checked,
                funding,
            },
            Action::Expanded { .. } => return Ok(INVALID),
            other => other,
        };
        let reducer = recorded::<Journal, _>(pure(self.memory, decide, apply));
        match history.dispatch::<Journal, _>(&action, &reducer, 0, |_, _| Ok(()))? {
            Ok(_) => Ok(0),
            Err(DispatchError::App(code)) => Ok(code),
            Err(DispatchError::Rechain(_)) => Err(cdk_rsx_reactor::Error::Capacity),
        }
    }
}
