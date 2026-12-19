//! A grant is a proposal-specific authority. Each asset has an independent
//! reservation which survives loss of a ledger reply and expiry of the vote.
use crate::{
    council,
    funds::{Entry, Flow, Intent, Route as Key},
    ledger::{self, Payment},
    root,
    types::{Action, DAY, Network, Stats},
    workflows::{Services, payment},
};
use cdk_rsx::Principal;
use cdk_rsx_store::Scope;
use memory::current::{Charge, Data, Record, State, Terms, Treasury};

crate::owner!(grants, Grants, 4);

const WINDOW: u64 = 7 * DAY;
// Reserve space for the receipt before dispatch. The bound also keeps every
// budget read independent of lifetime proposal count.
const MAX_CHARGES: usize = 256;

#[cdk_rsx::dto]
pub struct Grant {
    pub id: u64,
    pub icp: bool,
    pub recipient: Principal,
    pub gross: u64,
    pub fee: u64,
    pub status: String,
    pub execution: u64,
    pub operation_id: Option<u64>,
    pub block: Option<u64>,
    pub admitted: u64,
    pub confirmed: u64,
}

#[cdk_rsx::dto]
pub struct Budget {
    pub opening: u64,
    pub single: u64,
    pub limit: u64,
    pub spent: u64,
    pub reserved: u64,
    pub pending: Option<u64>,
}

impl Record {
    fn public(self) -> Grant {
        let (status, block, confirmed) = match self.state {
            State::Pending => ("Pending", None, 0),
            State::Confirmed { block, at } => ("Confirmed", Some(block), at),
            State::Declined => ("Declined", None, 0),
        };
        Grant {
            id: self.terms.id,
            icp: self.terms.icp,
            recipient: self.terms.recipient,
            gross: self.terms.gross,
            fee: self.terms.fee,
            status: status.into(),
            execution: self.execution,
            operation_id: Some(self.operation),
            block,
            admitted: self.admitted,
            confirmed,
        }
    }
}

fn asset(c: &Network, s: &Stats, icp: bool) -> (Principal, u64, u64) {
    if icp {
        (c.icp, c.icp_fee, s.icp_treasury)
    } else {
        (c.token, c.token_fee, c.reserve)
    }
}

fn check_grant(
    owner: Principal,
    recipient: Principal,
    gross: u64,
    fee: u64,
    opening: u64,
) -> Result<(), String> {
    if !crate::valid_id(recipient)
        || recipient == owner
        || recipient == crate::ledger::fixed_issuer()
    {
        return Err("invalid grant recipient".into());
    }
    if gross <= fee || gross > opening / 20 {
        return Err("grant amount must exceed the ledger fee and fit the 5% cap".into());
    }
    Ok(())
}

pub(crate) fn validate(
    c: &Network,
    s: &Stats,
    icp: bool,
    recipient: Principal,
    gross: u64,
) -> Result<(), String> {
    if c.is_civic_service(recipient) {
        return Err("protected grant recipient".into());
    }
    let (_, fee, opening) = asset(c, s, icp);
    check_grant(c.governance, recipient, gross, fee, opening)
}

fn approved(c: &Network, id: u64) -> Result<Terms, String> {
    let (action, decided) = council::mandate(id)?;
    let Action::Grant {
        icp,
        recipient,
        gross,
    } = action
    else {
        return Err("proposal is not a grant".into());
    };
    let s = council::stats();
    if !s.live {
        return Err("governance inactive".into());
    }
    // A prior image could admit a service account. Execution is a new
    // authorization, even when the vote predates this validation rule.
    // Recheck both before and after the balance read. A grant with a saved
    // transfer is handled by existing() and the receipt path instead.
    validate(c, &s, icp, recipient, gross)?;
    let (ledger, fee, opening) = asset(c, &s, icp);
    Ok(Terms {
        id,
        icp,
        owner: c.governance,
        ledger,
        recipient,
        gross,
        fee,
        opening,
        decided,
    })
}

impl Terms {
    fn deadline(&self) -> Result<u64, String> {
        self.decided
            .checked_add(DAY + WINDOW)
            .ok_or_else(|| "invalid grant deadline".into())
    }

