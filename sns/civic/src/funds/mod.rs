//! Durable authorization and receipt journal shared by payment and settlement.
//! The caller of reserve checks the business entitlement in the same turn.
//! Only private workflow handlers can report a direct ledger outcome.
use crate::{
    ledger::{self, Payment},
    root,
    rows::{pack, unpack},
    types::Network,
};
use cdk_rsx::Principal;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_reactor::Result as StoreResult;
use memory::current::Data;
use serde::{Deserialize, Serialize};

crate::owner!(funds, Funds, 3);

const SECOND: u64 = 1_000_000_000;
const BACKOFF_NS: u64 = 300 * SECOND;
pub(crate) const REPLAY_WINDOW_NS: u64 = 23 * 3600 * SECOND;

#[repr(C, u8)]
#[derive(
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Debug,
    Serialize,
    Deserialize,
    NyxusData,
    cdk_rsx_memory_abi::Tagged,
)]
pub(crate) enum Key {
    Refund(Principal, u64) = 0,
    Disburse(Principal, u64) = 1,
    Fees(Principal, u64) = 2,
    Extra(Principal, u64) = 3,
    Grant(u64) = 4,
    Residue = 5,
    Fund(Principal) = 6,
    Sweep(Principal) = 7,
}

// Keep Key above byte-for-byte identical for the retained V1 index.
// Postcard values inside the existing record tree use ordinals 0..=7.
// Append extensions here without changing their original meaning.
#[repr(C, u8)]
#[derive(
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Debug,
    Serialize,
    Deserialize,
    NyxusData,
    cdk_rsx_memory_abi::Tagged,
)]
pub(crate) enum Route {
    Refund(Principal, u64) = 0,
    Disburse(Principal, u64) = 1,
    Fees(Principal, u64) = 2,
    Extra(Principal, u64) = 3,
    Grant(u64) = 4,
    Residue = 5,
    Fund(Principal) = 6,
    Sweep(Principal) = 7,
    Split(Principal, u64) = 8,
    ChildFees(u64, u64) = 9,
    ChildPay(u64, u64) = 10,
    Maturity(u64, u64) = 11,
    ChildExtra(u64, u64) = 12,
    PrimaryPay(Principal, u64) = 13,
}

// Retain the existing stable key layout. Old payouts have a bounded
// neuron ID, so a tagged ID can never alias a delayed payout.
const MERGE_DOMAIN: u64 = 1 << 63;
const _: () = assert!(crate::types::MAX_NEURONS < MERGE_DOMAIN);
impl Route {
    pub(crate) fn is_exit(self) -> bool {
        matches!(
            self,
            Self::Fees(..)
                | Self::Disburse(..)
                | Self::Extra(..)
                | Self::PrimaryPay(..)
                | Self::ChildFees(..)
                | Self::ChildPay(..)
                | Self::ChildExtra(..)
        )
    }

    pub(crate) fn merge(id: u64, request: u64) -> Self {
        assert!(valid_position(id) && request != 0);
        Self::Maturity(MERGE_DOMAIN | id, request)
    }

    pub(crate) fn merge_parts(self) -> Option<(u64, u64)> {
        let Self::Maturity(tag, request) = self else {
            return None;
        };
        let id = tag ^ MERGE_DOMAIN;
        (valid_position(id) && request != 0).then_some((id, request))
    }

    fn swap_route(self) -> bool {
        matches!(
            self,
            Self::Refund(..) | Self::Residue | Self::Fund(_) | Self::Sweep(_)
        )
    }

    fn original(self) -> Option<Key> {
        match self {
            Self::Refund(p, n) => Some(Key::Refund(p, n)),
            Self::Disburse(p, n) => Some(Key::Disburse(p, n)),
            Self::Fees(p, n) => Some(Key::Fees(p, n)),
            Self::Extra(p, n) => Some(Key::Extra(p, n)),
            Self::Grant(n) => Some(Key::Grant(n)),
            Self::Residue => Some(Key::Residue),
            Self::Fund(p) => Some(Key::Fund(p)),
            Self::Sweep(p) => Some(Key::Sweep(p)),
            _ => None,
        }
    }

    fn counterpart(self) -> Option<Self> {
        match self {
            Self::Disburse(p, n) => Some(Self::PrimaryPay(p, n)),
            Self::PrimaryPay(p, n) => Some(Self::Disburse(p, n)),
            _ => None,
        }
    }
}

