//! Every decision depends only on the current book, bounded indexes and
//! authenticated command inputs. Neither ledger reads nor clocks run here.
use super::memory::v1::Receipt;
use super::{Book, Data, MAX_NEURONS, MIN_STAKE, Phase, Principal, Record, Terms, allocation};

// Persist the sale contract in its epoch. A KEEP of an older sale retains
// the one-bid policy, including active reads and replay of prior commands.
const ORIGINAL_OPEN: u64 = 1;
const ORIGINAL_CLOSED: u64 = 2;
const ORIGINAL_LIVE: u64 = 3;
pub(super) const REFRESH_OPEN: u64 = 4;
const REFRESH_CLOSED: u64 = 5;
const REFRESH_LIVE: u64 = 6;

#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Command {
    Open {
        terms: Terms,
        now: u64,
    },
    Bid {
        owner: Principal,
        epoch: u64,
        now: u64,
        balance: u64,
    },
    Close {
        terms: Terms,
        epoch: u64,
        now: u64,
        buyers: u64,
        commit: bool,
    },
    Admit {
        owner: Principal,
        execution: u64,
    },
    Funded {
        owner: Principal,
        execution: u64,
        operation: u64,
        stake: u64,
    },
    Registered {
        owner: Principal,
        execution: u64,
        neuron: u64,
    },
    Swept {
        owner: Principal,
        execution: u64,
        operation: u64,
    },
    Refund {
        owner: Principal,
        generation: u64,
        gross: u64,
    },
    Refunded {
        owner: Principal,
        generation: u64,
        gross: u64,
        operation: u64,
        paid: bool,
    },
    Residue {
        gross: u64,
    },
    ResidueSettled {
        gross: u64,
        operation: u64,
        paid: bool,
    },
    Activate {
        buyers: u64,
        proceeds: u64,
    },
    Activated {
        buyers: u64,
        proceeds: u64,
    },
    // Append only. Existing Rechain digests include the command ordinal.
    Refresh {
        owner: Principal,
        epoch: u64,
        now: u64,
        balance: u64,
    },
    OpenRefresh {
        terms: Terms,
        now: u64,
    },
    IssueTicket {
        owner: Principal,
        requested: u64,
        source: Option<[u8; 32]>,
        now_ns: u64,
    },
    CancelTicket {
        owner: Principal,
        ticket: u64,
    },
    TicketCredit {
        owner: Principal,
        epoch: u64,
        now: u64,
        balance: u64,
        ticket: u64,
        first: bool,
    },
    CleanTickets {
        now_ns: u64,
        count: u8,
    },
}

impl Book {
    pub(super) fn can_open(&self, terms: Terms, now: u64) -> Result<(), String> {
        if self.phase != Phase::Pending || !(terms.opens..terms.closes).contains(&now) {
            return Err("sale cannot open outside the scheduled interval or reopen".into());
        }
        Ok(())
    }

    pub(super) fn accepting(&self, now: u64) -> Result<(), String> {
        if self.phase != Phase::Open || !(self.terms.opens..self.terms.closes).contains(&now) {
            return Err("sale is not open".into());
        }
        Ok(())
    }

    // Escrow includes the amount already accepted. A late observation of
    // a smaller balance must never undo an intervening confirmation.
    pub(super) fn increase(&self, accepted: u64, balance: u64) -> u64 {
        balance
            .min(self.terms.max_bid)
            .saturating_sub(accepted)
            .min(self.terms.cap.saturating_sub(self.raised))
    }

    pub(super) fn close(&self, terms: Terms, now: u64) -> Result<Command, String> {
        if !matches!(self.phase, Phase::Open | Phase::Pending)
            || (self.phase == Phase::Open && self.terms != terms)
        {
            return Err("sale terms already frozen".into());
        }
        if now < terms.closes && self.raised < terms.cap {
            return Err("sale is still accepting bids".into());
        }
        // If a ledger never passes the opening checks, expiry still lets
        // depositors recover funds sent to the advertised subaccounts.
        let commit = self.phase == Phase::Open
            && self.buyers >= terms.min_buyers
            && self.raised >= terms.min_raise;
        Ok(Command::Close {
            terms,
            epoch: self.epoch,
            now,
            buyers: self.buyers,
            commit,
        })
    }

