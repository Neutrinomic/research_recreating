//! Custody transitions are local. Only this owner can mutate an operation,
//! the corresponding user's balance and the pool inventory.
#[path = "../audit.rs"]
mod audit;
mod capacity;
mod claims;
mod diagnostics;
mod guard;
mod renewal;
use capacity::Admission;
pub(crate) use capacity::{MAX_ORDINARY, ROW_LIMIT};
pub(crate) use guard::GuardedWithdrawal;
pub(crate) use renewal::{PHYSICAL_ROWS, RenewalRequest};
mod index;
mod lp;
pub mod memory;
mod monitor;
mod owner_activity;
mod policy;
mod projections;
mod retirement;
mod staged_exit;
mod transactions;
pub(crate) mod upgrade;
use crate::positions;
pub use policy::Control;
#[cfg(test)]
mod tests;
use crate::{amm, ledger};
use cdk_rsx::Principal;
use cdk_rsx_reactor::Result;
use cdk_rsx_rechain::{Chain, ChainConfig, DispatchError, Limits, reducer::recorded};
use cdk_rsx_store::{Access, Detached, Scope, reducer::pure};
use memory::current as Mem;
pub(crate) use memory::current::*;
use serde::{Deserialize, Serialize};

#[cdk_rsx::service(memory=Mem, view=View)]
pub(crate) struct Book {
    pub(crate) order_wake: crate::order_timer::Wake,
    pub(crate) payout_wake: crate::payout_timer::Wake,
    // This is a global traffic throttle, never part of monetary state.
    next_fee_probe: std::cell::Cell<u64>,
}

// Record nondeterministic inputs. An execution belongs to its Takt engine.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) enum Action {
    Configure {
        ledgers: [Principal; 2],
        fees: [u64; 2],
    },
    Mode(Principal, u8),
    Refresh {
        actor: Principal,
        epoch: u64,
        fees: [u64; 2],
        now: u64,
    },
    ReturnRefused {
        owner: Principal,
        id: u64,
        leg: u8,
    },
    Govern {
        actor: Principal,
        change: Control,
    },
    Liquidity {
        owner: Principal,
        terms: Terms,
        command: positions::Command,
        now: u64,
    },
    Begin {
        now: u64,
    },
    Execute {
        ticket: positions::Ticket,
        now: u64,
    },
    Collect {
        receiver: Principal,
        now: u64,
    },
    Admit {
        owner: Principal,
        terms: Terms,
        now: u64,
        execution: u64,
    },
    Assign {
        slot: u32,
        leg: u8,
        execution: u64,
    },
    Send {
        slot: u32,
        leg: u8,
        execution: u64,
        now: u64,
        args: Vec<u8>,
    },
    Finish {
        slot: u32,
        leg: u8,
        execution: u64,
        now: u64,
        verdict: u8,
        block: u64,
    },
    // Appended after the V1 tags. The source supplies the chain index.
    Continued {
        owner: Principal,
        terms: Terms,
        command: Option<positions::Command>,
        now: u64,
        execution: u64,
        records: u64,
    },
    // Append only. The previous tag retains C10's 64-position proof in replay.
    // No earlier field, action tag, memo, workflow or activity record changes.
    Expanded {
        owner: Principal,
        terms: Terms,
        command: Option<positions::Command>,
        now: u64,
        execution: u64,
        records: u64,
    },
    // Independent owner and asset sequence, after a definitively released exit.
    Renew {
        owner: Principal,
        terms: Terms,
        ledger: Principal,
        epoch: u64,
        now: u64,
    },
}
struct PoolChain;
impl Chain for PoolChain {
    const ID: u8 = 0;
    type Action = Action;
}
// At most 1,024 changes to the dispatch epoch, 384 unfinished payments
// per change. Selection gets one extra execution record per worker turn.
// Provision two fee attempts per leg in Egress.tla and four in this build.
pub const MAX_PAYMENT_TASKS: u32 = 384;
const MAX_GENERATIONS: u64 = 1024;
const MAX_REPRICINGS: u16 = 640;
// 64 role/order changes + 32 removals + disable orders. Also allow
// pin, activation, receiver setup and retirement. Fixtures replace activation.
const _: () = assert!(MAX_REPRICINGS as u64 + u8::MAX as u64 + 97 + 4 <= MAX_GENERATIONS);
pub const MAX_WORKER_TURNS: u32 = 150_000;
pub const RECORD_LIMIT: u64 = 4_000_000;
// The prefix and its possible outstanding work fit without a continuation.
// Additional admissions use the actual chain height under the same limit.
const _: () = assert!(capacity::PREFIX_BUDGET <= RECORD_LIMIT);
pub(crate) fn config(source: Principal) -> [ChainConfig<'static>; 1] {
    // Two workers per row and at most 384 concurrent payment tasks.
    // Budget assignment and cancellation at each policy generation,
    // plus four BadFee refusals and completion records for each leg.
    [ChainConfig::of::<PoolChain>(
        "rangeswap-v1",
        "Private pool decisions",
        Limits {
            record: true,
            max_payload_bytes: 2048,
            max_local_records: renewal::PHYSICAL_RECORDS,
            max_local_bytes: 3_000 * renewal::PHYSICAL_RECORDS,
        },
    )
    .with_domain(source, [0x51; 32])]
}

