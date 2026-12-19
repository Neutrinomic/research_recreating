//! The staking subaccount may contain unsolicited deposits. Disbursement spends
//! only the cached stake. Separate balance reads recover any surplus after exit.
//! The primary account and each child have independent payment generations.
use super::permissions::{self, Authority};
use super::{Command, Data, Tx, View, maturity, member_of, motion_key, neuron_of, select};
use crate::{
    audit::{COUNCIL_EXIT_SLOTS, FUNDS_EXIT_SLOTS, Log, Record},
    funds::{Entry, Flow, Intent, Route as Key, matches_payment},
    ledger::{self, Payment},
    root,
    rows::{pack, unpack},
    types::{Network, Neuron, Recipient, destination},
};
use cdk_rsx::Principal;
use cdk_rsx_store::Scope;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Exit {
    intent: Intent,
    governance: Principal,
    operation: u64,
    reserved_at: u64,
    receipt: Receipt,
    // Keep the payout key even if a subsequent surplus refund replaces this row.
    paid: Option<Key>,
}

#[derive(Serialize, Deserialize, PartialEq)]
enum Receipt {
    Pending,
    Paid(u64),
    Declined,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Vault {
    Primary(Principal),
    Child(u64),
}

impl Vault {
    fn member(self, data: &Data) -> Option<Neuron> {
        match self {
            Self::Primary(owner) => member_of(data, owner),
            Self::Child(id) => neuron_of(data, id),
        }
    }

    fn last(self, data: &Data) -> Option<Exit> {
        match self {
            Self::Primary(owner) => last(data, owner),
            Self::Child(id) => data.child_exits.get(&id).map(|row| unpack(row)),
        }
    }

    fn source(self, data: &Data) -> Result<Vec<u8>, String> {
        match self {
            Self::Primary(owner) => Ok(ledger::staking(owner)),
            Self::Child(id) => {
                let n = data.neurons.get(&id).ok_or("unknown neuron")?;
                let account = data.accounts.get(&id).ok_or("missing child account")?;
                if data.owners.get(&n.owner) == Some(&id)
                    || account.len() != 32
                    || account.as_slice() == ledger::staking(n.owner)
                    || account.as_slice() == ledger::mint()
                    || account.as_slice() == [0; 32]
                {
                    return Err("invalid child account".into());
                }
                Ok(account.to_vec())
            }
        }
    }
}

fn identity(key: Key) -> Result<(Vault, u64), String> {
    match key {
        Key::Disburse(owner, n)
        | Key::PrimaryPay(owner, n)
        | Key::Fees(owner, n)
        | Key::Extra(owner, n) => Ok((Vault::Primary(owner), n)),
        Key::ChildFees(id, n) | Key::ChildPay(id, n) | Key::ChildExtra(id, n) => {
            Ok((Vault::Child(id), n))
        }
        _ => Err("unrelated payment key".into()),
    }
}

fn fees(key: Key) -> bool {
    matches!(key, Key::Fees(..) | Key::ChildFees(..))
}

fn extra(key: Key) -> bool {
    matches!(key, Key::Extra(..) | Key::ChildExtra(..))
}

fn payout(key: Key) -> bool {
    matches!(
        key,
        Key::Disburse(..) | Key::PrimaryPay(..) | Key::ChildPay(..)
    )
}

fn vault(data: &Data, n: &Neuron) -> Vault {
    if data.owners.get(&n.owner) == Some(&n.id) {
        Vault::Primary(n.owner)
    } else {
        Vault::Child(n.id)
    }
}

pub(super) fn busy(data: &Data, n: &Neuron) -> bool {
    vault(data, n)
        .last(data)
        .is_some_and(|e| e.receipt == Receipt::Pending || e.fee_paid())
}

impl Exit {
    // The full nanosecond timestamp and encoded bytes are held by Funds.
    // The original Council row has the admission second plus the unique
    // operation ID, which also determines the immutable ledger memo.
    fn matches(&self, key: Key, p: &Payment) -> bool {
        self.operation == p.id
            && self.intent.key == key
            && p.sender == self.governance
            && p.created_at_time / 1_000_000_000 == self.reserved_at
            && matches_payment(&self.intent, p)
    }