pub(crate) fn convert<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v1::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, memory::v3::Memory>> {
    up.convert(
        old,
        &memory::v1::KEY,
        &memory::v3::KEY,
        |_, data| Ok(data.into()),
        |_, (), ()| Ok(()),
    )
}

pub(crate) fn convert_v2<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v2::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, memory::v3::Memory>> {
    up.convert(
        old,
        &memory::v2::KEY,
        &memory::v3::KEY,
        |_, data| Ok(data.into()),
        |_, (), ()| Ok(()),
    )
}

impl From<memory::v2::Data> for Data {
    fn from(old: memory::v2::Data) -> Self {
        Self {
            last_id: old.last_id,
            records: old.records,
            latest: old.latest,
            first: old.first,
            receipts: old.receipts,
            added: old.added,
            booked: old.booked,
            scans: Default::default(),
        }
    }
}

impl From<memory::v1::Data> for Data {
    fn from(old: memory::v1::Data) -> Self {
        Self {
            last_id: old.last_id,
            records: old.records,
            latest: old.latest,
            first: old.first,
            receipts: old.receipts,
            added: Default::default(),
            booked: Default::default(),
            scans: Default::default(),
        }
    }
}

#[repr(C, u8)]
#[derive(
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Debug,
    Serialize,
    Deserialize,
    NyxusData,
    cdk_rsx_memory_abi::Tagged,
)]
pub(crate) enum Flow {
    Payment(u64) = 0,
    Settlement(u64) = 1,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Intent {
    pub key: Route,
    pub ledger: Principal,
    pub from: Vec<u8>,
    pub to: Principal,
    pub sub: Vec<u8>,
    pub gross: u64,
    pub fee: u64,
    /// Exclusive deadline in seconds. Creation time and retry clocks are nanoseconds.
    pub deadline: u64,
}

impl Intent {
    pub(crate) fn validate(
        &self,
        cfg: &Network,
        sender: Principal,
        now_ns: u64,
    ) -> Result<(), String> {
        if matches!(self.key, Route::Grant(_)) && cfg.is_civic_service(self.to) {
            return Err("protected grant recipient".into());
        }
        if cfg.index == Some(self.to) {
            return Err("protected index recipient".into());
        }
        self.validate_route(cfg, sender, now_ns)
    }