pub fn create<'s>(scope: &Scope<'s>) -> cdk_rsx_store::Result<Detached<'s, Memory>> {
    scope.create(&Mem::KEY, Data::empty())
}

type BookConfig = ([Principal; 2], [u64; 2], u8, [u64; 2]);
type Decision<T> = std::result::Result<T, u8>;
pub const INVALID: u8 = 1;
pub const CONFLICT: u8 = 2;
pub const RETIRED: u8 = 3;
pub const BUSY: u8 = 4;
pub const INSUFFICIENT: u8 = 5;
pub const POLICY: u8 = 6;
pub const SLIPPAGE: u8 = 7;
pub const OK: u8 = 0;
pub const NO_SEND: u8 = 0;

impl Data {
    fn empty() -> Self {
        Self {
            claims: Default::default(),
            unindexed_records: 0,
            prior_last_ns: 0,
            transactions: transactions::Queue::new(0, 0),
            transactions_height: 0,
            transactions_hash: [0; 32],
            expanded: false,
            policy: Policy::empty(),
            work: Default::default(),
            work_epoch: 0,
            worker_turns: 0,
            pending: Default::default(),
            oldest: Default::default(),
            open_count: [0; 36],
            open_gross: [0; 36],
            portfolio: positions::Indexed::empty(),
            ledgers: [Principal::anonymous(); 2],
            fees: [0; 2],
            mode: 0,
            epoch: 0,
            accounts: Default::default(),
            owners: Default::default(),
            requests: Default::default(),
            receipts: Default::default(),
            order_exits: Default::default(),
            rows: Default::default(),
            count: 0,
            market: amm::Indexed::from_c9(
                amm::empty([0, 1 << 32, 0], 60, 3000).expect("unit price"),
            )
            .expect("empty market"),
            inventory: [0; 2],
        }
    }
    fn admit(&self, owner: Principal, t: Terms, now: u64, kind: Admission) -> Decision<usize> {
        if owner == Principal::anonymous() || t.id == 0 {
            return Err(INVALID);
        }
        if let Some(i) = self.find(owner, t.id) {
            return Err(if self.rows[&i].terms == t {
                OK
            } else {
                CONFLICT
            });
        }
        let (u, a) = self.planned_user(owner)?;
        if t.id <= a.high {
            return Err(RETIRED);
        }
        if self.epoch == 0
            || t.route > WITHDRAW
            || t.amount == 0
            || (t.route != WITHDRAW && t.amount > 1_000_000_000_000)
            || t.id > u64::MAX - self.id_room(a, kind)
            || t.fees != self.fees
            || t.expires <= now
            || t.expires - now > 3_600_000_000_000
            || (t.route >= DEPOSIT && (t.minimum != 0 || t.partial))
            || (t.custom && t.route != WITHDRAW)
            || (t.route != DIRECT && t.amount <= self.fees[t.input()])
        {
            return Err(INVALID);
        }
        if !self.permitted(owner, t.route == WITHDRAW) {
            return Err(POLICY);
        }
        if self.ordinary_rows_full() || (t.funded() && a.pending_funding == u16::MAX) {
            return Err(BUSY);
        }
        if self.count as usize >= GENERAL && !kind.continued() {
            // A hold never becomes credit. Permit withdrawal of independently
            // available funds, keeping the final attempt for a drained asset.
            let i = t.input();
            if t.route != WITHDRAW
                || t.amount != a.available[i]
                || a.exits[i] >= EXIT_TRIES
                || (a.exits[i] == EXIT_TRIES - 1
                    && (a.pending_funding != 0
                        || a.reserved[i] != 0
                        || self.portfolio.owned_count(owner) != 0))
            {
                return Err(BUSY);
            }
        }
        if matches!(t.route, DIRECT | WITHDRAW) && a.available[t.input()] < t.amount {
            return Err(INSUFFICIENT);
        }
        Ok(u)
    }
}