    fn intent(&self) -> Result<Intent, String> {
        Ok(Intent {
            key: Key::Grant(self.id),
            ledger: self.ledger,
            from: vec![],
            to: self.recipient,
            sub: vec![],
            gross: self.gross,
            fee: self.fee,
            deadline: self.deadline()?,
        })
    }

    fn matches(&self, p: &Payment) -> bool {
        p.sender == self.owner
            && p.ledger == self.ledger
            && p.to == self.recipient
            && p.from.is_empty()
            && p.sub.is_empty()
            && p.gross == self.gross
            && p.fee == self.fee
    }
}

impl Treasury {
    fn active(&self, now: u64) -> impl Iterator<Item = &Charge> {
        self.recent
            .iter()
            .filter(move |r| now.saturating_sub(r.at) < WINDOW)
    }

    fn spent(&self, now: u64) -> u64 {
        // Every confirmation consumed an existing, cap-checked reservation.
        self.active(now).map(|r| r.gross).sum()
    }

    fn available(&self) -> Result<u64, String> {
        if self.hold != 0 {
            return Err("treasury has a pending grant".into());
        }
        Ok(self.generation)
    }
}

#[derive(serde::Serialize)]
pub(crate) struct Admission {
    terms: Terms,
    caller: Principal,
    generation: u64,
    balance: u64,
    now: u64,
}

impl Admission {
    fn check(&self, data: &Data) -> Result<(), String> {
        let t = self.terms;
        if t.id == 0 || !crate::valid_id(self.caller) {
            return Err("invalid grant request".into());
        }
        check_grant(t.owner, t.recipient, t.gross, t.fee, t.opening)?;
        let deadline = t.deadline()?;
        if self.now < deadline - WINDOW {
            return Err("grant timelock active".into());
        }
        if self.now >= deadline {
            return Err("grant expired".into());
        }
        if let Some(old) = data.records.get(&t.id)
            && (old.state != State::Declined || old.terms != t)
        {
            return Err("grant already submitted or terms changed".into());
        }
        let book = &data.treasuries[usize::from(t.icp)];
        if book.available()? != self.generation || self.generation == u64::MAX {
            return Err("treasury changed during balance check".into());
        }
        if self.balance < t.gross {
            return Err("insufficient treasury balance".into());
        }
        if book.active(self.now).count() >= MAX_CHARGES
            || book.spent(self.now) > t.opening / 10 - t.gross
        {
            return Err("rolling seven-day treasury cap reached".into());
        }
        Ok(())
    }
}

#[derive(serde::Serialize)]
pub(crate) enum Command {
    Reserve {
        request: Admission,
        execution: u64,
        operation: u64,
    },
    Resolve {
        id: u64,
        execution: u64,
        payment: Payment,
        at: u64,
    },
}

// The council and funds owners reserve their own receipts independently.
fn audit(cmd: &Command) -> (u8, u64, i32) {
    match cmd {
        Command::Reserve { request, .. } => (1, request.terms.id, 1),
        Command::Resolve { id, payment, .. } => (if payment.failed { 3 } else { 2 }, *id, -1),
    }
}

type Plan = Record;

fn decide(data: &Data, cmd: &Command) -> Result<Plan, String> {
    match *cmd {
        Command::Reserve {
            ref request,
            execution,
            operation,
        } => {
            request.check(data)?;
            if let Some(old) = data.records.get(&request.terms.id)
                && (operation <= old.operation || execution == old.execution)
            {
                return Err("stale grant payment identity".into());
            }
            Ok(Record {
                terms: request.terms,
                execution,
                operation,
                admitted: request.now,
                state: State::Pending,
            })
        }
        Command::Resolve {
            id,
            execution,
            ref payment,
            at,
        } => {
            let mut row = *data.records.get(&id).ok_or("missing grant")?;
            let book = &data.treasuries[usize::from(row.terms.icp)];
            if book.hold != id
                || row.state != State::Pending
                || row.operation != payment.id
                || row.execution != execution
                || at < row.admitted
                || !row.terms.matches(payment)
            {
                return Err("stale grant receipt".into());
            }
            row.state = match (payment.block, payment.failed, payment.attempts) {
                (Some(block), false, 1..) => State::Confirmed { at, block },
                (None, true, 1) => State::Declined,
                _ => return Err("grant payment remains unresolved".into()),
            };
            Ok(row)
        }
    }
}