    pub(super) fn refundable(&self, row: Record) -> Result<(), String> {
        match self.phase {
            Phase::Pending | Phase::Open => Err("cannot refund a pending sale".into()),
            Phase::Committed | Phase::Live
                if row.accepted > 0 && row.sweep_operation.get().is_none() =>
            {
                Err("accepted bid must be swept before a refund".into())
            }
            _ => Ok(()),
        }
    }

    pub(super) fn residue(&self) -> Result<u64, String> {
        if self.phase != Phase::Committed {
            return Err("sale did not commit".into());
        }
        if self.settled != self.buyers || self.buyers == 0 {
            return Err("buyer settlement incomplete".into());
        }
        self.terms
            .pool
            .checked_sub(self.allocated)
            .ok_or("pool overdrawn".into())
    }

    pub(super) fn proceeds(&self) -> Result<u64, String> {
        let residue = self.residue()?;
        if self.residue_pending != 0 || (residue > self.terms.token_fee && !self.residue_paid) {
            return Err("treasury residue transfer incomplete".into());
        }
        self.buyers
            .checked_mul(self.terms.icp_fee)
            .and_then(|fees| self.raised.checked_sub(fees))
            .ok_or("invalid ICP proceeds".into())
    }
}

impl Data {
    fn participant(&self, owner: Principal, execution: Option<u64>) -> Result<Record, String> {
        let row = self.account(owner);
        if self.book.phase != Phase::Committed
            || row.accepted == 0
            || row.execution.get() != execution
            || row.sweep_operation.get().is_some()
        {
            return Err("wrong committed buyer or settlement execution".into());
        }
        Ok(row)
    }
}

pub(super) struct Plan {
    book: Book,
    change: Change,
}

enum Change {
    Book,
    Bid(Principal, Record, bool),
    Increased(Principal, Record, bool),
    Issue(Principal, super::memory::current::Ticket),
    Remove(Principal),
    Clean(Vec<Principal>),
    Admit(Principal, Record, u64),
    FirstAbortRefund(Principal, Record),
    Account(Principal, Record),
}