enum Change {
    Expanded(Box<Change>),
    Policy {
        policy: Box<Policy>,
        mode: u8,
        replace_market: Option<Box<amm::Market>>,
    },
    Lp(Box<lp::Commit>),
    Work(Box<positions::Portfolio>, positions::Ticket),
    #[cfg(any(feature = "local-fixtures", test))]
    Setup([Principal; 2], [u64; 2]),
    Mode(u8),
    Refresh([u64; 2], u64),
    Row(Box<RowChange>),
}

struct RowChange {
    slot: u32,
    row: Row,
    account: Account,
    market: Option<Box<amm::Move>>,
    inventory: [u64; 2],
}

fn credit(a: &mut Account, asset: usize, n: u64) {
    // At most MAX_ORDINARY funded actions, each worth at most 10^12 plus fees.
    a.available[asset] = a.available[asset].checked_add(n).expect("credit bound")
}

fn promise(r: &mut Row, a: &mut Account, leg: usize, gross: u64) {
    if gross == 0 {
        return;
    }
    let asset = r.asset(leg);
    let fee = r.terms.fees[asset];
    let state = if gross <= fee {
        credit(a, asset, gross);
        DUST
    } else {
        RESERVED
    };
    r.legs[leg] = Payment {
        gross,
        fee,
        state,
        ..Default::default()
    };
}

fn trade(
    r: &mut Row,
    a: &mut Account,
    m: &amm::Indexed,
    inventory: &mut [u64; 2],
    allowed: bool,
) -> Decision<Option<Box<amm::Move>>> {
    let t = r.terms;
    let input = t.input();
    let output = 1 - input;
    let fill = allowed
        .then(|| m.quote(t.zero_for_one, t.amount))
        .flatten()
        .filter(|candidate| {
            let f = &candidate.fill;
            f.gross >= t.minimum
                && (t.partial || f.used == t.amount)
                && f.gross <= inventory[output]
        });
    let Some(candidate) = fill else {
        if t.route == DIRECT {
            return Err(SLIPPAGE);
        }
        r.decision = REFUNDED;
        promise(r, a, 2, t.amount);
        return Ok(None);
    };
    let f = &candidate.fill;
    inventory[input] += f.used;
    inventory[output] -= f.gross;
    r.decision = FILLED;
    r.used = f.used;
    r.gross = f.gross;
    r.fee = f.fee;
    r.tick = f.next.tick;
    if t.route == DIRECT {
        a.available[input] -= f.used;
        credit(a, output, f.gross);
    } else {
        promise(r, a, 1, f.gross);
        promise(r, a, 2, t.amount - f.used);
    }
    Ok(Some(Box::new(candidate)))
}
fn decide(d: &Data, e: &Action) -> Decision<Change> {
    let kind = match e {
        Action::Continued { .. } => Admission::Legacy,
        Action::Expanded { .. } => Admission::Expanded,
        _ => Admission::Ordinary,
    };
    if let Action::Continued {
        owner,
        terms,
        records,
        command,
        execution,
        ..
    }
    | Action::Expanded {
        owner,
        terms,
        records,
        command,
        execution,
        ..
    } = *e
        && (!d.permits_tag(owner, records, terms.id, kind)
            || records < u64::from(d.count)
            || (command.is_some() && (terms.route != LIQUIDITY || execution != 0))
            || (command.is_none() && terms.route > WITHDRAW)
            || (kind == Admission::Legacy
                && command.is_some_and(|c| c.op == positions::MINT)
                && d.portfolio.live_count() >= positions::SLOTS))
    {
        return Err(BUSY);
    }
    let change = plan(d, e, kind)?;
    if kind == Admission::Expanded && !d.expanded {
        Ok(Change::Expanded(Box::new(change)))
    } else {
        Ok(change)
    }
}