fn apply(data: &mut Data, row: Plan) {
    let t = row.terms;
    let book = &mut data.treasuries[usize::from(t.icp)];
    match row.state {
        State::Pending => {
            book.generation += 1;
            book.hold = t.id;
        }
        State::Confirmed { at, .. } => {
            book.recent.retain(|r| at.saturating_sub(r.at) < WINDOW);
            book.recent.push(Charge { at, gross: t.gross });
            book.hold = 0;
        }
        State::Declined => book.hold = 0,
    }
    data.records.insert(t.id, row);
}

impl<A: cdk_rsx_store::Access> View<'_, A> {
    // Admission and each physical send both require the exact held debit.
    // Reconciliation can attach a ledger block before Takt runs Account.
    pub(crate) fn authorizes(&self, entry: &Entry) -> cdk_rsx_reactor::Result<bool> {
        let Key::Grant(id) = entry.key else {
            return Ok(false);
        };
        self.select(|data| {
            data.records.get(&id).is_some_and(|row| {
                row.state == State::Pending
                    && data.treasuries[usize::from(row.terms.icp)].hold == id
                    && row.operation == entry.payment.id
                    && entry.flow == Flow::Payment(row.execution)
                    && row.terms.deadline() == Ok(entry.deadline)
                    && row.terms.matches(&entry.payment)
                    && !entry.payment.failed
            })
        })
    }
}

fn record(id: u64) -> Option<Record> {
    root::read(|app| app.grants().select(|d| d.records.get(&id).copied()))
}

#[cdk_rsx::query]
fn grant(id: u64) -> Option<Grant> {
    crate::require_role(|c| c.governance);
    record(id).map(Record::public)
}

#[cdk_rsx::query]
fn budget(icp: bool) -> Budget {
    crate::require_role(|c| c.governance);
    let (_, _, opening) = asset(&crate::config(), &council::stats(), icp);
    let at = crate::now();
    root::read(|app| {
        app.grants().select(|data| {
            let book = &data.treasuries[usize::from(icp)];
            let pending = (book.hold != 0).then_some(book.hold);
            Budget {
                opening,
                single: opening / 20,
                limit: opening / 10,
                spent: book.spent(at),
                reserved: pending.map_or(0, |id| data.records[&id].terms.gross),
                pending,
            }
        })
    })
}

fn existing(id: u64) -> Option<u64> {
    record(id)
        .filter(|r| r.state != State::Declined)
        .map(|r| r.execution)
}

#[cdk_rsx::update]
async fn execute_grant(id: u64) -> Result<u64, String> {
    execute(id).await
}

// The result of checking this candidate against the actual treasury after
// its balance read. Older approvals compete only for the same asset.
pub(crate) struct GrantRoom {
    pub key: [u64; 2],
    pub now: u64,
    pub icp: bool,
    pub balance: u64,
    pub gross_left: u64,
    pub receipts_left: usize,
}

impl Admission {
    fn room(&self, d: &Data) -> Result<GrantRoom, String> {
        self.check(d)?;
        let t = self.terms;
        let book = &d.treasuries[usize::from(t.icp)];
        Ok(GrantRoom {
            key: [t.decided, t.id],
            now: self.now,
            icp: t.icp,
            balance: self.balance,
            gross_left: self.balance.min(t.opening / 10 - book.spent(self.now)) - t.gross,
            receipts_left: MAX_CHARGES - book.active(self.now).count() - 1,
        })
    }
}

