//! Return staged ICRC-1 tokens from the authenticated caller's staging
//! subaccount. No pool reserve, user credit or allowance participates.
mod discovery;
pub mod memory;
#[cfg(test)]
mod tests;

use crate::{
    ledger::{self, Outcome, Transfer},
    root,
};
use Mem::{Data, Entry, Terms, Window};
use cdk_rsx::{Principal, api, dispatch::is_paused};
use cdk_rsx_store::{Detached, Result as StoreResult, Scope};
use memory::current as Mem;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Recovery;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> StoreResult<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Data::empty())
}

// Provision each pair ledger independently of the foreign and ordinary
// admission tables. Slots are never reused across principals.
const PAIR_KEYS: usize = 65_536;
const MINUTE: u64 = 60_000_000_000;
const INVALID: u8 = 1;
const POLICY: u8 = 2;
const UNTRUSTED: u8 = 3;
const LIMIT: u8 = 4;
const STALE: u8 = 5;
const CONFLICT: u8 = 6;
const BUSY: u8 = 7;
const UNAVAILABLE: u8 = 8;

const SENT: u8 = 1;
const UNKNOWN: u8 = 2;
const PAID: u8 = 3;
const REFUSED: u8 = 4;
const DISPUTED: u8 = 5;

#[cdk_rsx::dto]
#[derive(Default)]
pub struct ForeignBalance {
    pub code: u8,
    pub balance: u64,
    pub fee: u64,
}

#[cdk_rsx::dto]
#[derive(Default)]
pub struct ForeignStatus {
    pub code: u8,
    pub state: u8,
    pub id: u64,
    pub gross: u64,
    pub fee: u64,
    pub expires: u64,
    pub block: Option<u64>,
}

fn error(code: u8) -> ForeignStatus {
    ForeignStatus {
        code,
        ..Default::default()
    }
}

#[derive(Clone, Copy)]
struct Key {
    owner: Principal,
    ledger: Principal,
    asset: Option<usize>,
}

impl Key {
    fn caller(ledger: Principal, pair: [Principal; 2], paired: bool) -> Option<Self> {
        let key = Self {
            owner: api::msg_caller(),
            ledger,
            asset: pair.iter().position(|&id| id == ledger),
        };
        (key.asset.is_some() == paired && key.valid(root::source(), pair)).then_some(key)
    }

    fn valid(self, pool: Principal, pair: [Principal; 2]) -> bool {
        // An empty principal would derive the all-zero default subaccount.
        self.owner != pool
            && !self.owner.as_slice().is_empty()
            && self.owner != Principal::anonymous()
            && self.ledger.as_slice().last() == Some(&1)
            && self.ledger != pool
            && self.asset == pair.iter().position(|&p| p == self.ledger)
            && !pair.contains(&Principal::anonymous())
    }
}

impl Entry {
    fn status(self) -> ForeignStatus {
        ForeignStatus {
            code: 0,
            state: self.state,
            id: self.terms.id,
            gross: self.terms.gross,
            fee: self.terms.fee,
            expires: self.terms.expires,
            block: (self.state == PAID).then_some(self.block),
        }
    }

    fn transfer(self, pool: Principal, index: usize) -> Transfer {
        // Preserve the exact arguments across a late ledger lookup. These slots
        // never change owners and their admitted IDs strictly increase.
        let mut memo = [0; 24];
        memo[..8].copy_from_slice(b"rsxback1");
        memo[8..16].copy_from_slice(&(index as u64).to_be_bytes());
        memo[16..].copy_from_slice(&self.terms.id.to_be_bytes());
        Transfer {
            ledger: self.ledger,
            pool,
            owner: self.owner,
            kind: 3,
            subaccount: None,
            amount: self.terms.gross - self.terms.fee,
            fee: self.terms.fee,
            memo,
            created_at: self.sent_at,
        }
    }
}

#[derive(Clone, Copy)]
struct Probe {
    key: Key,
    version: u64,
    epoch: u64,
    high: u64,
    terms: Option<Terms>,
}

impl Data {
    fn empty() -> Self {
        let none = Principal::anonymous();
        let window = Window {
            owner: none,
            start: 0,
            calls: 0,
        };
        Self {
            trusted: [none; 16],
            version: 0,
            quota: [window; 128],
            pair_quota: [window; 128],
            owners: Default::default(),
            staged: Default::default(),
            receipts: Default::default(),
            entries: [Entry {
                owner: none,
                ledger: none,
                terms: Terms::default(),
                sent_at: 0,
                state: 0,
                has_receipt: false,
                block: 0,
            }; 128],
        }
    }