fn plan(d: &Data, e: &Action, kind: Admission) -> Decision<Change> {
    match *e {
        Action::Govern { actor, change } => {
            if matches!(change,Control::Activate(a) if a.registry!=actor)
                || matches!(change,Control::Retire{registry,..} if registry!=actor)
            {
                return Err(POLICY);
            }
            policy::decide(d, change)
        }
        Action::Renew {
            owner,
            terms,
            ledger,
            epoch,
            now,
        } => renewal::plan(d, owner, terms, ledger, epoch, now),
        Action::Begin { now } => lp::begin(d, now),
        Action::Execute { ticket, now } => lp::execute(d, ticket, now),
        Action::Collect { receiver, now } => lp::collect(d, receiver, now),
        Action::Liquidity {
            owner,
            terms,
            command,
            now,
        }
        | Action::Continued {
            owner,
            terms,
            command: Some(command),
            now,
            ..
        }
        | Action::Expanded {
            owner,
            terms,
            command: Some(command),
            now,
            ..
        } => lp::liquidity(d, owner, terms, command, now, kind),
        // Preserve the serialized Action tag for history compatibility.
        #[cfg(not(any(feature = "local-fixtures", test)))]
        Action::Configure { .. } => Err(INVALID),
        #[cfg(any(feature = "local-fixtures", test))]
        Action::Configure { ledgers, fees } => {
            if d.epoch != 0
                || policy::valid(d.policy.activation.registry)
                || !ledgers.into_iter().all(policy::valid)
                || ledgers[0] == ledgers[1]
                || ledgers.contains(&Principal::anonymous())
                || fees.iter().any(|f| *f > 1_000_000_000)
            {
                return Err(INVALID);
            }
            Ok(Change::Setup(ledgers, fees))
        }
        Action::Refresh {
            actor,
            epoch,
            fees,
            now,
        } => {
            if !policy::valid(actor)
                || epoch == 0
                || epoch != d.epoch
                || now < d.policy.refreshed_at
                || fees.iter().any(|f| *f > 1_000_000_000)
            {
                return Err(INVALID);
            }
            if fees == d.fees {
                return Err(OK);
            }
            if d.policy.repricings >= MAX_REPRICINGS {
                return Err(BUSY);
            }
            Ok(Change::Refresh(fees, now))
        }
        Action::ReturnRefused { owner, id, leg } => {
            let slot = d.find(owner, id).ok_or(INVALID)?;
            let mut row = d.rows[&slot];
            let i = usize::from(leg);
            if !(1..=2).contains(&i) || !d.permitted(owner, true) {
                return Err(POLICY);
            }
            let asset = row.asset(i);
            let p = &mut row.legs[i];
            // Only a definitive non-execution may be returned on request.
            // A timeout, archive miss or unverified caller hint never qualifies.
            if p.assigned || p.state != FEE_HOLD || p.fee_refusals == 0 {
                return Err(INVALID);
            }
            let mut account = d.accounts[row.user as usize];
            credit(&mut account, asset, p.gross);
            p.state = RELEASED;
            Ok(Change::Row(Box::new(RowChange {
                slot,
                row,
                account,
                market: None,
                inventory: d.inventory,
            })))
        }
        Action::Mode(actor, mode) => {
            if d.epoch == 0
                || !policy::valid(actor)
                || (d.policy.retired && mode == 0)
                // Keep the last two transitions for a pause and an exit.
                || d.policy.modes == u8::MAX
                || (d.policy.modes >= u8::MAX - 2 && mode == 0)
                // A direct open-to-withdraw change here would leave
                // no room to pause and subsequently restore withdrawals.
                || (d.policy.modes == u8::MAX - 2 && d.mode != 2 && mode != 2)
                || (d.policy.modes == u8::MAX - 1 && mode != 1)
                || mode > 2
                || d.mode == mode
            {
                return Err(INVALID);
            }
            Ok(Change::Mode(mode))
        }
        Action::Admit {
            owner,
            terms: t,
            now,
            execution,
        }
        | Action::Continued {
            owner,
            terms: t,
            now,
            execution,
            command: None,
            ..
        }
        | Action::Expanded {
            owner,
            terms: t,
            now,
            execution,
            command: None,
            ..
        } => {
            let u = d.admit(owner, t, now, kind)?;
            let mut account = Account {
                owner,
                high: t.id,
                ..d.planned_user(owner)?.1
            };
            let mut row = Row {
                created: now,
                user: u as u16,
                terms: t,
                tick: d.market.tick,
                ..Default::default()
            };
            let mut market = None;
            let mut inventory = d.inventory;
            match t.route {
                DIRECT => market = trade(&mut row, &mut account, &d.market, &mut inventory, true)?,
                WITHDRAW => {
                    if d.count as usize >= GENERAL && !kind.continued() {
                        account.exits[t.input()] += 1;
                    }
                    account.available[t.input()] -= t.amount;
                    row.decision = WITHDRAWING;
                    promise(&mut row, &mut account, 1, t.amount)
                }
                _ => {
                    row.decision = PENDING;
                    let fee = t.fees[t.input()];
                    let gross = if t.route == DEPOSIT {
                        t.amount
                    } else {
                        t.amount + fee
                    };
                    row.legs[0] = Payment {
                        gross,
                        fee,
                        state: RESERVED,
                        assigned: true,
                        execution,
                        epoch: d.epoch,
                        ..Default::default()
                    };
                }
            }
            Ok(Change::Row(Box::new(RowChange {
                slot: d.count,
                row,
                account,
                market,
                inventory,
            })))
        }
        Action::Assign { slot, leg, .. }
        | Action::Send { slot, leg, .. }
        | Action::Finish { slot, leg, .. } => {
            if slot >= d.count {
                return Err(INVALID);
            }
            let mut row = d.rows[&slot];
            let mut account = d.accounts[row.user as usize];
            let mut market = None;
            let mut inventory = d.inventory;
            let i = leg as usize;
            let p = row.legs.get_mut(i).ok_or(INVALID)?;
            match *e {
                Action::Assign { execution, .. } => {
                    if i == 0
                        || !matches!(p.state, RESERVED | FEE_HOLD)
                        || p.fee_refusals >= MAX_FEE_REFUSALS
                        || p.assigned
                        || !d.permitted(account.owner, true)
                    {
                        return Err(POLICY);
                    }
                    p.state = RESERVED;
                    p.assigned = true;
                    p.execution = execution;
                    p.epoch = d.epoch;
                }
                Action::Send {
                    execution,
                    now,
                    ref args,
                    ..
                } => {
                    if p.state != RESERVED
                        || !p.assigned
                        || p.execution != execution
                        || p.epoch != d.epoch
                        || !d.permitted(account.owner, i != 0)
                        || (i == 0 && now >= row.terms.expires)
                        || args.is_empty()
                        || args.len() > 1024
                    {
                        return Err(POLICY);
                    }
                    p.state = SENT;
                    p.sent_at = now;
                }
                Action::Finish {
                    execution,
                    now,
                    verdict,
                    block,
                    ..
                } => {
                    if !p.assigned || p.execution != execution {
                        return Err(INVALID);
                    }
                    if verdict == NO_SEND {
                        if p.state != RESERVED {
                            return Err(INVALID);
                        }
                        if i == 0 {
                            p.state = RELEASED;
                            row.decision = DENIED
                        } else {
                            if p.fee_refusals != 0 {
                                p.state = FEE_HOLD;
                            }
                            p.assigned = false
                        }
                    } else if verdict == FEE_HOLD {
                        // An authenticated BadFee is definitive non-execution.
                        // Retain the gross promise. A fresh memo is required
                        // for any new attempt under the original signed terms.
                        if i == 0 || p.state != SENT || p.fee_refusals >= MAX_FEE_REFUSALS {
                            return Err(INVALID);
                        }
                        p.fee_refusals += 1;
                        p.assigned = false;
                        if row.terms.route == renewal::ROUTE || p.fee_refusals == MAX_FEE_REFUSALS {
                            // Every issued attempt was definitively refused.
                            // The user can authorize a fresh withdrawal.
                            p.state = RELEASED;
                            let gross = p.gross;
                            credit(&mut account, row.asset(i), gross);
                        } else {
                            p.state = FEE_HOLD;
                        }
                    } else {
                        if p.state != SENT || !matches!(verdict, PAID | RELEASED) {
                            return Err(INVALID);
                        }
                        // A block belongs to exactly one leg on its ledger.
                        // Conflicting authenticated evidence is recorded, but
                        // never releases value or starts a second transfer.
                        let asset = d.rows[&slot].asset(i);
                        let duplicate = verdict == PAID
                            && d.receipts.contains_key(&index::key(asset as u16, block));
                        p.state = if duplicate { DISPUTED } else { verdict };
                        p.block = block;
                        let gross = p.gross;
                        let net = gross - p.fee;
                        if duplicate {
                            return Ok(Change::Row(Box::new(RowChange {
                                slot,
                                row,
                                account,
                                market,
                                inventory,
                            })));
                        }
                        if i == 0 {
                            let t = row.terms;
                            if verdict == RELEASED {
                                row.decision = DENIED
                            } else if t.route >= DEPOSIT {
                                credit(&mut account, t.input(), net);
                                row.decision = DEPOSITED;
                            } else {
                                market = trade(
                                    &mut row,
                                    &mut account,
                                    &d.market,
                                    &mut inventory,
                                    d.permitted(
                                        d.accounts[d.rows[&slot].user as usize].owner,
                                        false,
                                    ) && now < t.expires,
                                )?;
                            }
                        } else if verdict == RELEASED {
                            credit(&mut account, row.asset(i), gross)
                        }
                    }
                }
                _ => unreachable!(),
            }
            Ok(Change::Row(Box::new(RowChange {
                slot,
                row,
                account,
                market,
                inventory,
            })))
        }
    }
}

