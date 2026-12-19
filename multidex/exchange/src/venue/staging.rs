//! Pure projections. Never consult a clock, feed, timer or ledger on replay.
//! An active reservation and its terminal receipt have a single private key.
use super::{Action, Data, Mem, engine, stage_api::StageReceipt, stall};
use crate::state::{ASSETS, SEATS, SECOND};
use Mem::{OpenStage, Stage};
use cdk_rsx::Principal;
use stall::{EXTENDED, STALL};

mod replace;
pub(super) use replace::replace;

const HELD: u8 = 1;
const CANCEL: u8 = 4;
const EXPIRY: u8 = 5;
const DISCONNECT: u8 = 6;
const PAUSE: u8 = 7;
const RESET: u8 = 8;
const UNREPRESENTABLE: u8 = 9;
// v8 uses 1..=9 for FOK. A disjoint range preserves the policy even
// after cancellation, compaction and replays of a pre-upgrade journal.
pub(super) const LIMIT_POLICY: u8 = 16;
const LIMIT_HELD: u8 = LIMIT_POLICY + HELD;
pub(crate) const LIMIT_RELEASED: u8 = LIMIT_POLICY + 2;

impl Mem::Data {
    pub(super) fn active(&self) -> &[OpenStage] {
        &self.pending[..self.stage_count as usize]
    }
    pub(super) fn staged(&self, who: Principal, key: u64) -> Option<Stage> {
        if self.stage_head == 0 {
            return None;
        }
        let owner = self.economy.seat(who)?;
        self.stages.get(&(owner, key)).copied()
    }
    pub(super) fn deadline(&self) -> Option<u64> {
        self.active().iter().map(|x| x.deadline_ns).min()
    }
}

impl Stage {
    pub(super) fn waiting(&self) -> bool {
        matches!(self.status & !EXTENDED, HELD | LIMIT_HELD)
    }

    pub(super) fn limit(&self) -> bool {
        self.status & LIMIT_POLICY != 0
    }

    fn open(&self) -> OpenStage {
        OpenStage {
            owner: self.owner,
            asset: self.asset,
            key: self.key,
            epoch: self.epoch,
            created_ns: self.created_ns,
            deadline_ns: self.deadline_ns,
        }
    }

    fn input(&self) -> usize {
        if self.side == 0 {
            0
        } else {
            self.asset as usize
        }
    }

    fn matches_request(&self, a: &Action) -> bool {
        (
            self.asset,
            self.side,
            self.amount,
            self.price,
            self.epoch,
            self.deadline_ns,
        ) == (a.asset, a.side, a.amount, a.price, a.index, a.extra)
    }

    fn release(&mut self, next: &mut Data, status: u8, when: u64) -> Result<(), u8> {
        if !self.waiting() || when < self.created_ns {
            return Err(251);
        }
        let wallet = next.user_mut(self.owner);
        let i = self.input();
        wallet.held[i] = wallet.held[i].checked_sub(self.reserved).ok_or(251u8)?;
        wallet.free[i] = wallet.free[i].checked_add(self.reserved).ok_or(251u8)?;
        self.final_ns = when;
        self.status = (self.status & (LIMIT_POLICY | EXTENDED)) | status;
        Ok(())
    }
}

/// All terminal notices are retained. The bounded live prefix has no holes.
pub(super) fn apply(d: &mut Mem::Data, changes: Vec<Stage>) {
    if changes.is_empty() {
        return;
    }
    // A replacement may start at capacity. Retire and compact first so
    // even the transient projection fits, without borrowing a peer's slot.
    let mut removed = 0usize;
    for &s in changes.iter().filter(|s| !s.waiting()) {
        let key = (s.owner, s.key);
        let previous = d.stages.insert(key, s).expect("missing stage");
        assert!(
            previous.waiting() && (s.status ^ previous.status) & (LIMIT_POLICY | EXTENDED) == 0
        );
        d.waiting_limits = d.waiting_limits.checked_sub(u8::from(s.limit())).unwrap();
        removed += 1;
    }
    if removed > 0 {
        let mut kept = 0;
        let old = d.stage_count as usize;
        for i in 0..old {
            let row = d.pending[i];
            if d.stages[&(row.owner, row.key)].waiting() {
                d.pending[kept] = row;
                kept += 1;
            }
        }
        assert_eq!(kept + removed, old);
        d.pending[kept..old].fill(OpenStage::default());
        d.stage_count = kept as u8;
    }
    for s in changes.into_iter().filter(Stage::waiting) {
        let i = d.stage_count as usize;
        d.pending[i] = s.open();
        d.stage_count += 1;
        d.waiting_limits += u8::from(s.limit());
        d.stage_head = s.sequence;
        d.stage_totals[s.owner as usize - 1] = s.ordinal;
        assert!(d.stage_keys.insert((s.owner, s.ordinal), s.key).is_none());
        assert!(d.stages.insert((s.owner, s.key), s).is_none());
    }
}