    fn set_trust(&mut self, ledger: Principal, trusted: bool) -> bool {
        if self.trusted.contains(&ledger) == trusted {
            return true;
        }
        let none = Principal::anonymous();
        let old = if trusted { none } else { ledger };
        let Some(slot) = self.trusted.iter_mut().find(|p| **p == old) else {
            return false;
        };
        let Some(version) = self.version.checked_add(1) else {
            return false;
        };
        *slot = if trusted { ledger } else { none };
        self.version = version;
        true
    }

    fn authorized(&self, k: Key, version: u64) -> bool {
        k.asset.is_some() || (self.version == version && self.trusted.contains(&k.ledger))
    }

    fn take_quota(&mut self, key: Key, now: u64) -> bool {
        let owner = key.owner;
        let quota = if key.asset.is_some() {
            &mut self.pair_quota
        } else {
            &mut self.quota
        };
        // Never evict another principal's live window. Full capacity temporarily
        // denies new callers until a window expires.
        let expired = |w: &Window| w.calls == 0 || now.saturating_sub(w.start) >= MINUTE;
        let slot = quota
            .iter()
            .position(|w| w.owner == owner)
            .or_else(|| quota.iter().position(expired));
        let Some(index) = slot else {
            return false;
        };
        let w = &mut quota[index];
        if expired(w) {
            *w = Window {
                owner,
                start: now,
                calls: 0,
            };
        }
        if w.calls >= 10 {
            return false;
        }
        w.calls += 1;
        true
    }

    fn entry(&self, index: usize) -> Entry {
        if index < self.entries.len() {
            self.entries[index]
        } else {
            self.staged[index - self.entries.len()]
        }
    }

    fn save(&mut self, index: usize, entry: Entry) {
        if index < self.entries.len() {
            self.entries[index] = entry;
        } else {
            self.staged[index - self.entries.len()] = entry;
        }
    }

    fn lookup(&self, k: Key) -> Option<(usize, Entry)> {
        if let Some(asset) = k.asset {
            let i = *self.owners[asset].get(&k.owner)? as usize;
            let e = self.entry(i);
            return (e.owner == k.owner && e.ledger == k.ledger).then_some((i, e));
        }
        self.entries
            .iter()
            .copied()
            .enumerate()
            .find(|(_, e)| e.owner == k.owner && e.ledger == k.ledger && e.state != 0)
    }

    fn previous(&self, key: Key, terms: Option<Terms>) -> Option<ForeignStatus> {
        let t = terms?;
        let (_, e) = self.lookup(key)?;
        if t == e.terms {
            Some(e.status())
        } else if t.id <= e.terms.id {
            Some(error(CONFLICT))
        } else if !matches!(e.state, PAID | REFUSED) {
            Some(error(BUSY))
        } else {
            None
        }
    }

    fn probe(
        &mut self,
        key: Key,
        terms: Option<Terms>,
        epoch: u64,
        permitted: bool,
        now: u64,
    ) -> Result<Probe, ForeignStatus> {
        // Exact replays are local status reads. They survive policy changes
        // and expiry, and cannot start another ledger call.
        if let Some(saved) = self.previous(key, terms) {
            return Err(saved);
        }
        if !permitted {
            return Err(error(POLICY));
        }
        if !self.take_quota(key, now) {
            return Err(error(LIMIT));
        }
        if !self.authorized(key, self.version) {
            return Err(error(UNTRUSTED));
        }
        let high = self.lookup(key).map_or(0, |(_, e)| e.terms.id);
        if let Some(t) = terms
            && (t.id == 0 || t.gross <= t.fee || t.expires <= now || t.expires - now > 60 * MINUTE)
        {
            return Err(error(INVALID));
        }
        Ok(Probe {
            key,
            version: self.version,
            epoch,
            high,
            terms,
        })
    }

    fn current(&self, p: Probe, epoch: u64) -> bool {
        p.epoch == epoch
            && self.authorized(p.key, p.version)
            && self.lookup(p.key).map_or(0, |(_, e)| e.terms.id) == p.high
    }