    // Historical records remain eligible for exact ledger evidence. This
    // alone must never authorize a new hold, dispatch or manual retry.
    fn validate_route(&self, cfg: &Network, sender: Principal, now_ns: u64) -> Result<(), String> {
        if now_ns / SECOND >= self.deadline {
            return Err("expired payment authorization".into());
        }
        let token = self.ledger == cfg.token;
        let icp = self.ledger == cfg.icp;
        let gov = sender == cfg.governance;
        let treasury = self.to == cfg.governance;
        let mint = ledger::mint();
        let issuance = matches!(self.key, Route::Maturity(..));
        let fee_ok = if issuance {
            gov && token && self.fee == 0 && self.from == mint
        } else {
            self.fee != 0
                && self.from != mint
                && (token && self.fee == cfg.token_fee || icp && self.fee == cfg.icp_fee)
        };
        if !fee_ok || self.gross <= self.fee {
            return Err("unexpected ledger, fee or gross payment".into());
        }
        // Sending to an issuer destroys the funds. The local ICP ledger
        // and original CIV ledger use the same fixed default account.
        if (token && treasury && self.sub == mint)
            || (self.sub.is_empty() && self.to == ledger::fixed_issuer())
        {
            return Err("issuer cannot receive a payment".into());
        }
        let swap = sender == cfg.swap;
        let default = self.sub.is_empty();
        let member_destination = !treasury && (default || nonzero_account(&self.sub));
        // Child positions and split parents are identified in the Council
        // hold. Its authorizer compares the exact source before every send.
        let vault = gov && token && nonzero_account(&self.from) && !issuance;
        let permitted = match self.key {
            Route::Grant(_) => gov && self.from.is_empty() && default && !treasury,
            Route::Residue => swap && token && self.from.is_empty() && treasury && default,
            Route::Refund(p, _) => {
                swap && icp && self.from == ledger::escrow(p) && self.to == p && default
            }
            Route::Fund(p) => {
                swap && token
                    && crate::valid_id(p)
                    && self.from.is_empty()
                    && treasury
                    && self.sub == ledger::staking(p)
            }
            Route::Sweep(p) => {
                swap && icp
                    && crate::valid_id(p)
                    && self.from == ledger::escrow(p)
                    && treasury
                    && default
            }
            Route::Fees(p, _) => {
                gov && token
                    && crate::valid_id(p)
                    && self.from == ledger::staking(p)
                    && treasury
                    && default
            }
            Route::Disburse(p, _) | Route::Extra(p, _) => {
                gov && token && self.from == ledger::staking(p) && self.to == p && default
            }
            Route::PrimaryPay(owner, generation) => {
                vault
                    && generation > 0
                    && crate::valid_id(owner)
                    && self.from == ledger::staking(owner)
                    && member_destination
            }
            Route::ChildFees(id, generation) => {
                vault && valid_position(id) && generation > 0 && treasury && default
            }
            Route::ChildPay(id, generation) => {
                vault && valid_position(id) && generation > 0 && member_destination
            }
            Route::ChildExtra(id, generation) => {
                vault && valid_position(id) && generation > 0 && !treasury && default
            }
            Route::Split(owner, memo) => {
                vault
                    && crate::valid_id(owner)
                    && treasury
                    && self.sub == ledger::child(owner, memo)
                    && self.sub != self.from
                    && nonzero_account(&self.sub)
                    && self.gross - self.fee >= crate::types::MIN_STAKE
            }
            Route::Maturity(..) if self.key.merge_parts().is_some() => {
                treasury
                    && nonzero_account(&self.sub)
                    && self.gross > cfg.token_fee
                    && self.deadline == u64::MAX
            }
            Route::Maturity(id, _) => {
                valid_position(id)
                    && member_destination
                    && self.deadline == u64::MAX
                    && u128::from(self.gross) * 95 / 100 >= u128::from(cfg.token_fee)
            }
        };
        if !permitted || !crate::valid_id(self.to) {
            return Err("unauthorized payment route".into());
        }
        Ok(())
    }
}

fn valid_position(id: u64) -> bool {
    (1..=crate::types::MAX_NEURONS).contains(&id)
}

fn nonzero_account(sub: &[u8]) -> bool {
    sub.len() == 32 && sub.iter().any(|b| *b != 0)
}

pub(crate) fn memo(id: u64) -> Vec<u8> {
    let mut memo = b"Civic-v1".to_vec();
    memo.extend_from_slice(&id.to_be_bytes());
    memo
}

/// The journal assigns the operation ID and timestamp in the same turn
/// that records the owner's hold. The caller also checks that ID and sender.
pub(crate) fn matches_payment(intent: &Intent, p: &Payment) -> bool {
    p.ledger == intent.ledger
        && p.from == intent.from
        && p.to == intent.to
        && p.sub == intent.sub
        && p.gross == intent.gross
        && p.fee == intent.fee
        && p.memo == memo(p.id)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Entry {
    pub key: Route,
    pub flow: Flow,
    pub payment: Payment,
    pub bytes: Vec<u8>,
    pub deadline: u64,
}

impl Entry {
    pub(crate) fn matches(&self, intent: &Intent) -> bool {
        let p = &self.payment;
        self.key == intent.key
            && self.deadline == intent.deadline
            && p.ledger == intent.ledger
            && p.from == intent.from
            && p.to == intent.to
            && p.sub == intent.sub
            && p.gross == intent.gross
            && p.fee == intent.fee
    }

    /// Recheck the stored route against this installation even on a
    /// manual replay. The actual send deadline is checked by payment rules.
    pub(crate) fn valid_route(&self, cfg: &Network) -> bool {
        (self.payment.block.is_some()
            || (cfg.index != Some(self.payment.to)
                && (!matches!(self.key, Route::Grant(_))
                    || !cfg.is_civic_service(self.payment.to))))
            && self.valid_receipt_route(cfg)
    }

    fn valid_receipt_route(&self, cfg: &Network) -> bool {
        let p = &self.payment;
        if p.memo != memo(p.id) {
            return false;
        }
        Intent {
            key: self.key,
            ledger: p.ledger,
            from: p.from.clone(),
            to: p.to,
            sub: p.sub.clone(),
            gross: p.gross,
            fee: p.fee,
            deadline: self.deadline,
        }
        .validate_route(cfg, p.sender, p.created_at_time)
        .is_ok()
    }

    fn terminal(&self) -> bool {
        self.payment.failed || self.payment.block.is_some()
    }
}

#[derive(Serialize)]
pub(crate) enum Command {
    Hold {
        id: u64,
        flow: Flow,
        sender: Principal,
        cfg: Network,
        intent: Intent,
        paired: bool,
        now_ns: u64,
    },
    Retry {
        id: u64,
        now_ns: u64,
    },
    Finish {
        id: u64,
        key: Route,
        flow: Flow,
        block: Option<u64>,
    },
    BookMaturity {
        cfg: Network,
        intent: Intent,
    },
    GovernanceRetry {
        id: u64,
        now_ns: u64,
    },
    // Append only. Existing actions retain their Postcard discriminants.
    CheckSettlement {
        id: u64,
        execution: u64,
        key: Route,
        cfg: Network,
        evidence: crate::history::exclusion::Exclusion,
        now_ns: u64,
    },
    BookMerge {
        cfg: Network,
        intent: Intent,
    },
    CheckMerge {
        id: u64,
        execution: u64,
        key: Route,
        cfg: Network,
        evidence: crate::history::exclusion::Exclusion,
        now_ns: u64,
    },
    CheckWithdrawal {
        id: u64,
        execution: u64,
        key: Route,
        cfg: Network,
        evidence: crate::history::exclusion::Exclusion,
        now_ns: u64,
    },
}

// A paired transfer uses one slot for admission and one for the final
// receipt. Both were already reserved when its prerequisite was accepted.
fn hold_slots(key: Route, paired: bool) -> u64 {
    match key {
        Route::Fund(_) | Route::Fees(..) | Route::ChildFees(..) => 4,
        Route::Sweep(_) => 0,
        Route::Disburse(..) | Route::PrimaryPay(..) | Route::ChildPay(..) | Route::Maturity(..)
            if paired =>
        {
            0
        }
        _ => 2,
    }
}

fn audit(command: &Command) -> (u8, u64, i32) {
    match command {
        Command::Hold {
            id, intent, paired, ..
        } => (1, *id, hold_slots(intent.key, *paired) as i32 - 1),
        Command::Retry { id, .. } => (2, *id, 0),
        Command::GovernanceRetry { id, .. } => (6, *id, 0),
        Command::CheckSettlement { id, evidence, .. } => {
            (if evidence.complete() { 8 } else { 7 }, *id, 0)
        }
        Command::Finish {
            id, block: Some(_), ..
        } => (3, *id, -1),
        Command::Finish {
            id,
            key,
            block: None,
            ..
        } => (
            4,
            *id,
            if matches!(key, Route::Fees(..) | Route::ChildFees(..)) {
                -3
            } else {
                -1
            },
        ),
        // The reservation commits to the complete intent, but publishes
        // no recipient, amount or private request ID in the envelope.
        Command::BookMaturity { .. } => (5, 0, 2),
        Command::BookMerge { .. } => (9, 0, 2),
        Command::CheckWithdrawal {
            id, key, evidence, ..
        } => {
            if !evidence.complete() {
                (12, *id, 0)
            } else {
                // A failed fee debit also frees its two reserved payout records.
                (
                    13,
                    *id,
                    if matches!(key, Route::Fees(..) | Route::ChildFees(..)) {
                        -3
                    } else {
                        -1
                    },
                )
            }
        }
        Command::CheckMerge { id, evidence, .. } => {
            if evidence.complete() {
                (11, *id, -1)
            } else {
                (10, *id, 0)
            }
        }
    }
}

impl Data {
    fn get(&self, id: u64) -> Option<Entry> {
        self.records.get(&id).map(|row| unpack(row))
    }

    fn latest_id(&self, key: Route) -> Option<u64> {
        match key.original() {
            Some(original) => self.latest.get(&original),
            None => self.added.get(&key),
        }
        .copied()
    }

    fn lookup(&self, key: Route) -> Option<Entry> {
        self.latest_id(key)
            .map(|id| self.get(id).expect("dangling payment key"))
    }

    fn fee_before(&self, key: Route) -> Option<Entry> {
        let prerequisite = match key {
            Route::Disburse(owner, n) | Route::PrimaryPay(owner, n) => {
                Route::Fees(owner, n.checked_sub(1)?)
            }
            Route::ChildPay(id, n) => Route::ChildFees(id, n.checked_sub(1)?),
            _ => return None,
        };
        self.lookup(prerequisite)
            .filter(|e| e.payment.block.is_some())
    }

    fn paired(&self, key: Route) -> bool {
        if let Route::Maturity(id, request) = key {
            return self.booked.contains_key(&[id, request]);
        }
        self.latest_id(key).is_none()
            && key
                .counterpart()
                .and_then(|other| self.latest_id(other))
                .is_none()
            && self.fee_before(key).is_some()
    }

    fn pending(&self, id: u64) -> Result<Entry, String> {
        let entry = self.get(id).ok_or("missing payment")?;
        if entry.terminal() {
            return Err("payment already finalized".into());
        }
        Ok(entry)
    }
}

enum Plan {
    Scan(u64, [u64; 3]),
    Write(Entry),
    Book([u64; 2], Intent),
}

fn decide(data: &Data, command: &Command) -> Result<Plan, String> {
    match *command {
        Command::BookMerge {
            ref cfg,
            ref intent,
        }
        | Command::BookMaturity {
            ref cfg,
            ref intent,
        } => {
            let Route::Maturity(neuron, request) = intent.key else {
                return Err("only a maturity claim can book mint capacity".into());
            };
            if matches!(command, Command::BookMerge { .. }) != intent.key.merge_parts().is_some() {
                return Err("wrong maturity booking purpose".into());
            }
            intent.validate(cfg, cfg.governance, 0)?;
            let index = [neuron, request];
            if data.booked.contains_key(&index) || data.latest_id(intent.key).is_some() {
                return Err("maturity request already booked".into());
            }
            Ok(Plan::Book(index, intent.clone()))
        }
        Command::Hold {
            id,
            flow,
            sender,
            ref cfg,
            ref intent,
            paired,
            now_ns,
        } => {
            if Some(id) != data.last_id.checked_add(1) {
                return Err("unexpected payment ID".into());
            }
            intent.validate(cfg, sender, now_ns)?;
            if paired != data.paired(intent.key) {
                return Err("unmatched fee reservation".into());
            }
            // A legacy full exit and an explicit destination cannot
            // consume the same generation or its prior fee reservation.
            if intent
                .key
                .counterpart()
                .and_then(|other| data.latest_id(other))
                .is_some()
            {
                return Err("exit generation already reserved".into());
            }
            let prior = data.lookup(intent.key);
            if let Some(old) = prior.as_ref()
                && (!old.payment.failed || !old.matches(intent))
            {
                return Err("payment key already reserved or changed".into());
            }
            if let Route::Maturity(neuron, request) = intent.key {
                if prior.is_some() && intent.key.merge_parts().is_some() {
                    // A refused merge has already returned its hold to free
                    // maturity. A new request must spend a fresh revision.
                    return Err("merge authorization consumed".into());
                }
                // Initial admission consumes exactly this booked pair.
                // A conclusive decline can retry with the same terms only.
                if prior.is_none()
                    && !data
                        .booked
                        .get(&[neuron, request])
                        .is_some_and(|row| unpack::<Intent>(row) == *intent)
                {
                    return Err("missing or changed maturity reservation".into());
                }
            } else if paired
                && !data.fee_before(intent.key).is_some_and(|entry| {
                    entry.payment.from == intent.from && entry.payment.ledger == intent.ledger
                })
            {
                return Err("fee source differs from payout".into());
            }
            let first = data.first.get(&flow);
            match (intent.key, flow) {
                (Route::Sweep(owner), Flow::Settlement(_)) => {
                    let fund = first
                        .and_then(|id| data.get(*id))
                        .ok_or("missing funding")?;
                    if fund.key != Route::Fund(owner) || fund.payment.block.is_none() {
                        return Err("missing matching funding receipt".into());
                    }
                }
                (Route::Fund(_), Flow::Settlement(_)) if first.is_none() => {}
                (Route::Fund(_) | Route::Sweep(_), _) => return Err("invalid settlement".into()),
                (_, Flow::Payment(_)) if first.is_none() => {}
                _ => return Err("invalid or reused payment workflow".into()),
            }
            let payment = Payment {
                id,
                ledger: intent.ledger,
                sender,
                from: intent.from.clone(),
                to: intent.to,
                sub: intent.sub.clone(),
                gross: intent.gross,
                fee: intent.fee,
                memo: memo(id),
                created_at_time: now_ns,
                attempts: 1,
                last_attempt: now_ns,
                block: None,
                failed: false,
            };
            let bytes = ledger::encode(&payment)?;
            Ok(Plan::Write(Entry {
                key: intent.key,
                flow,
                payment,
                bytes,
                deadline: intent.deadline,
            }))
        }
        Command::CheckMerge {
            id,
            execution,
            key,
            ref cfg,
            ref evidence,
            now_ns,
        }
        | Command::CheckWithdrawal {
            id,
            execution,
            key,
            ref cfg,
            ref evidence,
            now_ns,
        } => {
            let mut entry = data.pending(id)?;
            let p = &entry.payment;
            if entry.flow != Flow::Payment(execution)
                || entry.key != key
                || match command {
                    Command::CheckWithdrawal { .. } => !key.is_exit() || p.is_mint(),
                    _ => key.merge_parts().is_none() || !p.is_mint(),
                }
                || !entry.valid_route(cfg)
                || p.id != id
                || p.attempts == 0
                || p.sender != cfg.governance
                || p.ledger != cfg.token
                || entry.bytes != ledger::encode(p)?
                || now_ns.saturating_sub(p.created_at_time) < REPLAY_WINDOW_NS
            {
                return Err("invalid or unexpired governance history route".into());
            }
            let cursor = evidence.check(p, data.scans.get(&id).copied())?;
            if !evidence.complete() {
                return Ok(Plan::Scan(id, cursor));
            }
            // All attempts used this same timestamp. Close that authorization
            // permanently. A later request needs a new generation or revision.
            entry.payment.failed = true;
            Ok(Plan::Write(entry))
        }
        Command::CheckSettlement {
            id,
            execution,
            key,
            ref cfg,
            ref evidence,
            now_ns,
        } => {
            let mut entry = data.pending(id)?;
            if entry.flow != Flow::Settlement(execution)
                || entry.key != key
                || !matches!(key, Route::Fund(_) | Route::Sweep(_))
                || !entry.valid_route(cfg)
                || entry.deadline != u64::MAX
                || entry.bytes != ledger::encode(&entry.payment)?
            {
                return Err("invalid settlement history route".into());
            }
            let p = &mut entry.payment;
            if now_ns.saturating_sub(p.created_at_time) < REPLAY_WINDOW_NS {
                return Err("settlement retry window is still open".into());
            }
            let next = evidence.check(p, data.scans.get(&id).copied())?;
            if !evidence.complete() {
                return Ok(Plan::Scan(id, next));
            }
            // The prior timestamp can no longer yield a debit. The same
            // obligation keeps its ID, memo, route, terms and reservation.
            p.attempts = p.attempts.checked_add(1).ok_or("retry count exhausted")?;
            p.created_at_time = now_ns;
            p.last_attempt = now_ns;
            entry.bytes = ledger::encode(p)?;
            Ok(Plan::Write(entry))
        }
        Command::Retry { id, now_ns } | Command::GovernanceRetry { id, now_ns } => {
            let mut entry = data.pending(id)?;
            if entry.key.swap_route() != matches!(command, Command::Retry { .. }) {
                return Err("wrong payment retry reserve".into());
            }
            let p = &mut entry.payment;
            if now_ns / SECOND >= entry.deadline
                || now_ns.saturating_sub(p.created_at_time) >= REPLAY_WINDOW_NS
            {
                return Err("retry expired, reconcile from ledger history".into());
            }
            if now_ns.saturating_sub(p.last_attempt) < BACKOFF_NS {
                return Err("awaiting callback or retry delay".into());
            }
            p.attempts = p.attempts.checked_add(1).ok_or("retry count exhausted")?;
            p.last_attempt = now_ns;
            Ok(Plan::Write(entry))
        }
        Command::Finish {
            id,
            key,
            flow,
            block,
        } => {
            let mut entry = data.pending(id)?;
            if entry.flow != flow || entry.key != key {
                return Err("wrong payment workflow".into());
            }
            // A later rejection says nothing about an earlier unanswered call.
            if block.is_none()
                && (entry.payment.attempts != 1 || matches!(flow, Flow::Settlement(_)))
            {
                return Err("payment still held pending exact ledger history".into());
            }
            if let Some(index) = block
                && data.receipts.contains_key(&(entry.payment.ledger, index))
            {
                return Err("ledger block already credited".into());
            }
            entry.payment.block = block;
            entry.payment.failed = block.is_none();
            Ok(Plan::Write(entry))
        }
    }
}

fn apply(data: &mut Data, plan: Plan) {
    let entry = match plan {
        Plan::Scan(id, cursor) => {
            data.scans.insert(id, cursor);
            return;
        }
        Plan::Book(key, intent) => {
            assert!(data.booked.insert(key, pack(&intent)).is_none());
            return;
        }
        Plan::Write(entry) => entry,
    };
    let id = entry.payment.id;
    if (matches!(entry.flow, Flow::Settlement(_))
        || entry.key.merge_parts().is_some()
        || entry.key.is_exit())
        && id <= data.last_id
    {
        data.scans.remove(&id);
    }
    if id > data.last_id {
        data.last_id = id;
        match entry.key.original() {
            Some(key) => {
                data.latest.insert(key, id);
            }
            None => {
                data.added.insert(entry.key, id);
            }
        }
        if let Route::Maturity(neuron, request) = entry.key {
            data.booked.remove(&[neuron, request]);
        }
        data.first.entry(entry.flow).or_insert(id);
    }
    if let Some(index) = entry.payment.block {
        data.receipts.insert((entry.payment.ledger, index), id);
    }
    data.records.insert(id, pack(&entry));
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    pub(crate) fn get(&self, id: u64) -> StoreResult<Option<Entry>> {
        self.select(|d| d.get(id))
    }

    pub(crate) fn scan(&self, id: u64) -> StoreResult<Option<[u64; 3]>> {
        self.select(|d| d.scans.get(&id).copied())
    }

    pub(crate) fn lookup(&self, key: Route) -> StoreResult<Option<Entry>> {
        self.select(|d| d.lookup(key))
    }

    pub(crate) fn by_execution(&self, id: u64) -> StoreResult<Option<Entry>> {
        self.select(|d| d.first.get(&Flow::Payment(id)).and_then(|id| d.get(*id)))
    }

    pub(crate) fn required_slots(&self, key: Route) -> StoreResult<u64> {
        self.select(|d| hold_slots(key, d.paired(key)))
    }

    pub(crate) fn next_id(&self) -> StoreResult<u64> {
        self.select(|d| d.last_id.checked_add(1).expect("payment ID exhausted"))
    }
}

impl View<'_, cdk_rsx_store::Scope<'_>> {
    // Called in the same turn as a newly accepted Council maturity
    // request. Neither owner may commit its portion in isolation.
    pub(crate) fn book_maturity(
        &self,
        log: crate::audit::Log<'_, '_>,
        cfg: &Network,
        intent: Intent,
    ) -> StoreResult<Result<(), String>> {
        use crate::audit::{FUNDS_EXIT_SLOTS, Record};
        if !log.available(Command::ID, FUNDS_EXIT_SLOTS + 3)? {
            return Ok(Err("insufficient mint history capacity".into()));
        }
        let cfg = cfg.clone();
        let cmd = if intent.key.merge_parts().is_some() {
            Command::BookMerge { cfg, intent }
        } else {
            Command::BookMaturity { cfg, intent }
        };
        Ok(self.dispatch(log, &cmd)?.map(|_| ()))
    }

    pub(crate) fn commit(
        &self,
        log: crate::audit::Log<'_, '_>,
        cmd: Command,
    ) -> StoreResult<Result<Entry, String>> {
        let id = audit(&cmd).1;
        match self.dispatch(log, &cmd)? {
            Ok(_) => Ok(Ok(self.get(id)?.expect("committed payment missing"))),
            Err(reason) => Ok(Err(reason)),
        }
    }

    pub(crate) fn reserve(
        &self,
        log: crate::audit::Log<'_, '_>,
        cfg: &Network,
        intent: Intent,
        flow: Flow,
        now_ns: u64,
    ) -> StoreResult<Result<Entry, String>> {
        if let Some(old) = self.lookup(intent.key)?
            && old.flow == flow
            && old.matches(&intent)
        {
            return Ok(Ok(old));
        }
        self.commit(
            log,
            Command::Hold {
                id: self.next_id()?,
                sender: cdk_rsx::api::canister_self(),
                paired: self.select(|d| d.paired(intent.key))?,
                cfg: cfg.clone(),
                intent,
                flow,
                now_ns,
            },
        )
    }

    pub(crate) fn retry(
        &self,
        log: crate::audit::Log<'_, '_>,
        id: u64,
        now_ns: u64,
    ) -> StoreResult<Result<Entry, String>> {
        let Some(entry) = self.get(id)? else {
            return Ok(Err("missing payment".into()));
        };
        let request = if entry.key.swap_route() {
            Command::Retry { id, now_ns }
        } else {
            Command::GovernanceRetry { id, now_ns }
        };
        self.commit(log, request)
    }

    pub(crate) fn finish(
        &self,
        log: crate::audit::Log<'_, '_>,
        id: u64,
        flow: Flow,
        block: Option<u64>,
    ) -> StoreResult<Result<Entry, String>> {
        let Some(old) = self.get(id)? else {
            return Ok(Err("missing payment".into()));
        };
        if old.terminal() && old.flow == flow && old.payment.block == block {
            return Ok(Ok(old));
        }
        self.commit(
            log,
            Command::Finish {
                id,
                key: old.key,
                flow,
                block,
            },
        )
    }
}

#[cdk_rsx::dto]
pub struct RetryWindow {
    pub earliest_ns: u64,
    pub expires_ns: u64,
}

// Only a blocked transfer is replayable. This quote reports the exact
// timing limits, including a grant deadline shorter than ledger dedup.
#[cdk_rsx::query]
fn payment_retry_window(id: u64) -> Option<RetryWindow> {
    let entry = root::read(|app| app.funds().by_execution(id))?;
    if entry.terminal() {
        return None;
    }
    Some(RetryWindow {
        earliest_ns: entry.payment.last_attempt.saturating_add(BACKOFF_NS),
        expires_ns: entry
            .payment
            .created_at_time
            .saturating_add(REPLAY_WINDOW_NS)
            .min(entry.deadline.saturating_mul(SECOND)),
    })
}

#[cdk_rsx::query]
fn payment(id: u64) -> Option<Payment> {
    root::read(|app| Ok(app.funds().get(id)?.map(|e| e.payment)))
}

#[cdk_rsx::query]
fn payments(start: u64, limit: u32) -> Vec<Payment> {
    root::read(|app| {
        app.funds().select(|d| {
            d.records
                .range(start..)
                .take(limit.min(64) as usize)
                .map(|(_, row)| unpack::<Entry>(row).payment)
                .collect()
        })
    })
}

pub(crate) fn record_verified(original: &Entry, block: u64) -> Result<Entry, String> {
    let p = &original.payment;
    let id = p.id;
    // The ledger may have answered another attempt during verification.
    // Recheck identity, accept the same receipt once and never replace it.
    root::with(|app| {
        let funds = app.funds();
        let Some(current) = funds.get(id)? else {
            return Ok(Err("missing payment".into()));
        };
        if current.key != original.key
            || current.flow != original.flow
            || current.bytes != original.bytes
            || current.deadline != original.deadline
            || current.payment.sender != p.sender
            || current.payment.ledger != p.ledger
        {
            return Ok(Err("payment changed during history lookup".into()));
        }
        funds.finish(app.audit(), id, original.flow, Some(block))
    })
}

#[cdk_rsx::update]
async fn reconcile_payment(id: u64, block: u64) -> Result<u64, String> {
    if !crate::valid_id(crate::caller()) {
        return Err("authentication required".into());
    }
    let cfg = crate::config();
    let original = root::read(|app| app.funds().get(id)).ok_or("missing payment")?;
    let p = &original.payment;
    if p.failed
        || !original.valid_receipt_route(&cfg)
        || p.sender != cdk_rsx::api::canister_self()
        || p.block.is_some_and(|b| b != block)
    {
        return Err("payment does not match claimed block".into());
    }
    ledger::verify(p, block, cfg.icp, cfg.token).await?;
    record_verified(&original, block)?;
    match original.flow {
        Flow::Payment(exec) => crate::workflows::payment::recovered(exec, id, block),
        Flow::Settlement(exec) => crate::workflows::settlement::recovered(exec, id, block),
    }
    Ok(block)
}

#[cfg(test)]
mod tests;