pub(super) fn collision(d: &Mem::Data, a: &Action) -> Result<(), u8> {
    if d.stage_head != 0
        && matches!(a.op, 3 | 4 | 9..=14 | 16 | 18 | 27 | 28)
        && (d.staged(a.who, a.key).is_some()
            || matches!(a.op, 18 | 28) && d.staged(a.who, a.index).is_some())
    {
        return Err(10);
    }
    Ok(())
}

pub(super) struct Effect {
    pub next: Box<Data>,
    pub changes: Vec<Stage>,
    pub compact: bool,
    pub first: usize,
}

fn revised(d: &Data) -> Result<Box<Data>, u8> {
    let mut next = Box::new(*d);
    next.revision = next.revision.checked_add(1).ok_or(7u8)?;
    Ok(next)
}

fn park(d: &Mem::Data, a: &Action) -> Result<Effect, u8> {
    let base = &d.economy;
    if !engine::personal(a.who) {
        return Err(1);
    }
    if a.key == 0 || a.when == 0 || a.profile != crate::state::PROFILE {
        return Err(5);
    }
    let owner = base.seat(a.who).ok_or(4u8)?;
    let policy = match a.op {
        29 => 0,
        33 => LIMIT_POLICY,
        34 => EXTENDED,
        35 => LIMIT_POLICY | EXTENDED,
        _ => return Err(5),
    };
    if let Some(s) = d.staged(a.who, a.key) {
        return Err(
            if s.matches_request(a) && s.status & (LIMIT_POLICY | EXTENDED) == policy {
                engine::REPLAY
            } else {
                10
            },
        );
    }
    if base.transfer(a.who, a.key).is_some()
        || crate::spot::used(base, owner, a.key)
        || d.archive.closed(base, a.who, a.key).is_some()
    {
        return Err(10);
    }
    let stage = proposal(d, base, a, owner, policy, d.active().len())?;
    let mut next = revised(base)?;
    reserve(&mut next, &stage)?;
    Ok(Effect {
        next,
        changes: vec![stage],
        compact: false,
        first: base.head_order() as usize,
    })
}

fn proposal(
    d: &Mem::Data,
    base: &Data,
    a: &Action,
    owner: u8,
    policy: u8,
    waiting: usize,
) -> Result<Stage, u8> {
    if base.paused {
        return Err(3);
    }
    if a.asset == 0 || !engine::eligible(base, a) || !base.configured(0) || base.mint[0] == a.who {
        return Err(2);
    }
    if a.index == 0 {
        return Err(10);
    }
    if !stall::valid_window(policy, a.when, a.extra) {
        return Err(12);
    }
    if base.working_occupancy() + waiting >= d.pending.len() {
        return Err(7);
    }
    let reserved = base.stage_reserve(a)?;
    let sequence = d.stage_head.checked_add(1).ok_or(7u8)?;
    let ordinal = d.stage_totals[owner as usize - 1]
        .checked_add(1)
        .ok_or(7u8)?;
    Ok(Stage {
        owner,
        key: a.key,
        status: policy | HELD,
        asset: a.asset,
        side: a.side,
        amount: a.amount,
        price: a.price,
        epoch: a.index,
        created_ns: a.when,
        deadline_ns: a.extra,
        sequence,
        ordinal,
        reserved,
        ..Stage::default()
    })
}

// An admission refusal can commit the preceding cancellation. Perform both
// checks before touching its released balance.
fn reserve(next: &mut Data, stage: &Stage) -> Result<(), u8> {
    let wallet = next.user_mut(stage.owner);
    let i = stage.input();
    let free = wallet.free[i].checked_sub(stage.reserved).ok_or(6u8)?;
    let held = wallet.held[i].checked_add(stage.reserved).ok_or(5u8)?;
    wallet.free[i] = free;
    wallet.held[i] = held;
    Ok(())
}