    fn begin(
        &mut self,
        p: Probe,
        observed: (u64, u64),
        epoch: u64,
        now: u64,
    ) -> Result<(usize, Entry), ForeignStatus> {
        let t = p.terms.ok_or_else(|| error(INVALID))?;
        if let Some(saved) = self.previous(p.key, p.terms) {
            return Err(saved);
        }
        if !self.current(p, epoch) || t.expires <= now || observed != (t.gross, t.fee) {
            return Err(error(STALE));
        }
        let old = self.lookup(p.key);
        let row = Entry {
            owner: p.key.owner,
            ledger: p.key.ledger,
            terms: t,
            sent_at: now,
            state: SENT,
            has_receipt: old.is_some_and(|(_, e)| e.has_receipt),
            block: old.map_or(0, |(_, e)| e.block),
        };
        let index = if let Some((i, _)) = old {
            self.save(i, row);
            i
        } else if let Some(asset) = p.key.asset {
            let owners = &mut self.owners[asset];
            if owners.len() >= PAIR_KEYS {
                return Err(error(BUSY));
            }
            let i = self.entries.len() + self.staged.len();
            assert!(owners.insert(row.owner, i as u32).is_none());
            self.staged.push(row);
            i
        } else {
            let i = self
                .entries
                .iter()
                .position(|e| e.state == 0)
                .ok_or_else(|| error(BUSY))?;
            self.save(i, row);
            i
        };
        Ok((index, row))
    }

    // Reject a repeated block on this ledger. Retain the latest paid index
    // per key, including across refusals. Block zero is a valid first result.
    fn admit_receipt(&mut self, index: usize, entry: Entry, block: u64) -> bool {
        if entry.has_receipt && block <= entry.block {
            return false;
        }
        if index < self.entries.len() {
            return !self
                .entries
                .iter()
                .any(|e| e.ledger == entry.ledger && e.has_receipt && e.block == block);
        }
        let asset = self
            .owners
            .iter()
            .position(|map| map.get(&entry.owner).copied() == Some(index as u32))
            .expect("staged owner index");
        let key = |n: u64| ((asset as u128) << 64) | u128::from(n);
        if self.receipts.get(&key(block)).is_some() {
            return false;
        }
        if entry.has_receipt {
            assert_eq!(self.receipts.remove(&key(entry.block)), Some(index as u32));
        }
        assert!(self.receipts.insert(key(block), index as u32).is_none());
        true
    }

    fn finish(&mut self, index: usize, saved: Entry, result: Outcome) -> ForeignStatus {
        let entry = self.entry(index);
        if entry.terms != saved.terms
            || entry.owner != saved.owner
            || entry.ledger != saved.ledger
            || entry.sent_at != saved.sent_at
        {
            return error(STALE);
        }
        // An early verified receipt wins over an unreadable or delayed callback.
        if !matches!(entry.state, SENT | UNKNOWN) {
            return entry.status();
        }
        let mut next = entry;
        next.state = match result {
            Outcome::Paid(block) => {
                if !self.admit_receipt(index, entry, block) {
                    DISPUTED
                } else {
                    next.has_receipt = true;
                    next.block = block;
                    PAID
                }
            }
            Outcome::Unknown => UNKNOWN,
            Outcome::Refused | Outcome::FeeChanged => REFUSED,
        };
        self.save(index, next);
        next.status()
    }
}

#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn trust_foreign(ledger: Principal, trusted: bool) -> bool {
    root::with(|app| {
        let (pair, ..) = app.book().config()?;
        if is_paused()
            || ledger.as_slice().last() != Some(&1)
            || ledger == root::source()
            || pair.contains(&ledger)
            || pair.contains(&Principal::anonymous())
        {
            return Ok(false);
        }
        let service = app.recovery();
        Ok(service.memory.write()?.set_trust(ledger, trusted))
    })
}

// The caller commits both amount and fee. Consolidate only that caller's
// entire staged balance as of the fresh read, never whatever happens to be
// available later. A new top-up after the read stays staged.
fn prepare(ledger: Principal, terms: Option<Terms>, paired: bool) -> Result<Probe, ForeignStatus> {
    if is_paused() {
        return Err(error(POLICY));
    }
    root::with(|app| {
        let Some(key) = Key::caller(ledger, app.book().config()?.0, paired) else {
            return Ok(Err(error(INVALID)));
        };
        let permitted = if paired {
            app.book().can_return_stage(key.owner)?
        } else {
            // Returning the owner's staging balance is an exit even when
            // deposits have closed. The separate ledger trust check remains.
            app.book().permitted(key.owner, true)?
        };
        Ok(app.recovery().memory.write()?.probe(
            key,
            terms,
            app.book().epoch()?,
            permitted,
            api::time(),
        ))
    })
}