    fn fee_paid(&self) -> bool {
        fees(self.intent.key) && matches!(self.receipt, Receipt::Paid(_))
    }

    fn held(&self, data: &Data, account: Vault, member: Option<&Neuron>) -> bool {
        let i = &self.intent;
        if self.receipt != Receipt::Pending
            || !account.source(data).is_ok_and(|from| from == i.from)
            || i.gross <= i.fee
        {
            return false;
        }
        if extra(i.key) {
            return inactive(member);
        }
        let Some(n) = member else { return false };
        if !n.withdrawing || n.held != 0 || n.unlock == 0 || n.unlock > self.reserved_at {
            return false;
        }
        if fees(i.key) {
            n.fees == i.gross && i.to == self.governance && i.sub.is_empty()
        } else {
            payout(i.key)
                && n.fees == 0
                && n.stake
                    .checked_sub(i.gross)
                    .is_some_and(|rest| rest == 0 || rest > i.fee)
        }
    }

    fn payout_key(&self, member: Option<&Neuron>) -> Option<Key> {
        if self.receipt == Receipt::Pending && !extra(self.intent.key) {
            Some(self.intent.key)
        } else {
            self.paid.filter(|_| inactive(member))
        }
    }
}

fn last(data: &Data, owner: Principal) -> Option<Exit> {
    data.exits.get(&owner).map(|row| unpack(row))
}

pub(super) fn pending(data: &Data, owner: Principal) -> bool {
    last(data, owner).is_some_and(|e| e.receipt == Receipt::Pending || e.fee_paid())
}

#[derive(Serialize)]
enum Request {
    Payout {
        gross: Option<u64>,
        recipient: Option<Recipient>,
    },
    ChildSurplus {
        balance: u64,
    },
}

#[derive(Serialize)]
pub(crate) struct Selection {
    id: u64,
    owner: Principal,
    generation: u64,
    request: Request,
    config: Network,
    at: u64,
}

#[derive(Serialize, PartialEq, Eq)]
pub(crate) struct Offer {
    intent: Intent,
    paired: bool,
    partial: bool,
}

#[derive(Serialize)]
pub(crate) enum Change {
    Reserve {
        terms: Terms,
        operation: u64,
        expected: u64,
        intent: Intent,
        paired: bool,
    },
    Settle {
        key: Key,
        payment: Payment,
        at: u64,
    },
    SettleAndRevoke {
        key: Key,
        payment: Payment,
        at: u64,
    },
    // Append after the original private command variants. Their wire
    // order and primary-vault interpretation remain unchanged.
    Selected {
        selection: Selection,
        operation: u64,
        epoch: u64,
        offer: Offer,
    },
}

#[derive(Default)]
pub(super) struct Plan(Option<Exit>);

pub(super) fn apply(data: &mut Data, plan: Plan) {
    if let Some(exit) = plan.0 {
        match identity(exit.intent.key).expect("checked withdrawal key").0 {
            Vault::Primary(owner) => {
                data.exits.insert(owner, pack(&exit));
            }
            Vault::Child(id) => {
                data.child_exits.insert(id, pack(&exit));
            }
        }
    }
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    // In addition to its own settlement, a fee debit must leave room for
    // admission and completion of the owner's payout. Funds separately reserves
    // its own journal writes. Refunds replace a read reservation with one
    // settlement reservation.
    match change {
        Change::Reserve {
            intent,
            paired,
            operation,
            ..
        } => match intent.key {
            Key::Fees(..) => (80, *operation, 3),
            Key::Disburse(..) => (81, *operation, if *paired { -1 } else { 1 }),
            Key::Extra(..) => (82, *operation, 0),
            _ => unreachable!(),
        },
        Change::Selected {
            operation, offer, ..
        } => {
            let key = offer.intent.key;
            // Only a full exit may use the protected final records. When
            // fees are due the owner still chooses the subsequent payout.
            if fees(key) {
                (if offer.partial { 70 } else { 80 }, *operation, 3)
            } else if extra(key) {
                // A child surplus read has no prior Council reservation.
                (72, *operation, 1)
            } else {
                (
                    if offer.partial { 71 } else { 81 },
                    *operation,
                    if offer.paired { -1 } else { 1 },
                )
            }
        }
        Change::Settle { key, payment, .. } => {
            if fees(*key) {
                (83, payment.id, if payment.failed { -3 } else { -1 })
            } else if extra(*key) {
                (85, payment.id, -1)
            } else {
                (84, payment.id, -1)
            }
        }
        Change::SettleAndRevoke { payment, .. } => (84, payment.id, -2),
    }
}

fn inactive(member: Option<&Neuron>) -> bool {
    member.is_none_or(|n| n.stake == 0 && n.held == 0 && n.fees == 0 && !n.withdrawing)
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct Terms {
    owner: Principal,
    governance: Principal,
    token: Principal,
    fee: u64,
    at: u64,
}

/// Determine the one permitted debit for this generation. The balance argument
/// is supplied only by the callback that holds the matching read nonce.
fn quote(
    terms: Terms,
    member: Option<&Neuron>,
    previous: Option<&Exit>,
    balance: Option<u64>,
) -> Result<Intent, String> {
    let Terms {
        owner,
        governance,
        token,
        fee,
        at,
    } = terms;
    if !crate::valid_id(owner) {
        return Err("authentication required".into());
    }
    let generation = match previous {
        Some(exit) if exit.receipt == Receipt::Pending => return Err("payment in progress".into()),
        Some(exit) => identity(exit.intent.key)?
            .1
            .checked_add(1)
            .ok_or("exit sequence exhausted")?,
        None => 1,
    };
    let (key, to, gross) = if let Some(amount) = balance {
        if !inactive(member) || previous.is_some_and(Exit::fee_paid) {
            return Err("stake or withdrawal in progress".into());
        }
        (Key::Extra(owner, generation), owner, amount)
    } else {
        let n = member.ok_or("no neuron")?;
        if n.owner != owner || n.stake == 0 || n.unlock == 0 || at < n.unlock {
            return Err("stake locked or empty".into());
        }
        if n.held != 0 || n.withdrawing != previous.is_some_and(Exit::fee_paid) {
            return Err("pending proposal fee or withdrawal".into());
        }
        if n.stake
            .checked_sub(n.fees)
            .is_none_or(|remaining| remaining <= fee)
        {
            return Err("no spendable stake after fees".into());
        }
        if n.fees != 0 {
            if n.withdrawing {
                return Err("fees already swept".into());
            }
            (Key::Fees(owner, generation), governance, n.fees)
        } else {
            (Key::Disburse(owner, generation), owner, n.stake)
        }
    };
    if gross <= fee {
        return Err("balance must be above fee".into());
    }
    Ok(Intent {
        key,
        ledger: token,
        from: ledger::staking(owner),
        to,
        sub: vec![],
        gross,
        fee,
        deadline: u64::MAX,
    })
}

impl Selection {
    fn terms(&self) -> Terms {
        Terms {
            owner: self.owner,
            governance: self.config.governance,
            token: self.config.token,
            fee: self.config.token_fee,
            at: self.at,
        }
    }

    // The generation belongs to this single vault. A lost client reply
    // requires refreshing neuron_exit; submitting an old generation never
    // authorizes a second debit, even if the remaining amount is sufficient.
    fn account(&self, data: &Data) -> Result<(Neuron, Vault, Option<Exit>), String> {
        let n = neuron_of(data, self.id).ok_or("unknown neuron")?;
        if n.owner != self.owner || !crate::valid_id(self.owner) {
            return Err("not neuron owner".into());
        }
        let account = vault(data, &n);
        let prior = account.last(data);
        let generation = match &prior {
            Some(exit) => {
                let (saved, generation) = identity(exit.intent.key)?;
                if saved != account {
                    return Err("wrong withdrawal account".into());
                }
                generation
            }
            None => 0,
        };
        if generation != self.generation {
            return Err("stale withdrawal generation".into());
        }
        Ok((n, account, prior))
    }

    fn offer(&self, data: &Data) -> Result<Offer, String> {
        let (n, account, prior) = self.account(data)?;
        let terms = self.terms();
        let surplus = match &self.request {
            Request::Payout { .. } => None,
            Request::ChildSurplus { balance } => {
                if !matches!(account, Vault::Child(_)) {
                    return Err("use refund_unstaked for the primary account".into());
                }
                Some(*balance)
            }
        };
        // Apply the original lock, pending payment, fee and charge rules
        // before selecting a portion. A fee sweep is a separate payment
        // and must never be redirected to the selected recipient.
        let mut i = quote(terms, Some(&n), prior.as_ref(), surplus)?;
        let generation = identity(i.key)?.1;
        i.from = account.source(data)?;
        let mut partial = false;
        if let Request::Payout { gross, recipient } = &self.request {
            let available = n.stake.checked_sub(n.fees).ok_or("fee exceeds stake")?;
            let amount = gross.unwrap_or(available);
            if amount <= terms.fee {
                return Err("withdrawal must be above fee".into());
            }
            let rest = available
                .checked_sub(amount)
                .ok_or("withdrawal exceeds available stake")?;
            if rest != 0 && rest <= terms.fee {
                return Err("remaining stake must be zero or above fee".into());
            }
            partial = rest != 0;
            let (to, sub) = destination(&self.config, self.owner, recipient.clone())?;
            if !fees(i.key) {
                i.gross = amount;
                i.to = to;
                i.sub = sub;
                if to != self.owner || !i.sub.is_empty() {
                    i.key = Key::PrimaryPay(self.owner, generation);
                }
            }
        }
        if let Vault::Child(id) = account {
            i.key = if fees(i.key) {
                Key::ChildFees(id, generation)
            } else if extra(i.key) {
                Key::ChildExtra(id, generation)
            } else {
                Key::ChildPay(id, generation)
            };
        }
        Ok(Offer {
            intent: i,
            paired: prior.as_ref().is_some_and(Exit::fee_paid),
            partial,
        })
    }
}

fn receipt(exit: &Exit, key: Key, p: &Payment) -> Result<Receipt, String> {
    if !exit.matches(key, p) || p.block.is_some() == p.failed {
        return Err("unconfirmed or mismatched stake payment".into());
    }
    Ok(p.block.map_or(Receipt::Declined, Receipt::Paid))
}

fn reserve_exit(
    tx: &mut Tx<'_>,
    terms: Terms,
    operation: u64,
    expected: u64,
    approved: Intent,
    previous: Option<Exit>,
) -> Result<Exit, String> {
    if !tx.plan.stats.live {
        return Err("governance inactive".into());
    }
    let account = identity(approved.key)?.0;
    if account
        .member(tx.data)
        .is_some_and(|n| maturity::merge::pending(tx.data, n.id))
    {
        return Err("maturity merge in progress".into());
    }
    if matches!(approved.key, Key::Extra(..)) {
        tx.consume_read(terms.owner, expected)?;
    } else if !extra(approved.key) {
        let mut n = account.member(tx.data).ok_or("no neuron")?;
        tx.bump_for(terms.owner, n.id, expected)?;
        n.withdrawing = true;
        tx.save(n);
    }
    Ok(Exit {
        intent: approved,
        governance: terms.governance,
        operation,
        reserved_at: terms.at,
        receipt: Receipt::Pending,
        paid: previous.and_then(|e| e.paid),
    })
}

pub(super) fn decide(tx: &mut Tx<'_>, change: &Change) -> Result<(), String> {
    let exit = match change {
        Change::Reserve {
            terms,
            operation,
            expected,
            intent,
            paired,
        } => {
            let previous = last(tx.data, terms.owner);
            let member = tx.member(terms.owner);
            let extra = matches!(intent.key, Key::Extra(..)).then_some(intent.gross);
            let approved = quote(*terms, member.as_ref(), previous.as_ref(), extra)?;
            if approved != *intent || *paired != previous.as_ref().is_some_and(Exit::fee_paid) {
                return Err("stale stake payment terms".into());
            }
            reserve_exit(tx, *terms, *operation, *expected, approved, previous)?
        }
        Change::Selected {
            selection,
            operation,
            epoch,
            offer,
        } => {
            let approved = selection.offer(tx.data)?;
            if approved != *offer {
                return Err("stale stake payment terms".into());
            }
            let terms = selection.terms();
            let previous = identity(approved.intent.key)?.0.last(tx.data);
            reserve_exit(tx, terms, *operation, *epoch, approved.intent, previous)?
        }
        Change::Settle { key, payment, at } | Change::SettleAndRevoke { key, payment, at } => {
            let (account, _) = identity(*key)?;
            let mut exit = account.last(tx.data).ok_or("missing stake payment")?;
            let result = receipt(&exit, *key, payment)?;
            let member = account.member(tx.data);
            if *at < exit.reserved_at || !exit.held(tx.data, account, member.as_ref()) {
                return Err("no matching withdrawal hold".into());
            }
            let mut revoked = false;
            if !extra(*key) {
                let mut n = member.ok_or("missing withdrawing neuron")?;
                if !payment.failed {
                    if fees(*key) {
                        n.stake = n.stake.checked_sub(n.fees).ok_or("fee exceeds stake")?;
                        n.fees = 0;
                    } else if payout(*key) {
                        if n.stake == payment.gross {
                            maturity::release(tx, &n, *at);
                            revoked = motion_key::clear_on_exit(tx, n.id)?;
                            permissions::exit(tx, n.id);
                            tx.detach(&mut n);
                            n.unlock = 0;
                            n.delay = 0;
                            n.since = 0;
                            exit.paid = Some(*key);
                        } else {
                            // A partial payout keeps the same unlocked seat,
                            // following relations and motion key.
                            exit.paid = None;
                        }
                        n.stake = n
                            .stake
                            .checked_sub(payment.gross)
                            .ok_or("withdrawal exceeds stake")?;
                    } else {
                        return Err("withdrawal amount changed".into());
                    }
                }
                // A confirmed fee sweep retains the lock on the account
                // until the independently authorized paired payout.
                n.withdrawing = fees(*key) && !payment.failed;
                tx.save(n);
            }
            if revoked != matches!(change, Change::SettleAndRevoke { .. }) {
                return Err("stale motion key reservation".into());
            }
            exit.receipt = result;
            exit
        }
    };
    tx.plan.exit.0 = Some(exit);
    Ok(())
}

fn authorized(data: &Data, entry: &Entry) -> bool {
    let Ok((account, _)) = identity(entry.key) else {
        return false;
    };
    let Some(exit) = account.last(data) else {
        return false;
    };
    matches!(entry.flow, Flow::Payment(_))
        && exit.matches(entry.key, &entry.payment)
        && entry.deadline == exit.intent.deadline
        && !matches!(account,Vault::Primary(owner) if data.reads.contains_key(&owner))
        && exit.held(data, account, account.member(data).as_ref())
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    /// The operation binds the generation and account, including a surplus
    /// return before the primary owner has ever claimed a seat. The regular
    /// payment authorizer separately rechecks the exact outstanding hold.
    pub(crate) fn owns_exit(&self, key: Key, owner: Principal) -> cdk_rsx_reactor::Result<bool> {
        self.select(|data| match identity(key) {
            Ok((Vault::Primary(p), _)) => p == owner,
            Ok((Vault::Child(id), _)) => neuron_of(data, id).is_some_and(|n| n.owner == owner),
            Err(_) => false,
        })
    }

    /// A ledger receipt can reach the journal before the accounting step.
    /// Authority remains tied to the pending council hold until that step.
    pub(crate) fn authorizes_exit(&self, entry: &Entry) -> cdk_rsx_reactor::Result<bool> {
        self.select(|data| authorized(data, entry))
    }
}

impl View<'_, Scope<'_>> {
    /// Called only with the result authenticated by the funds journal. A Takt
    /// Local retry after a retained write must not consume a second reservation.
    pub(crate) fn settle_payment(
        &self,
        log: Log<'_, '_>,
        key: &Key,
        payment: &Payment,
        at: u64,
    ) -> cdk_rsx_reactor::Result<Result<(), String>> {
        let (account, generation) = match identity(*key) {
            Ok(v) => v,
            Err(e) => return Ok(Err(e)),
        };
        if let Some(exit) = self.select(|data| account.last(data))? {
            // No later generation can start while its predecessor is unresolved.
            if identity(exit.intent.key).is_ok_and(|(_, next)| generation < next) {
                return Ok(Ok(()));
            }
            if exit.receipt != Receipt::Pending {
                return Ok(receipt(&exit, *key, payment).and_then(|current| {
                    if current == exit.receipt {
                        Ok(())
                    } else {
                        Err("conflicting stake receipt".into())
                    }
                }));
            }
        }
        let action = if payout(*key)
            && !payment.failed
            && self.select(|data| {
                account.member(data).is_some_and(|n| {
                    n.stake == payment.gross && motion_key::assigned_neuron(data, n.id)
                })
            })? {
            Change::SettleAndRevoke {
                key: *key,
                payment: payment.clone(),
                at,
            }
        } else {
            Change::Settle {
                key: *key,
                payment: payment.clone(),
                at,
            }
        };
        let delta = if payout(*key) && !payment.failed {
            self.select(|data| {
                account
                    .member(data)
                    .filter(|n| n.stake == payment.gross)
                    .map_or(0, |n| -permissions::slots(data, n.id))
            })?
        } else {
            0
        };
        Ok(self
            .dispatch(
                log,
                &permissions::checked(Command::Exit(action), None, delta),
            )?
            .map(|_| ()))
    }
}

#[cdk_rsx::dto]
pub struct StakeExit {
    pub stage: String,
    pub generation: u64,
    pub execution: u64,
    pub operation_id: u64,
    pub block: Option<u64>,
    pub failed: bool,
}

fn execution(key: Key) -> Option<u64> {
    let entry = root::read(|app| app.funds().lookup(key))?;
    match entry.flow {
        Flow::Payment(id) => Some(id),
        _ => None,
    }
}

#[cdk_rsx::query]
fn stake_exit(owner: Principal) -> Option<StakeExit> {
    let (member, exit) = select(|data| (member_of(data, owner), last(data, owner)));
    let exit = exit?;
    let key = exit.intent.key;
    // Once a fresh stake is active, an old receipt cannot describe it.
    if !inactive(member.as_ref()) && (matches!(key, Key::Extra(..)) || exit.paid == Some(key)) {
        return None;
    }
    status(exit)
}

// Unlike the legacy primary view, return the last generation even after
// restaking, so a client can always supply the next expected generation.
#[cdk_rsx::query]
fn neuron_exit(id: u64) -> Option<StakeExit> {
    last_neuron_exit(id)
}

fn last_neuron_exit(id: u64) -> Option<StakeExit> {
    let exit = select(|d| vault(d, &neuron_of(d, id)?).last(d))?;
    status(exit)
}

fn status(exit: Exit) -> Option<StakeExit> {
    let key = exit.intent.key;
    let generation = identity(key).ok()?.1;
    let stage = if fees(key) {
        "Fees"
    } else if extra(key) {
        "Extra"
    } else {
        "Disburse"
    };
    Some(StakeExit {
        stage: stage.into(),
        generation,
        execution: execution(key)?,
        operation_id: exit.operation,
        // History reconciliation can precede the Takt accounting step. Show
        // only a receipt that has been applied to the stake itself.
        block: match exit.receipt {
            Receipt::Paid(block) => Some(block),
            _ => None,
        },
        failed: exit.receipt == Receipt::Declined,
    })
}

fn resume(key: Key) -> Result<u64, String> {
    execution(key).ok_or_else(|| "missing payment execution".into())
}

fn submit(c: &Network, owner: Principal, read: Option<(u64, u64)>) -> Result<u64, String> {
    let (member, prior, epoch) = select(|data| {
        (
            member_of(data, owner),
            last(data, owner),
            data.epoch.get(&owner).copied().unwrap_or_default(),
        )
    });
    if read.is_none()
        && let Some(key) = prior.as_ref().and_then(|e| e.payout_key(member.as_ref()))
    {
        return resume(key);
    }
    let terms = Terms {
        owner,
        governance: c.governance,
        token: c.token,
        fee: c.token_fee,
        at: crate::now(),
    };
    let intent = quote(
        terms,
        member.as_ref(),
        prior.as_ref(),
        read.map(|(_, balance)| balance),
    )?;
    let paired = prior.as_ref().is_some_and(Exit::fee_paid);
    let action = Change::Reserve {
        terms,
        operation: root::read(|app| app.funds().next_id()),
        expected: read.map_or(epoch, |(expected, _)| expected),
        intent: intent.clone(),
        paired,
    };
    dispatch(action, intent, false, None)
}

fn dispatch(
    action: Change,
    intent: Intent,
    partial: bool,
    auth: Option<Authority>,
) -> Result<u64, String> {
    root::with(|app| {
        // A normal refusal lets refund_unstaked release its pre-await read.
        // Trapping after the hold would roll back only the callback.
        if app.payment_queue_full()? {
            return Ok(Err("payment queue full".into()));
        }
        // Preflight the independent funds journal. A paired payout already
        // owns both slots from the fee sweep and can finish at capacity.
        let slots = app.funds().required_slots(intent.key)?;
        let headroom = if partial || extra(intent.key) {
            FUNDS_EXIT_SLOTS
        } else {
            0
        };
        // A paired payout consumes two previously reserved records. If
        // those records came from protected space, they are for a final
        // payment only. Never let a user turn them into repeat portions.
        if partial && !app.audit().available(Command::ID, COUNCIL_EXIT_SLOTS)? {
            return Ok(Err("history full, reserved outcomes only".into()));
        }
        if !app
            .audit()
            .available(crate::funds::Command::ID, slots + headroom)?
        {
            return Ok(Err("insufficient payment history capacity".into()));
        }
        app.council().dispatch(
            app.audit(),
            &permissions::checked(Command::Exit(action), auth, 0),
        )
    })?;
    // No await between the council hold, journal reservation and Takt start.
    // Roll back the entire IC message if a later owner refuses admission.
    Ok(crate::workflows::payment::start(intent).expect("stake payment admission failed"))
}

impl Selection {
    pub(super) fn delegated_payout(&self) -> Result<(u64, Principal), String> {
        if !matches!(self.request, Request::Payout { .. }) {
            return Err("only a stake payout may be delegated".into());
        }
        Ok((self.id, self.owner))
    }
}
fn selected(selection: Selection) -> Result<u64, String> {
    selected_as(selection, None)
}
fn selected_as(selection: Selection, auth: Option<Authority>) -> Result<u64, String> {
    let (offer, epoch) = select(|d| {
        (
            selection.offer(d),
            d.epoch.get(&selection.owner).copied().unwrap_or_default(),
        )
    });
    let offer = offer?;
    let intent = offer.intent.clone();
    let partial = offer.partial;
    let action = Change::Selected {
        selection,
        operation: root::read(|app| app.funds().next_id()),
        epoch,
        offer,
    };
    dispatch(action, intent, partial, auth)
}

/// The amount includes the transfer fee. If a rejection charge is due,
/// first settle that separate payment and refresh the generation.
#[cdk_rsx::update]
fn disburse_neuron(
    id: u64,
    gross: Option<u64>,
    expected_generation: u64,
    recipient: Option<Recipient>,
) -> Result<u64, String> {
    submit_payout(id, gross, expected_generation, recipient)
}

/// Return the exact stage and generation in the same message as admission.
/// A Fees receipt never means that the recipient has been paid.
#[cdk_rsx::update]
fn disburse_neuron_with_receipt(
    id: u64,
    gross: Option<u64>,
    expected_generation: u64,
    recipient: Option<Recipient>,
) -> Result<StakeExit, String> {
    let run = submit_payout(id, gross, expected_generation, recipient)?;
    let ticket = last_neuron_exit(id).expect("missing reserved withdrawal");
    assert_eq!(ticket.execution, run, "withdrawal reservation mismatch");
    Ok(ticket)
}

fn submit_payout(
    id: u64,
    gross: Option<u64>,
    expected_generation: u64,
    recipient: Option<Recipient>,
) -> Result<u64, String> {
    selected(Selection {
        config: crate::live()?,
        id,
        owner: crate::caller(),
        generation: expected_generation,
        request: Request::Payout { gross, recipient },
        at: crate::now(),
    })
}

/// Child accounts cannot be reused for a new stake. Check the same
/// generation and inactivity both before and after the balance read.
/// A concurrent successful reservation advances this generation even
/// if the outgoing transfer later fails.
#[cdk_rsx::update]
async fn refund_child_unstaked(id: u64, expected_generation: u64) -> Result<u64, String> {
    let mut selection = Selection {
        config: crate::live()?,
        id,
        owner: crate::caller(),
        generation: expected_generation,
        request: Request::ChildSurplus { balance: 0 },
        at: crate::now(),
    };
    let from = select(|d| {
        let (n, account, previous) = selection.account(d)?;
        if !matches!(account, Vault::Child(_)) {
            return Err("use refund_unstaked for the primary account".into());
        }
        if !inactive(Some(&n))
            || previous
                .as_ref()
                .is_some_and(|e| e.receipt == Receipt::Pending || e.fee_paid())
        {
            return Err("stake or withdrawal in progress".into());
        }
        account.source(d)
    })?;
    let balance =
        ledger::balance(selection.config.token, selection.config.governance, from).await?;
    selection.request = Request::ChildSurplus { balance };
    selection.at = crate::now();
    selected(selection)
}

/// Returns the current payment execution. If it sweeps fees, a subsequent
/// submission after confirmation starts the distinct payment to the owner.
#[cdk_rsx::update]
fn disburse() -> Result<u64, String> {
    submit(&crate::live()?, crate::caller(), None)
}

#[cdk_rsx::update]
async fn refund_unstaked() -> Result<u64, String> {
    let c = crate::live()?;
    let owner = crate::caller();
    let (member, prior) = select(|data| (member_of(data, owner), last(data, owner)));
    if !inactive(member.as_ref()) {
        return Err("stake or withdrawal in progress".into());
    }
    if let Some(exit) = prior
        && exit.receipt == Receipt::Pending
        && matches!(exit.intent.key, Key::Extra(..))
    {
        return resume(exit.intent.key);
    }
    // This quote can only reject work. A concurrent debit may invalidate
    // it. The amount passed to submit comes from a second, locked read.
    if ledger::balance(c.token, c.governance, ledger::staking(owner)).await? <= c.token_fee {
        return Err("balance must be above fee".into());
    }
    root::with(|app| {
        if app.payment_queue_full()? {
            return Ok(Err("payment queue full".to_string()));
        }
        // The Council records read, reserve and settle. Funds records
        // hold and finish. Admission rechecks both after the next await.
        if !app.audit().available(Command::ID, COUNCIL_EXIT_SLOTS + 3)? {
            return Ok(Err("history full, reserved outcomes only".to_string()));
        }
        if !app
            .audit()
            .available(crate::funds::Command::ID, FUNDS_EXIT_SLOTS + 2)?
        {
            return Ok(Err("insufficient payment history capacity".to_string()));
        }
        Ok(Ok(()))
    })?;
    let expected = super::begin_read(owner)?;
    let result = ledger::balance(c.token, c.governance, ledger::staking(owner))
        .await
        .and_then(|balance| submit(&c, owner, Some((expected, balance))));
    if result.is_err() {
        super::release_read(owner, expected);
    }
    result
}

#[cfg(test)]
#[path = "exits_tests.rs"]
mod tests;

#[cdk_rsx::update]
fn disburse_as_delegate(
    id: u64,
    revision: u64,
    gross: Option<u64>,
    expected_generation: u64,
    recipient: Option<Recipient>,
) -> Result<StakeExit, String> {
    let a = permissions::authority(id, revision, permissions::DISBURSE)?;
    let run = selected_as(
        Selection {
            config: crate::live()?,
            id,
            owner: a.owner,
            generation: expected_generation,
            request: Request::Payout { gross, recipient },
            at: crate::now(),
        },
        Some(a),
    )?;
    let ticket = last_neuron_exit(id).expect("missing reserved withdrawal");
    assert_eq!(ticket.execution, run, "withdrawal reservation mismatch");
    Ok(ticket)
}