pub(super) fn decide(data: &Data, command: &Command) -> Result<Plan, String> {
    use Command::*;
    let mut b = data.book;
    let terms = b.terms;
    let change = match *command {
        Open { terms, now } | OpenRefresh { terms, now } => {
            b.can_open(terms, now)?;
            b.phase = Phase::Open;
            b.epoch = if matches!(command, OpenRefresh { .. }) {
                REFRESH_OPEN
            } else {
                ORIGINAL_OPEN
            };
            b.terms = terms;
            Change::Book
        }
        IssueTicket {
            owner,
            requested,
            source,
            now_ns,
        } => Change::Issue(owner, data.issue(owner, requested, source, now_ns)?),
        CancelTicket { owner, ticket } => {
            if !crate::valid_id(owner) || data.tickets.get(&owner).map(|t| t.id) != Some(ticket) {
                return Err("ticket changed, review before cancelling".into());
            }
            Change::Remove(owner)
        }
        CleanTickets { now_ns, count } => {
            let owners = data.stale(now_ns);
            if count == 0 || owners.len() != usize::from(count) {
                return Err("ticket cleanup changed".into());
            }
            Change::Clean(owners)
        }
        Bid {
            owner,
            epoch,
            now,
            balance,
        }
        | TicketCredit {
            owner,
            epoch,
            now,
            balance,
            first: true,
            ..
        } => {
            let consume = data.check_ticket(owner, balance, command)?;
            b.accepting(now)?;
            if b.epoch != epoch || !crate::valid_id(owner) || data.accounts.contains_key(&owner) {
                return Err("stale or duplicate bid".into());
            }
            if b.raised >= terms.cap || b.buyers >= MAX_NEURONS {
                return Err("sale cap reached".into());
            }
            let accepted = balance.min(terms.max_bid).min(terms.cap - b.raised);
            if accepted < terms.min_bid {
                return Err("bid or remaining capacity below minimum".into());
            }
            b.raised += accepted;
            b.buyers += 1;
            Change::Bid(
                owner,
                Record {
                    accepted,
                    rank: b.buyers,
                    ..Record::default()
                },
                consume,
            )
        }
        Refresh {
            owner,
            epoch,
            now,
            balance,
        }
        | TicketCredit {
            owner,
            epoch,
            now,
            balance,
            first: false,
            ..
        } => {
            let consume = data.check_ticket(owner, balance, command)?;
            b.accepting(now)?;
            let mut row = data.account(owner);
            if b.epoch != REFRESH_OPEN
                || b.epoch != epoch
                || !crate::valid_id(owner)
                || row.accepted < terms.min_bid
                || data.waiting.get(&row.rank) != Some(&owner)
            {
                return Err("stale or unregistered buyer".into());
            }
            let increase = b.increase(row.accepted, balance);
            if increase == 0 {
                return Err("no additional ICP can be accepted".into());
            }
            // Bounded by max_bid and cap respectively. The original rank,
            // settlement reservation and sole waiting entry stay in place.
            row.accepted += increase;
            b.raised += increase;
            Change::Increased(owner, row, consume)
        }
        Close {
            terms, now, commit, ..
        } => {
            if b.close(terms, now)? != *command {
                return Err("stale close decision".into());
            }
            b.phase = if commit {
                Phase::Committed
            } else {
                Phase::Aborted
            };
            b.epoch = if b.epoch == REFRESH_OPEN {
                REFRESH_CLOSED
            } else {
                ORIGINAL_CLOSED
            };
            b.terms = terms;
            Change::Book
        }
        Admit { owner, execution } => {
            let mut row = data.participant(owner, None)?;
            if data.executions.contains_key(&execution)
                || data.waiting.get(&row.rank) != Some(&owner)
            {
                return Err("settlement already admitted".into());
            }
            row.execution = Receipt::Id(execution);
            Change::Admit(owner, row, execution)
        }
        Funded {
            owner,
            execution,
            operation,
            stake,
        } => {
            let mut row = data.participant(owner, Some(execution))?;
            let gross = allocation(terms.pool, row.accepted, b.raised);
            if row.funding_operation.get().is_some()
                || stake < MIN_STAKE
                || gross.checked_sub(terms.token_fee) != Some(stake)
            {
                return Err("invalid or duplicate funding receipt".into());
            }
            b.allocated = b
                .allocated
                .checked_add(gross)
                .filter(|v| *v <= terms.pool)
                .ok_or("allocation exceeds sale inventory")?;
            row.stake = stake;
            row.funding_operation = Receipt::Id(operation);
            Change::Account(owner, row)
        }
        Registered {
            owner,
            execution,
            neuron,
        } => {
            let mut row = data.participant(owner, Some(execution))?;
            if row.funding_operation.get().is_none()
                || row.neuron != 0
                || !(1..=b.buyers).contains(&neuron)
            {
                return Err("invalid or premature neuron receipt".into());
            }
            row.neuron = neuron;
            Change::Account(owner, row)
        }
        Swept {
            owner,
            execution,
            operation,
        } => {
            let mut row = data.participant(owner, Some(execution))?;
            if row.neuron == 0
                || row.funding_operation == Receipt::Id(operation)
                || b.settled >= b.buyers
            {
                return Err("invalid or premature sweep receipt".into());
            }
            row.sweep_operation = Receipt::Id(operation);
            b.settled += 1;
            Change::Account(owner, row)
        }
        Refund {
            owner,
            generation,
            gross,
        } => {
            let mut row = data.account(owner);
            b.refundable(row)?;
            if gross <= terms.icp_fee {
                return Err("empty balance or deposit not above fee".into());
            }
            if !crate::valid_id(owner)
                || row.refund_pending != 0
                || row.refund_generation.checked_add(1) != Some(generation)
            {
                return Err("refund already pending or balance read is stale".into());
            }
            row.refund_pending = gross;
            row.refund_generation = generation;
            if b.phase == Phase::Aborted && row.accepted != 0 && generation == 1 {
                if data.waiting.get(&row.rank) != Some(&owner) {
                    return Err("first refund rank unavailable".into());
                }
                Change::FirstAbortRefund(owner, row)
            } else {
                Change::Account(owner, row)
            }
        }
        Refunded {
            owner,
            generation,
            gross,
            operation,
            paid,
        } => {
            let mut row = data.account(owner);
            b.refundable(row)?;
            if gross <= terms.icp_fee
                || row.refund_pending != gross
                || row.refund_generation != generation
            {
                return Err("wrong refund receipt".into());
            }
            row.refund_pending = 0;
            row.refund_operation = Receipt::Id(operation);
            row.last_refund = if paid { gross - terms.icp_fee } else { 0 };
            Change::Account(owner, row)
        }
        Residue { gross } => {
            if b.residue()? != gross
                || gross <= terms.token_fee
                || b.residue_pending != 0
                || b.residue_paid
            {
                return Err("wrong or duplicate treasury residue".into());
            }
            b.residue_pending = gross;
            Change::Book
        }
        ResidueSettled {
            gross,
            operation,
            paid,
        } => {
            if b.residue()? != gross
                || gross == 0
                || b.residue_pending != gross
                || b.residue_operation.get().is_some_and(|id| id >= operation)
            {
                return Err("wrong treasury receipt".into());
            }
            b.residue_operation = Receipt::Id(operation);
            b.residue_pending = 0;
            b.residue_paid = paid;
            Change::Book
        }
        Activate { buyers, proceeds } | Activated { buyers, proceeds } => {
            let complete = matches!(command, Activated { .. });
            if b.proceeds()? != proceeds || b.buyers != buyers || b.activating != complete {
                return Err("wrong activation result or state".into());
            }
            b.activating = !complete;
            if complete {
                b.phase = Phase::Live;
                b.epoch = if b.epoch == REFRESH_CLOSED {
                    REFRESH_LIVE
                } else {
                    ORIGINAL_LIVE
                };
            }
            Change::Book
        }
    };
    Ok(Plan { book: b, change })
}