#[cdk_rsx::update]
async fn mistransfer_balance(ledger: Principal) -> ForeignBalance {
    balance(ledger, false).await
}

#[cdk_rsx::update]
async fn staged_return_balance(ledger: Principal) -> ForeignBalance {
    balance(ledger, true).await
}

async fn balance(ledger: Principal, paired: bool) -> ForeignBalance {
    let unavailable = |code| ForeignBalance {
        code,
        ..Default::default()
    };
    let p = match prepare(ledger, None, paired) {
        Ok(p) => p,
        Err(status) => return unavailable(status.code),
    };
    let Some((balance, fee)) = ledger::staged_balance(ledger, p.key.owner).await else {
        return unavailable(UNAVAILABLE);
    };
    let valid = root::read(|app| {
        let permitted = if paired {
            app.book().can_return_stage(p.key.owner)?
        } else {
            app.book().permitted(p.key.owner, true)?
        };
        Ok(!is_paused()
            && permitted
            && app
                .recovery()
                .memory
                .read()?
                .current(p, app.book().epoch()?))
    });
    if !valid {
        return unavailable(STALE);
    }
    ForeignBalance {
        code: 0,
        balance,
        fee,
    }
}

#[cdk_rsx::update]
async fn withdraw_mistransfer(
    ledger: Principal,
    id: u64,
    gross: u64,
    fee: u64,
    expires: u64,
) -> ForeignStatus {
    withdraw(
        ledger,
        Terms {
            id,
            gross,
            fee,
            expires,
        },
        false,
    )
    .await
}

#[cdk_rsx::update]
async fn return_staged(
    ledger: Principal,
    id: u64,
    gross: u64,
    fee: u64,
    expires: u64,
) -> ForeignStatus {
    withdraw(
        ledger,
        Terms {
            id,
            gross,
            fee,
            expires,
        },
        true,
    )
    .await
}

async fn withdraw(ledger: Principal, terms: Terms, paired: bool) -> ForeignStatus {
    let p = match prepare(ledger, Some(terms), paired) {
        Ok(p) => p,
        Err(status) => return status,
    };
    let Some(observed) = ledger::staged_balance(ledger, p.key.owner).await else {
        return error(UNAVAILABLE);
    };
    let admission = root::with(|app| {
        let permitted = if paired {
            app.book().can_return_stage(p.key.owner)?
        } else {
            app.book().permitted(p.key.owner, true)?
        };
        // This turn both records SENT and dispatches the call. A pause
        // during the two ledger reads must not create an orphaned SENT row.
        if is_paused() || !permitted {
            return Ok(Err(error(POLICY)));
        }
        Ok(app
            .recovery()
            .memory
            .write()?
            .begin(p, observed, app.book().epoch()?, api::time()))
    });
    let (index, entry) = match admission {
        Ok(row) => row,
        Err(status) => return status,
    };
    let outcome = ledger::send(entry.transfer(root::source(), index)).await;
    // A transfer already issued still needs its callback recorded in a pause.
    root::with(|app| Ok(app.recovery().memory.write()?.finish(index, entry, outcome)))
}

#[cdk_rsx::query]
fn mistransfer_status(ledger: Principal) -> ForeignStatus {
    status(ledger, false)
}

#[cdk_rsx::query]
fn staged_return_status(ledger: Principal) -> ForeignStatus {
    status(ledger, true)
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    pub(crate) fn pending_return(
        &self,
        owner: Principal,
        ledger: Principal,
        asset: usize,
    ) -> StoreResult<bool> {
        let key = Key {
            owner,
            ledger,
            asset: Some(asset),
        };
        Ok(self
            .memory
            .read()?
            .lookup(key)
            .is_some_and(|(_, e)| matches!(e.state, SENT | UNKNOWN | DISPUTED)))
    }

    pub(crate) fn occupancy(&self) -> StoreResult<(u32, u32, [u32; 2], u32)> {
        let state = self.memory.read()?;
        Ok((
            state.entries.iter().filter(|e| e.state != 0).count() as u32,
            state.entries.len() as u32,
            [state.owners[0].len() as u32, state.owners[1].len() as u32],
            PAIR_KEYS as u32,
        ))
    }
}

#[cdk_rsx::dto]
pub struct RecoveryItem {
    pub owner: Principal,
    pub ledger: Principal,
    pub paired: bool,
    pub sent_at: u64,
    pub status: ForeignStatus,
}

