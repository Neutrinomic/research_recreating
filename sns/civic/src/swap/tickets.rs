//! Optional buyer instructions. A ticket is never a payment destination,
//! a participation grant or a reservation of the remaining sale cap.
use super::memory::current::Ticket;
use super::{
    Book, Command, Data, MAX_NEURONS, Phase, Principal, book, ledger, record, reducer, root,
};

pub(super) const MAX_TICKETS: u64 = 2 * MAX_NEURONS;
const AGE_NS: u64 = 2 * 86_400 * 1_000_000_000;
const PAGE: usize = 32;
const SECOND: u64 = 1_000_000_000;

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SaleTicket {
    pub ticket_id: u64,
    pub owner: Principal,
    pub subaccount: Option<Vec<u8>>,
    pub amount_icp_e8s: u64,
    pub creation_time: u64,
}

#[cdk_rsx::dto]
pub struct BidQuote {
    pub owner: Principal,
    pub ticket: Option<SaleTicket>,
    pub accepted: u64,
    pub escrow: u64,
    pub available: u64,
    pub shortfall: u64,
    pub possible_increase: u64,
    pub remaining_cap: u64,
}

impl Ticket {
    fn snapshot(self, owner: Principal) -> SaleTicket {
        SaleTicket {
            owner,
            ticket_id: self.id,
            amount_icp_e8s: self.amount,
            creation_time: self.created_ns,
            subaccount: self.has_source.then(|| self.source.to_vec()),
        }
    }
}

impl Book {
    fn ticket_sale(&self, now: u64) -> Result<(), String> {
        self.accepting(now)?;
        if self.epoch != reducer::REFRESH_OPEN {
            return Err("this retained sale does not offer tickets".into());
        }
        Ok(())
    }
    fn amount(&self, prior: u64, requested: u64) -> Result<u64, String> {
        let t = self.terms;
        let room = t.cap.saturating_sub(self.raised);
        if room == 0 || (prior == 0 && (room < t.min_bid || self.buyers >= MAX_NEURONS)) {
            return Err("insufficient remaining sale capacity".into());
        }
        let minimum = t.min_bid.saturating_sub(prior).max(1);
        let maximum = t.max_bid.saturating_sub(prior);
        if maximum == 0 {
            return Err("buyer limit reached".into());
        }
        if !(minimum..=maximum).contains(&requested) {
            return Err(format!(
                "request {minimum} to {maximum} e8s, subject to {room} e8s remaining"
            ));
        }
        Ok(requested.min(room))
    }
}

impl Data {
    pub(in crate::swap) fn ticket(&self, owner: Principal) -> Option<SaleTicket> {
        self.tickets.get(&owner).map(|t| t.snapshot(owner))
    }
    pub(crate) fn refund_room(&self) -> u64 {
        2 * self.protected.len() as u64
    }
    pub(in crate::swap) fn issue(
        &self,
        owner: Principal,
        requested: u64,
        source: Option<[u8; 32]>,
        now_ns: u64,
    ) -> Result<Ticket, String> {
        self.book.ticket_sale(now_ns / SECOND)?;
        if !crate::valid_id(owner) {
            return Err("authentication required".into());
        }
        if self.tickets.contains_key(&owner) {
            return Err("ticket exists, review it with get_open_ticket".into());
        }
        let prior = self.account(owner).accepted;
        let amount = self.book.amount(prior, requested)?;
        if self.tickets.len() as u64 >= MAX_TICKETS
            || (prior == 0
                && !self.protected.contains(&owner)
                && self.protected.len() as u64 >= MAX_TICKETS)
        {
            return Err("ticket capacity reached, ordinary deposits remain available".into());
        }
        self.sequence.checked_add(1).ok_or("ticket IDs exhausted")?;
        Ok(Ticket {
            id: self.sequence,
            amount,
            created_ns: now_ns,
            source: source.unwrap_or_default(),
            has_source: source.is_some(),
        })
    }
    pub(in crate::swap) fn remove_ticket(&mut self, owner: Principal) {
        let t = self.tickets.remove(&owner).expect("planned ticket");
        assert_eq!(self.order.remove(&t.id), Some(owner));
    }
    pub(in crate::swap) fn check_ticket(
        &self,
        owner: Principal,
        balance: u64,
        command: &Command,
    ) -> Result<bool, String> {
        let id = match command {
            Command::TicketCredit { ticket, .. } => Some(*ticket),
            _ => None,
        };
        match (self.tickets.get(&owner), id) {
            (None, None) => Ok(false),
            (Some(t), Some(key)) if t.id == key => {
                if balance.saturating_sub(self.account(owner).accepted) < t.amount {
                    return Err("deposit increase is below the current ticket amount".into());
                }
                Ok(true)
            }
            _ => Err("ticket changed, review the deposit again".into()),
        }
    }
    // Ordered by issue sequence. Only a bounded prefix can ever be visited.
    pub(in crate::swap) fn stale(&self, now_ns: u64) -> Vec<Principal> {
        let closed = matches!(
            self.book.phase,
            Phase::Aborted | Phase::Committed | Phase::Live
        );
        if !closed && (self.order.len() as u64) < MAX_TICKETS {
            return vec![];
        }
        self.order
            .iter()
            .take(PAGE)
            .take_while(|(_, owner)| {
                closed
                    || now_ns
                        .saturating_sub(self.tickets.get(owner).expect("indexed ticket").created_ns)
                        > AGE_NS
            })
            .map(|(_, owner)| *owner)
            .collect()
    }
    fn quote(&self, owner: Principal, escrow: u64, now: u64) -> Result<BidQuote, String> {
        let b = self.book;
        b.accepting(now)?;
        let prior = self.account(owner).accepted;
        let available = escrow.saturating_sub(prior);
        let ticket = self.ticket(owner);
        let required = ticket
            .as_ref()
            .map(|t| t.amount_icp_e8s)
            .unwrap_or(0)
            .max(b.terms.min_bid.saturating_sub(prior));
        let shortfall = required.saturating_sub(available);
        let room = b.terms.cap.saturating_sub(b.raised);
        let possible_increase = if shortfall > 0
            || (prior == 0 && (room < b.terms.min_bid || b.buyers >= MAX_NEURONS))
            || (prior != 0 && b.epoch != reducer::REFRESH_OPEN)
        {
            0
        } else {
            b.increase(prior, escrow)
        };
        Ok(BidQuote {
            owner,
            ticket,
            accepted: prior,
            escrow,
            available,
            shortfall,
            possible_increase,
            remaining_cap: room,
        })
    }
}