fn cancel(d: &Mem::Data, a: &Action) -> Result<Effect, u8> {
    let mut row = d.staged(a.who, a.key).ok_or(8u8)?;
    match row.status & !EXTENDED {
        HELD | LIMIT_HELD => (),
        LIMIT_RELEASED => {
            // After release only the ticket's unspent hold can return.
            let close = Action {
                op: 11,
                index: 0,
                ..*a
            };
            d.archive.rolls(&d.economy, &close)?;
            return Ok(Effect {
                next: engine::decide(&d.economy, &close)?,
                changes: Vec::new(),
                compact: false,
                first: d.economy.head_order() as usize,
            });
        }
        2 | 3 => return Err(13),
        _ => return Err(engine::REPLAY),
    }
    if a.when < row.deadline_ns
        && (a.when.saturating_sub(row.created_ns) < 3 * SECOND
            || a.index > row.created_ns && a.when.saturating_sub(row.created_ns) < STALL)
    {
        return Err(14);
    }
    let mut next = revised(&d.economy)?;
    let status = if a.when >= row.deadline_ns {
        EXPIRY
    } else {
        CANCEL
    };
    row.release(&mut next, status, a.when)?;
    Ok(Effect {
        next,
        changes: vec![row],
        compact: false,
        first: d.economy.head_order() as usize,
    })
}

/// Release only the first intent on this market. Its original terms cannot
/// be replaced by an observation or substituted by a submitter on retry.
fn settle(d: &Mem::Data, a: &Action) -> Result<Effect, u8> {
    let mut row = d.staged(a.who, a.key).ok_or(8u8)?;
    if !row.waiting() {
        return Err(engine::REPLAY);
    }
    if d.economy.paused {
        return Err(3);
    }
    if row.asset != a.asset || row.epoch != a.index {
        return Err(10);
    }
    if a.when >= row.deadline_ns {
        return Err(12);
    }
    let head = d
        .active()
        .iter()
        .find(|x| x.asset == a.asset)
        .ok_or(251u8)?;
    if (head.owner, head.key) != (row.owner, row.key) {
        return Err(7);
    }
    row.source = a.side;
    row.round = a.extra;
    row.mark = a.price;
    row.dispatch_ns = a.amount.try_into().map_err(|_| 5u8)?;
    row.observed_ns = a.target_amount.try_into().map_err(|_| 5u8)?;
    row.applied_ns = a.target_price.try_into().map_err(|_| 5u8)?;
    let Some(price) = StageReceipt::from(&row).execution_price(a.when)? else {
        // A stalled FOK cannot trade, even with ample customer liquidity.
        // Missing or stale reference data also closes a waiting limit.
        let mut next = revised(&d.economy)?;
        let reason = if row.limit() { UNREPRESENTABLE } else { 3 };
        row.release(&mut next, reason, a.when)?;
        return Ok(Effect {
            next,
            changes: vec![row],
            compact: false,
            first: d.economy.head_order() as usize,
        });
    };
    let order = Action {
        asset: row.asset,
        side: row.side,
        amount: row.amount,
        price,
        when: a.when,
        extra: row.deadline_ns,
        ..Action::new(a.who, if row.limit() { 10 } else { 13 }, a.key)
    };
    let compact = d.archive.rolls(&d.economy, &order)?;
    let mut base = if compact {
        d.economy.packed()
    } else {
        Box::new(d.economy)
    };
    let first = base.head_order() as usize;
    // The book debits free funds. Unwind only this reservation on the
    // unpublished projection, so no other command can see the interim credit.
    row.release(&mut base, UNREPRESENTABLE, a.when)?;
    let policy = row.status & EXTENDED;
    let next = match engine::project(&base, &order) {
        Ok((next, None, None)) => {
            (row.status, row.gross, row.fee) = if row.limit() {
                let (gross, fee) = next.limit_outcome(&row)?;
                (LIMIT_RELEASED, gross, fee)
            } else {
                next.stage_outcome(row.owner, row.key)?
            };
            row.status |= policy;
            row.order_id = d.archive.head.checked_add(1).ok_or(251u8)?;
            if row.order_id > 2 * crate::history::MAX_RECORDS
                || next.head_order() != first as u64 + 1
            {
                return Err(251);
            }
            next
        }
        Err(5) => {
            // A balance may have reached its credit cap since parking. Drop
            // every intermediate fill and return just the original reserve.
            base.revision = base.revision.checked_add(1).ok_or(7u8)?;
            base
        }
        _ => return Err(251),
    };
    Ok(Effect {
        next,
        changes: vec![row],
        compact,
        first,
    })
}

pub(super) fn refunds(d: &Mem::Data, a: &Action, next: &mut Data) -> Result<Vec<Stage>, u8> {
    if d.stage_count == 0 || !matches!(a.op, 24 | 32) && (!next.paused || d.economy.paused) {
        return Ok(Vec::new());
    }
    refunds_at(
        d,
        next,
        a.when,
        if a.op == 24 { a.index } else { 0 },
        (a.op == 32).then_some(a.index),
    )
}