pub(super) fn apply(data: &mut Data, plan: Plan) {
    data.book = plan.book;
    match plan.change {
        Change::Book => (),
        Change::Issue(owner, ticket) => {
            if data.account(owner).accepted == 0 {
                data.protected.insert(owner);
            }
            data.sequence = ticket.id + 1;
            assert!(data.order.insert(ticket.id, owner).is_none());
            assert!(data.tickets.insert(owner, ticket).is_none());
        }
        Change::Remove(owner) => data.remove_ticket(owner),
        Change::Clean(owners) => {
            for owner in owners {
                data.remove_ticket(owner);
            }
        }
        Change::Increased(owner, row, consume) => {
            if consume {
                data.remove_ticket(owner);
            }
            data.accounts.insert(owner, row);
        }
        Change::Bid(owner, row, consume) => {
            if consume {
                data.remove_ticket(owner);
            }
            data.protected.remove(&owner);
            data.roll.push(owner);
            data.waiting.insert(row.rank, owner);
            data.accounts.insert(owner, row);
        }
        Change::Admit(owner, row, execution) => {
            data.waiting.remove(&row.rank);
            data.executions.insert(execution, owner);
            data.accounts.insert(owner, row);
        }
        Change::FirstAbortRefund(owner, row) => {
            data.waiting.remove(&row.rank);
            data.accounts.insert(owner, row);
        }
        Change::Account(owner, row) => {
            if row.accepted == 0 && row.refund_generation == 1 && row.refund_pending > 0 {
                data.protected.remove(&owner);
            }
            data.accounts.insert(owner, row);
        }
    }
}

// Reserve the four local settlement records when a bid is accepted. An
// abort releases those slots, a commit exchanges the close slot for two
// activation records. Each additional debit holds its own receipt slot.
pub(super) fn audit(command: &Command) -> (u8, u64, i32) {
    use Command::*;
    match *command {
        Open { .. } => (1, 0, 1),
        Bid { .. } => (2, 0, 4),
        Close { commit: true, .. } => (3, 0, 1),
        Close { epoch, buyers, .. } => (
            3,
            0,
            -i32::from(epoch != 0) - 4 * (buyers.min(MAX_NEURONS) as i32),
        ),
        Admit { execution, .. } => (4, execution, -1),
        Funded { operation, .. } => (5, operation, -1),
        Registered { neuron, .. } => (6, neuron, -1),
        Swept { operation, .. } => (7, operation, -1),
        Refund { .. } => (8, 0, 1),
        Refunded { operation, .. } => (9, operation, -1),
        Residue { .. } => (10, 0, 1),
        ResidueSettled { operation, .. } => (11, operation, -1),
        Activate { .. } => (12, 0, -1),
        Activated { .. } => (13, 0, -1),
        Refresh { .. } => (14, 0, 0),
        OpenRefresh { .. } => (15, 0, 1),
        IssueTicket { .. } => (16, 0, 1),
        CancelTicket { .. } => (17, 0, -1),
        TicketCredit { first: true, .. } => (18, 0, 3),
        TicketCredit { first: false, .. } => (19, 0, -1),
        CleanTickets { count, .. } => (20, 0, -i32::from(count)),
    }
}