pub(super) fn clean(now_ns: u64) {
    let count = root::read(|app| app.swap().select(|d| d.stale(now_ns).len()));
    if count > 0 {
        let _ = record(Command::CleanTickets {
            now_ns,
            count: count as u8,
        });
    }
}

// New tickets must also leave room for ordinary refreshes, first bids,
// both journals of a ticket-only refund and all accepted buyer obligations.
pub(super) fn issue_slots(buyers: u64, covered_after: u64) -> u64 {
    super::refresh_slots(buyers) + 1 + MAX_NEURONS + 2 * covered_after
}
fn create(
    owner: Principal,
    requested: u64,
    source: Option<[u8; 32]>,
    now_ns: u64,
) -> Result<SaleTicket, String> {
    root::with(|app| {
        let (buyers, total) = app.swap().select(|d| {
            let new = d.account(owner).accepted == 0 && !d.protected.contains(&owner);
            (d.book.buyers, d.protected.len() as u64 + u64::from(new))
        })?;
        if !app.audit().available(2, issue_slots(buyers, total))?
            || !app
                .audit()
                .available(3, crate::audit::SWAP_FUNDS_SLOTS + 2 * total)?
        {
            return Ok(Err("ticket history reserved for buyer payments".into()));
        }
        if let Err(e) = app.swap().dispatch(
            app.audit(),
            &Command::IssueTicket {
                owner,
                requested,
                source,
                now_ns,
            },
        )? {
            return Ok(Err(e));
        }
        Ok(Ok(app
            .swap()
            .select(|d| d.ticket(owner))?
            .expect("ticket just issued")))
    })
}

const CREATE_LIMIT: cdk_rsx::wire::Limits = cdk_rsx::wire::Limits {
    bytes: 1024,
    ..cdk_rsx::wire::DEFAULT_LIMITS
};

#[cdk_rsx::update(request_limits=CREATE_LIMIT)]
fn new_sale_ticket(amount_icp_e8s: u64, subaccount: Option<Vec<u8>>) -> Result<SaleTicket, String> {
    crate::swap_role()?;
    let source = subaccount
        .map(|bytes| {
            bytes
                .try_into()
                .map_err(|_| "source subaccount must be 32 bytes")
        })
        .transpose()?;
    create(
        crate::caller(),
        amount_icp_e8s,
        source,
        cdk_rsx::api::time(),
    )
}

#[cdk_rsx::query]
fn get_open_ticket() -> Result<Option<SaleTicket>, String> {
    crate::swap_role()?;
    book().ticket_sale(crate::now())?;
    let owner = crate::caller();
    Ok(root::read(|app| app.swap().select(|d| d.ticket(owner))))
}

#[cdk_rsx::update]
fn notify_payment_failure(ticket_id: u64) -> Result<Option<SaleTicket>, String> {
    crate::swap_role()?;
    let owner = crate::caller();
    let row = root::read(|app| app.swap().select(|d| d.ticket(owner)));
    if row.is_some() {
        record(Command::CancelTicket {
            owner,
            ticket: ticket_id,
        })?;
    }
    Ok(row)
}

#[cdk_rsx::update]
async fn confirm_ticket(ticket_id: u64) -> Result<u64, String> {
    super::confirm(Some(ticket_id)).await
}

#[cdk_rsx::update]
async fn bid_quote() -> Result<BidQuote, String> {
    let c = crate::swap_role()?;
    let owner = crate::caller();
    book().accepting(crate::now())?;
    let escrow = ledger::balance(c.icp, c.swap, ledger::escrow(owner)).await?;
    let now = crate::now();
    root::read(|app| app.swap().select(|d| d.quote(owner, escrow, now)))
}