fn apply(d: &mut Data, c: Change) {
    match c {
        Change::Policy {
            policy,
            mode,
            replace_market,
        } => policy::update(d, *policy, mode, replace_market),
        Change::Expanded(inner) => {
            apply(d, *inner);
            d.expanded = true;
        }
        Change::Lp(commit) => {
            commit.apply(d);
            if d.portfolio.live_count() > positions::SLOTS {
                d.expanded = true;
            }
        }
        Change::Work(portfolio, ticket) => {
            d.portfolio.publish_orders(&portfolio);
            d.work = ticket;
            d.work_epoch = d.epoch;
            d.worker_turns += 1;
        }
        #[cfg(any(feature = "local-fixtures", test))]
        Change::Setup(ledgers, fees) => {
            d.market = amm::Indexed::from_c9(amm::initial()).unwrap();
            d.inventory = [2996; 2];
            d.ledgers = ledgers;
            d.fees = fees;
            d.epoch = 1;
        }
        Change::Refresh(fees, now) => {
            let mut p = d.policy;
            p.repricings += 1;
            p.refreshed_at = now;
            d.fees = fees;
            policy::update(d, p, d.mode, None);
        }
        Change::Mode(mode) => {
            let mut p = d.policy;
            p.modes += 1;
            policy::update(d, p, mode, None);
        }
        Change::Row(c) => {
            let RowChange {
                slot,
                row,
                account,
                market,
                inventory,
            } = *c;
            // Only a new fill changes the price. Ledger preparation, payout
            // callbacks and refunds leave the entire tick table untouched.
            if let Some(market) = market {
                d.portfolio
                    .after_trade(market.fill.next.tick, |p| d.policy.blocked(p));
                d.market.commit(*market);
                d.inventory = inventory;
            }
            d.save_row(slot, row, account);
        }
    }
}