/// Queries can combine both sweeps on a private copy. If the customer's
/// lease and the epoch have both expired, only the first refund applies.
pub(super) fn refunds_at(
    d: &Mem::Data,
    next: &mut Data,
    now: u64,
    mask: u64,
    epoch: Option<u64>,
) -> Result<Vec<Stage>, u8> {
    let mut changes = Vec::new();
    for entry in d.active() {
        let status = if now >= entry.deadline_ns {
            EXPIRY
        } else if next.paused {
            PAUSE
        } else if mask & (1u64 << (entry.owner - 1)) != 0 {
            DISCONNECT
        } else if epoch.is_some_and(|id| entry.epoch != id) {
            RESET
        } else {
            continue;
        };
        let mut row = d.stages[&(entry.owner, entry.key)];
        row.release(next, status, now)?;
        changes.push(row);
    }
    Ok(changes)
}

pub(super) fn decide(d: &Mem::Data, a: &Action) -> Result<Effect, u8> {
    match a.op {
        29 | 33..=35 => park(d, a),
        30 => settle(d, a),
        31 => cancel(d, a),
        32 if a.who == Principal::management_canister() && a.index != 0 => {
            let mut next = revised(&d.economy)?;
            let changes = refunds(d, a, &mut next)?;
            if changes.is_empty() {
                return Err(engine::REPLAY);
            }
            Ok(Effect {
                next,
                changes,
                compact: false,
                first: d.economy.head_order() as usize,
            })
        }
        _ => Err(5),
    }
}

/// Bounded KEEP check. Validate the entire spendable reservation index and
/// its private links, without enumerating the closed history on every upgrade.
pub(super) fn consistent(d: &Mem::Data) -> Option<()> {
    if d.stage_count as usize > d.pending.len()
        || d.stage_head != d.stages.len() as u64
        || d.stage_keys.len() != d.stages.len()
        || d.stage_totals
            .iter()
            .try_fold(0u64, |sum, n| sum.checked_add(*n))?
            != d.stage_head
        || d.active().len() + d.economy.working_occupancy() > 128
        || d.economy.paused && d.stage_count > 0
    {
        return None;
    }
    let mut totals = [[0u128; ASSETS]; SEATS];
    let mut prev = 0;
    let mut limits = 0;
    for o in d.active() {
        let s = d.stages.get(&(o.owner, o.key))?;
        if o.owner == 0
            || o.owner > d.economy.count
            || s.owner != o.owner
            || s.key != o.key
            || o.key == 0
            || o.asset != s.asset
            || o.epoch != s.epoch
            || o.deadline_ns != s.deadline_ns
            || o.created_ns != s.created_ns
            || s.epoch == 0
            || s.ordinal == 0
            || !s.waiting()
            || s.final_ns != 0
            || s.order_id != 0
            || s.sequence <= prev
            || s.sequence > d.stage_head
            || s.ordinal > d.stage_totals[s.owner as usize - 1]
            || d.stage_keys.get(&(s.owner, s.ordinal)) != Some(&s.key)
            || !stall::valid_window(s.status, s.created_ns, s.deadline_ns)
            || s.source != 0
            || s.mark != 0
            || s.round != 0
            || s.dispatch_ns != 0
            || s.observed_ns != 0
            || s.applied_ns != 0
            || s.fee != 0
            || s.gross != 0
        {
            return None;
        }
        let who = d.economy.user(o.owner).who;
        limits += u8::from(s.limit());
        let a = Action {
            amount: s.amount,
            price: s.price,
            asset: s.asset,
            side: s.side,
            ..Action::new(who, if s.limit() { 33 } else { 29 }, o.key)
        };
        if d.economy.stage_reserve(&a).ok()? != s.reserved
            || crate::spot::used(&d.economy, o.owner, o.key)
            || d.archive.closed(&d.economy, who, o.key).is_some()
            || d.economy.transfer(who, o.key).is_some()
        {
            return None;
        }
        let slot = totals.get_mut(s.owner as usize - 1)?.get_mut(s.input())?;
        *slot = slot.checked_add(s.reserved)?;
        prev = s.sequence;
    }
    if d.waiting_limits != limits {
        return None;
    }
    d.economy.add_order_holds(&mut totals)?;
    d.economy
        .users
        .iter()
        .zip(totals)
        .all(|(wallet, total)| wallet.held == total)
        .then_some(())
}