fn preflight(c: &Network, request: &Admission) -> Result<(), String> {
    use crate::audit::{COUNCIL_EXIT_SLOTS, FUNDS_EXIT_SLOTS, Record as _};
    root::with(|app| {
        let audit = app.audit();
        // The first attempt already owns both Council records. A fresh
        // attempt after a decline must fund another pair above the exit
        // floor. Never charge the first pair twice.
        let t = &request.terms;
        if !app.council().grant_reserved(t.id, t.decided)?
            && !audit.available(council::Command::ID, COUNCIL_EXIT_SLOTS + 2)?
        {
            return Ok(Err("history full, reserved outcomes only".into()));
        }
        for (chain, required) in [
            (crate::funds::Command::ID, FUNDS_EXIT_SLOTS + 2),
            (Command::ID, 2),
        ] {
            if !audit.available(chain, required)? {
                return Ok(Err("history full, reserved outcomes only".into()));
            }
        }
        let room = match app.grants().select(|d| request.room(d))? {
            Ok(room) => room,
            Err(reason) => return Ok(Err(reason)),
        };
        app.council().grant_priority(c, room)
    })
}

async fn execute(id: u64) -> Result<u64, String> {
    let c = crate::live()?;
    let caller = crate::caller();
    if let Some(run) = existing(id) {
        return Ok(run);
    }
    let terms = approved(&c, id)?;
    let generation = root::read(|app| {
        app.grants()
            .select(|d| d.treasuries[usize::from(terms.icp)].available())
    })?;
    let balance = ledger::balance(terms.ledger, terms.owner, vec![]).await?;

    // No authority or mutable view crosses the await. A competing grant may
    // have both started and completed while the ledger read was in flight.
    if let Some(run) = existing(id) {
        return Ok(run);
    }
    if crate::config() != c || approved(&c, id)? != terms {
        return Err("grant mandate changed".into());
    }
    let request = Admission {
        terms,
        caller,
        generation,
        balance,
        now: crate::now(),
    };
    preflight(&c, &request)?;

    // No further await. If a later dispatch refuses, trap to roll back the
    // Takt admission, funds reservation and all their history in this turn.
    let key = Key::Grant(id);
    let execution = payment::start(terms.intent()?)?;
    root::with(|app| {
        let entry = app.funds().lookup(key)?.expect("missing grant payment");
        app.council()
            .grant_started(app.audit(), id, request.terms.decided, request.now)?
            .expect("grant mandate refused");
        let cmd = Command::Reserve {
            request,
            execution,
            operation: entry.payment.id,
        };
        app.grants()
            .dispatch(app.audit(), &cmd)?
            .expect("grant reservation refused");
        assert!(app.grants().authorizes(&entry)?, "grant payment mismatch");
        Ok(())
    });
    Ok(execution)
}

pub(crate) fn settle(
    services: &Services,
    scope: &Scope<'_>,
    key: &Key,
    payment: &Payment,
    at: u64,
) -> cdk_rsx_reactor::Result<Result<(), String>> {
    let Key::Grant(id) = *key else {
        return Ok(Err("invalid grant key".into()));
    };
    let grants = services.grants.view(scope);
    let Some(row) = grants.select(|d| d.records.get(&id).copied())? else {
        return Ok(Err("missing grant".into()));
    };
    let Some(entry) = services.funds.view(scope).get(payment.id)? else {
        return Ok(Err("missing grant payment".into()));
    };
    if entry.key != *key || &entry.payment != payment || payment.failed == payment.block.is_some() {
        return Ok(Err("grant receipt is incomplete or inconsistent".into()));
    }
    // Takt can replay an already-accounted refusal after a new attempt has
    // begun. Its durable funds receipt acknowledges only the old execution.
    if payment.id < row.operation && payment.failed {
        return Ok(Ok(()));
    }
    if entry.flow != Flow::Payment(row.execution) || row.operation != payment.id {
        return Ok(Err("grant execution mismatch".into()));
    }
    match (row.state, payment.block) {
        (State::Confirmed { block, .. }, Some(b)) if block == b => return Ok(Ok(())),
        (State::Declined, None) => return Ok(Ok(())),
        _ => {}
    }
    let cmd = Command::Resolve {
        id,
        execution: row.execution,
        payment: payment.clone(),
        at,
    };
    if let Err(reason) = grants.dispatch(services.audit(scope), &cmd)? {
        return Ok(Err(reason));
    }
    let council = services.council.view(scope);
    if payment.block.is_some() {
        council.executed(services.audit(scope), id)
    } else {
        council.grant_failed(services.audit(scope), id)
    }
    .expect("council grant receipt failed")
    .expect("council grant receipt refused");
    Ok(Ok(()))
}

#[cfg(test)]
mod tests;