pub(crate) fn payment_memo(slot: u32, id: u64, leg: u8, route: u8, fee_refusals: u8) -> [u8; 24] {
    // Slots are never recycled within this pool. Ledger sees the pool as caller.
    let mut memo = [0; 24];
    memo[..8].copy_from_slice(b"rsxswap1");
    memo[8..16].copy_from_slice(&id.to_be_bytes());
    memo[16..18].copy_from_slice(&(slot as u16).to_be_bytes());
    memo[21..23].copy_from_slice(&((slot >> 16) as u16).to_be_bytes());
    memo[18] = leg;
    memo[19] = route;
    memo[20] = fee_refusals;
    memo
}

impl<A: Access> View<'_, A> {
    pub fn fee_refresh_after(&self) -> u64 {
        self.service.next_fee_probe.get()
    }
    pub fn check(
        &self,
        owner: Principal,
        t: Terms,
        now: u64,
        records: u64,
    ) -> Result<Decision<u32>> {
        let d = self.memory.read()?;
        Ok(d.admit(
            owner,
            t,
            now,
            if d.continuation(owner, records, t.id) {
                Admission::Expanded
            } else {
                Admission::Ordinary
            },
        )
        .map(|_| d.count))
    }
    pub fn simulate(&self, left: bool, amount: u64) -> Result<Option<amm::Fill>> {
        Ok(self
            .memory
            .read()?
            .market
            .quote(left, amount)
            .map(|delta| delta.fill))
    }
    pub fn tick_page(&self, after: i32, limit: u8) -> Result<Vec<amm::Tick>> {
        Ok(self
            .memory
            .read()?
            .market
            .page(after)
            .take(usize::from(limit.min(64)))
            .copied()
            .collect())
    }

    pub fn market(&self) -> Result<amm::Market> {
        Ok(self.memory.read()?.market.head())
    }
    pub fn config(&self) -> Result<BookConfig> {
        let d = self.memory.read()?;
        Ok((d.ledgers, d.fees, d.mode, d.inventory))
    }
    pub fn lookup(&self, owner: Principal, id: u64) -> Result<Option<u32>> {
        Ok(self.memory.read()?.find(owner, id))
    }
    pub fn ids(&self, owner: Principal, after: u64, limit: u8) -> Result<Vec<u64>> {
        let d = self.memory.read()?;
        let Some(user) = d.user(owner) else {
            return Ok(vec![]);
        };
        let Some(first) = after.checked_add(1) else {
            return Ok(vec![]);
        };
        let prefix = user as u16;
        Ok(d.requests
            .range(index::key(prefix, first)..=index::key(prefix, u64::MAX))
            .take(usize::from(limit.min(32)))
            .map(|(k, _)| *k as u64)
            .collect())
    }
    pub fn row(&self, slot: u32) -> Result<Row> {
        let d = self.memory.read()?;
        if slot >= d.count {
            return Err(cdk_rsx_reactor::Error::NotFound);
        }
        Ok(d.rows[&slot])
    }
    pub fn balances(&self, owner: Principal) -> Result<crate::Balance> {
        let d = self.memory.read()?;
        let mut b = crate::Balance {
            available0: 0,
            available1: 0,
            reserved0: 0,
            reserved1: 0,
            high: 0,
        };
        if let Some(user) = d.user(owner) {
            let a = d.accounts[user];
            b.available0 = a.available[0];
            b.available1 = a.available[1];
            b.high = a.high;
            [b.reserved0, b.reserved1] = a.reserved;
        }
        Ok(b)
    }
    pub fn transfer(
        &self,
        slot: u32,
        leg: u8,
        pool: Principal,
        now: u64,
    ) -> Result<ledger::Transfer> {
        let r = self.row(slot)?;
        let d = self.memory.read()?;
        let p = r.legs[leg as usize];
        let t = r.terms;
        let memo = payment_memo(slot, t.id, leg, t.route, p.fee_refusals);
        Ok(ledger::Transfer {
            ledger: d.ledgers[r.asset(leg as usize)],
            pool,
            owner: d.accounts[r.user as usize].owner,
            kind: if leg != 0 {
                2
            } else if matches!(t.route, STAGED | DEPOSIT) {
                0
            } else {
                1
            },
            subaccount: t.custom.then_some(t.sub),
            amount: p.gross - p.fee,
            fee: p.fee,
            memo,
            created_at: if p.state == SENT { p.sent_at } else { now },
        })
    }
}