#[cdk_rsx::dto]
pub struct RecoveryPage {
    pub version: u64,
    pub next: Option<u32>,
    pub open: Vec<RecoveryItem>,
}

// Bounded inspection of the independent recovery store. Page by physical
// index, including empty slots, so a quiet page never hides later records.
// Restart the scan on version drift. This does not certify retirement.
#[cdk_rsx::query(guard=cdk_rsx::guards::controller)]
fn recovery_obligations(offset: u32) -> RecoveryPage {
    root::read(|app| {
        let recovery = app.recovery();
        let d = recovery.memory.read()?;
        let limit = d.entries.len() + d.staged.len();
        let start = (offset as usize).min(limit);
        let end = (start + 32).min(limit);
        let open = (start..end)
            .filter_map(|index| {
                let item = d.entry(index);
                matches!(item.state, SENT | UNKNOWN | DISPUTED).then(|| RecoveryItem {
                    owner: item.owner,
                    ledger: item.ledger,
                    paired: index >= d.entries.len(),
                    sent_at: item.sent_at,
                    status: item.status(),
                })
            })
            .collect();
        Ok(RecoveryPage {
            version: api::canister_version(),
            next: (end < limit).then_some(end as u32),
            open,
        })
    })
}

pub(crate) fn trusted(ledger: Principal) -> bool {
    ledger != Principal::anonymous()
        && root::read(|app| Ok(app.recovery().memory.read()?.trusted.contains(&ledger)))
}

pub(crate) fn status(ledger: Principal, paired: bool) -> ForeignStatus {
    root::read(|app| {
        let Some(key) = Key::caller(ledger, app.book().config()?.0, paired) else {
            return Ok(error(INVALID));
        };
        Ok(app
            .recovery()
            .memory
            .read()?
            .lookup(key)
            .map_or_else(ForeignStatus::default, |(_, e)| e.status()))
    })
}

#[cdk_rsx::update]
async fn reconcile_mistransfer(ledger: Principal, id: u64) -> bool {
    evidence(ledger, id, false, None, true).await
}

#[cdk_rsx::update]
async fn reconcile_mistransfer_at(ledger: Principal, id: u64, block: u64) -> bool {
    evidence(ledger, id, false, Some(block), true).await
}

#[cdk_rsx::update]
async fn reconcile_staged_return_at(ledger: Principal, id: u64, block: u64) -> bool {
    evidence(ledger, id, true, Some(block), true).await
}

#[cdk_rsx::update]
async fn verify_mistransfer_receipt(ledger: Principal, id: u64, block: u64) -> bool {
    evidence(ledger, id, false, Some(block), false).await
}

// The caller supplies only an index hint. No client chooses a source account,
// archive or verdict. Evidence can resolve an in-flight call and never sends.
async fn evidence(
    ledger: Principal,
    id: u64,
    paired: bool,
    hint: Option<u64>,
    settle: bool,
) -> bool {
    if is_paused() {
        return false;
    }
    let Some((key, index, entry, version)) = root::with(|app| {
        let Some(key) = Key::caller(ledger, app.book().config()?.0, paired) else {
            return Ok(None);
        };
        let service = app.recovery();
        let mut state = service.memory.write()?;
        let Some((i, e)) = state.lookup(key) else {
            return Ok(None);
        };
        let eligible = if settle {
            matches!(e.state, SENT | UNKNOWN)
        } else {
            e.state == PAID && Some(e.block) == hint
        };
        if e.terms.id != id
            || !eligible
            || !state.authorized(key, state.version)
            || !state.take_quota(key, api::time())
        {
            return Ok(None);
        }
        Ok(Some((key, i, e, state.version)))
    }) else {
        return false;
    };
    let t = entry.transfer(root::source(), index);
    let result = match hint {
        Some(block) => ledger::reconcile_at(t, block).await,
        None => ledger::reconcile(t).await,
    };
    let Some(block) = result else {
        return false;
    };
    root::with(|app| {
        let service = app.recovery();
        let mut state = service.memory.write()?;
        if is_paused() || !state.authorized(key, version) || state.entry(index) != entry {
            return Ok(false);
        }
        if !settle {
            return Ok(entry.block == block);
        }
        let status = state.finish(index, entry, Outcome::Paid(block));
        Ok(status.state == PAID && status.block == Some(block))
    })
}