impl View<'_, Scope<'_>> {
    pub fn allow_fee_probe(&self, owner: Principal, now: u64) -> Result<bool> {
        let next = &self.service.next_fee_probe;
        let d = self.memory.read()?;
        // Do not let unrelated callers take the recovery window while
        // a pool is restricted. New entrants can still refresh an open pool.
        if now < next.get()
            || !d.permitted(owner, true)
            || (d.mode != 0 && !d.permitted(owner, false) && d.user(owner).is_none())
        {
            return Ok(false);
        }
        // Throttle even failed/no-change ledger reads. Rebinding after an
        // upgrade resets the throttle and cannot change the recorded price.
        next.set(now.saturating_add(60_000_000_000));
        Ok(true)
    }
    pub fn record(&self, history: cdk_rsx_rechain::View<'_, Scope<'_>>, e: Action) -> Result<u8> {
        if cdk_rsx::dispatch::is_paused() && !matches!(e, Action::Finish { .. }) {
            return Ok(POLICY);
        }
        // Zero denotes no prior collection. Keep old payloads replayable,
        // but never let a live trigger reset the seven-day gate to zero.
        if matches!(e, Action::Collect { now: 0, .. }) {
            return Ok(INVALID);
        }
        // A caller cannot supply a historical index. Select the continued
        // rule only in this commit turn, after any external admission reads.
        let e = match e {
            Action::Admit { .. } | Action::Liquidity { .. } => {
                let d = self.memory.read()?;
                if d.count as usize >= GENERAL {
                    d.select(e, history.stats(0)?.expect("history").next_index)
                } else {
                    e
                }
            }
            Action::Continued { .. } | Action::Expanded { .. } => return Ok(INVALID),
            other => other,
        };
        let reducer = recorded::<PoolChain, _>(pure(self.memory, decide, apply));
        match history.dispatch::<PoolChain, _>(&e, &reducer, 0, |_, _| Ok(()))? {
            Ok(_) => {
                if matches!(
                    e,
                    Action::Admit { .. }
                        | Action::Renew { .. }
                        | Action::Continued { .. }
                        | Action::Expanded { .. }
                        | Action::Finish { .. }
                        | Action::Mode(..)
                        | Action::Refresh { .. }
                        | Action::Govern { .. }
                        | Action::Liquidity { .. }
                ) && self.memory.read()?.policy.activation.creation != 0
                {
                    if let Some(wake) = self.service.order_wake.get() {
                        wake.changed();
                    }
                    let wake = &self.service.payout_wake;
                    match e {
                        Action::Mode(..) | Action::Govern { .. } | Action::Refresh { .. } => {
                            wake.mark(0, self.count()?);
                        }
                        Action::Finish {
                            slot,
                            leg: 1 | 2,
                            verdict: NO_SEND,
                            ..
                        } => wake.mark(slot, slot + 1),
                        Action::Finish { leg: 1 | 2, .. } => wake.capacity_changed(),
                        _ => {}
                    }
                }
                Ok(OK)
            }
            Err(DispatchError::App(code)) => Ok(code),
            Err(DispatchError::Rechain(_)) => Err(cdk_rsx_takt::Error::Capacity),
        }
    }
}

#[cfg(test)]
mod lp_capacity_tests;
