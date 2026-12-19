use super::*;
use positions as pos;

pub(super) struct Commit {
    market: amm::Market,
    edges: Option<(i32, i32)>,
    position: u64,
    portfolio: pos::Portfolio,
    inventory: [u64; 2],
    account: Option<Account>,
    recipient: Option<Principal>,
    row: Option<Row>,
    collected: Option<u64>,
    worker: bool,
}

impl Commit {
    fn new(d: &Data, cmd: pos::Command) -> Decision<Box<Self>> {
        let (portfolio, edges) = d.portfolio.window(cmd)?;
        let market = if let Some((lo, hi)) = edges {
            d.market.window(lo, hi)
        } else {
            d.market.head()
        };
        Ok(Box::new(Self {
            position: if cmd.op == pos::MINT {
                d.portfolio.next_position_id()
            } else {
                cmd.id
            },
            edges,
            market,
            portfolio,
            inventory: d.inventory,
            account: None,
            recipient: None,
            row: None,
            collected: None,
            worker: false,
        }))
    }
    pub(super) fn apply(self: Box<Self>, d: &mut Data) {
        // DISCHARGE owns the pre-commit protocol counters. They become
        // zero on publication. Only an accepted action reaches this code.
        if let Some(now) = self.collected {
            d.append_claim(now);
        }
        d.inventory = self.inventory;
        if let Some(edges) = self.edges {
            d.market.publish(self.market, edges);
        }
        if self.row.is_some() {
            d.transactions.capture_lp(
                d.count,
                d.portfolio.get(self.position),
                self.portfolio.get(self.position),
                d.portfolio.protocol,
                self.portfolio.protocol,
            );
        }
        d.portfolio
            .publish(&self.portfolio, self.edges, self.position);
        if let Some(account) = self.account {
            if let Some(row) = self.row {
                d.save_row(d.count, row, account);
            } else {
                d.save_account(account);
            }
        }
        if let Some(recipient) = self.recipient {
            d.save_account(Account::empty(recipient));
        }
        if let Some(now) = self.collected {
            d.policy.last_collection = now
        }
        if self.worker {
            d.work = Default::default();
        }
    }
}

impl Data {
    fn worker_enabled(&self) -> bool {
        self.mode == 0 && self.policy.orders && !self.policy.retired
    }
}

pub(super) fn begin(d: &Data, now: u64) -> Decision<Change> {
    if d.worker_turns >= MAX_WORKER_TURNS {
        return Err(BUSY);
    }
    if !d.worker_enabled() {
        return Err(POLICY);
    }
    let mut portfolio = Box::new(d.portfolio.orders());
    let work = portfolio.begin(now)?;
    if d.policy.blocked(work.owner) {
        return Err(POLICY);
    }
    Ok(Change::Work(portfolio, work))
}

pub(super) fn execute(d: &Data, ticket: pos::Ticket, now: u64) -> Decision<Change> {
    if ticket.generation == 0 || ticket != d.work || d.work_epoch != d.epoch || d.mode != 0 {
        return Err(POLICY);
    }
    let previous = d.user(ticket.owner).ok_or(INVALID)?;
    let terms = Terms {
        route: LIQUIDITY,
        id: d.accounts[previous].high.checked_add(1).ok_or(BUSY)?,
        expires: now.saturating_add(1),
        fees: d.fees,
        ..Default::default()
    };
    let command = pos::Command {
        op: pos::EXECUTE,
        id: ticket.id,
        order: ticket.order,
        liquidity: ticket.generation as u128,
        ..Default::default()
    };
    liquidity(d, ticket.owner, terms, command, now, Admission::Ordinary)
}
pub(super) fn liquidity(
    d: &Data,
    owner: Principal,
    t: Terms,
    cmd: pos::Command,
    now: u64,
    kind: Admission,
) -> Decision<Change> {
    if t.id == 0 || !policy::valid(owner) || t.route != LIQUIDITY || cmd.op >= pos::DISCHARGE {
        return Err(INVALID);
    }
    if let Some(slot) = d.find(owner, t.id) {
        let saved = &d.rows[&slot];
        return Err(if saved.terms == t && saved.command == cmd {
            OK
        } else {
            CONFLICT
        });
    }
    let (u, mut updated) = d.planned_user(owner)?;
    if t.id <= updated.high {
        return Err(RETIRED);
    }
    let n = d.count as usize;
    if d.ordinary_rows_full() {
        return Err(BUSY);
    }
    if t.expires <= now
        || t.expires - now > 3_600_000_000_000
        || t.fees != d.fees
        || t.id > u64::MAX - d.id_room(updated, kind)
        || (t.custom && !matches!(cmd.op, pos::CLAIM | pos::REDUCE | pos::CANCEL))
    {
        return Err(INVALID);
    }
    let exit = matches!(
        cmd.op,
        pos::CLAIM | pos::REDUCE | pos::APPROVE | pos::TRANSFER | pos::CANCEL
    );
    if !d.permitted(owner, exit) {
        return Err(POLICY);
    }
    if n >= GENERAL
        && !kind.continued()
        && !(matches!(cmd.op, pos::EXECUTE | pos::CANCEL)
            || (cmd.op == pos::REDUCE
                && d.portfolio
                    .get(cmd.id)
                    .is_some_and(|p| cmd.liquidity == p.liquidity)))
    {
        return Err(BUSY);
    }
    let mut c = Commit::new(d, cmd)?;
    // Alter only the candidate copy. A stale order ID, wrong owner, or
    // failed minimum leaves both the order and any live ticket untouched.
    if (!d.worker_enabled() || d.worker_turns >= MAX_WORKER_TURNS)
        && matches!(cmd.op, pos::REDUCE | pos::CANCEL)
    {
        c.portfolio.release_exit(cmd.id, cmd.op == pos::CANCEL)?;
        c.worker = d.work.id == cmd.id;
    }
    let effect = c
        .portfolio
        .apply(&mut c.market, owner, cmd, now, |p| d.policy.blocked(p))?;
    if cmd.op == pos::TRANSFER {
        if kind.continued() && !d.can_receive_position(effect.beneficiary, kind) {
            return Err(BUSY);
        }
        // Reserve an account slot for the new owner before committing.
        if effect.beneficiary != owner && d.user(effect.beneficiary).is_none() {
            if d.accounts.len() + usize::from(u == d.accounts.len()) >= USERS {
                return Err(BUSY);
            }
            c.recipient = Some(effect.beneficiary);
        }
    } else if effect.beneficiary != owner {
        return Err(POLICY);
    }
    if cmd.op == pos::EXECUTE {
        c.worker = true;
        if effect.state == pos::RESTING {
            // The intervening trade reversed conversion. No burn, payment,
            // or owner request number is consumed.
            return Ok(Change::Lp(c));
        }
    }
    let account = &mut updated;
    account.high = t.id;
    let mut row = Row {
        created: now,
        user: u as u16,
        terms: t,
        command: cmd,
        decision: LP_DONE,
        position: effect.id,
        order: effect.order,
        order_state: effect.state,
        tick: c.market.tick,
        ..Default::default()
    };
    for i in 0..2 {
        account.available[i] = account.available[i]
            .checked_sub(effect.debit[i])
            .ok_or(INSUFFICIENT)?;
        c.inventory[i] = c.inventory[i]
            .checked_add(effect.inventory_in[i])
            .and_then(|v| v.checked_sub(effect.inventory_out[i]))
            .ok_or(INSUFFICIENT)?;
        promise(&mut row, account, i + 1, effect.payouts[i]);
    }
    c.account = Some(updated);
    c.row = Some(row);
    Ok(Change::Lp(c))
}
pub(super) fn collect(d: &Data, receiver: Principal, now: u64) -> Decision<Change> {
    if d.policy.receiver != receiver
        || !d.permitted(receiver, true)
        || (!d.policy.retired
            && d.policy.last_collection != 0
            && now.saturating_sub(d.policy.last_collection) < 604_800_000_000_000)
    {
        return Err(POLICY);
    }
    if d.portfolio.protocol == [0; 2] || d.ordinary_rows_full() {
        return Err(BUSY);
    }
    let (_, mut account) = d.planned_user(receiver)?;
    // No operation slot is written. Every collection consumes previously
    // uncollected fees, hence at most one per fee realization. Do not
    // credit an asset with no remaining full-balance exit attempt.
    if d.portfolio
        .protocol
        .iter()
        .zip(account.exits)
        .any(|(&amount, used)| amount != 0 && used >= EXIT_TRIES)
    {
        return Err(BUSY);
    }
    let cmd = pos::Command {
        op: pos::DISCHARGE,
        other: receiver,
        ..Default::default()
    };
    let mut c = Commit::new(d, cmd)?;
    let e = c
        .portfolio
        .apply(&mut c.market, receiver, cmd, now, |p| d.policy.blocked(p))?;
    for i in 0..2 {
        c.inventory[i] = c.inventory[i]
            .checked_sub(e.inventory_out[i])
            .ok_or(INSUFFICIENT)?;
        credit(&mut account, i, e.payouts[i]);
    }
    c.account = Some(account);
    c.collected = Some(now);
    Ok(Change::Lp(c))
}

impl<A: Access> View<'_, A> {
    pub fn protocol(&self) -> Result<[u64; 2]> {
        Ok(self.memory.read()?.portfolio.protocol)
    }
    pub fn count(&self) -> Result<u32> {
        Ok(self.memory.read()?.count)
    }
    pub(crate) fn order_head(&self) -> Result<Option<crate::order_timer::Head>> {
        let d = self.memory.read()?;
        if d.policy.activation.creation == 0 || !d.worker_enabled() {
            return Ok(None);
        }
        let Some((id, order)) = d.portfolio.next_order() else {
            return Ok(None);
        };
        let p = d.portfolio.get(id).expect("queue position");
        Ok(Some(crate::order_timer::Head {
            ticket: pos::Ticket {
                id,
                order,
                owner: p.owner,
                generation: p.generation,
            },
            retry_at: p.retry_at,
            can_begin: d.worker_turns < MAX_WORKER_TURNS,
        }))
    }
    pub fn ticket(&self) -> Result<pos::Ticket> {
        Ok(self.memory.read()?.work)
    }
    pub fn position(&self, id: u64) -> Result<Option<(pos::Position, pos::Preview)>> {
        let d = self.memory.read()?;
        let Some(p) = d.portfolio.get(id) else {
            return Ok(None);
        };
        let view = d
            .portfolio
            .preview(&d.market, id)
            .map_err(|_| cdk_rsx_reactor::Error::NotFound)?;
        Ok(Some((p, view)))
    }
    pub fn page(&self, owner: Option<Principal>, after: u64, limit: u8) -> Result<Vec<u64>> {
        Ok(self
            .memory
            .read()?
            .portfolio
            .page(owner, after, limit.min(32))
            .into_iter()
            .map(|p| p.id)
            .collect())
    }
    pub fn order_result(&self, owner: Principal, order: u64) -> Result<Option<Row>> {
        let d = self.memory.read()?;
        let Some(u) = d.user(owner) else {
            return Ok(None);
        };
        Ok(d.order_exits
            .get(&super::index::key(u as u16, order))
            .map(|slot| d.rows[slot]))
    }
}
impl<A: Access> View<'_, A> {
    pub fn income(&self, ids: &[u64]) -> Result<Decision<pos::Income>> {
        let d = self.memory.read()?;
        Ok(d.portfolio.batch_income(&d.market, ids))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn final_worker_turn_allows_exactly_one_exit() {
        let owner = Principal::from_slice(&[42, 1]);
        for manual in [true, false] {
            let mut d = Data::empty();
            // The deliberate 6,062-unit crossing starts with the A3 fixture.
            d.market = amm::Indexed::from_c9(amm::initial()).unwrap();
            d.inventory = [2996; 2];
            d.epoch = 1;
            d.worker_turns = MAX_WORKER_TURNS - 1;
            let mut account = Account::empty(owner);
            account.available = [3000, 6062];
            d.save_account(account);
            let request = |id, command| Action::Liquidity {
                owner,
                command,
                now: 1,
                terms: Terms {
                    id,
                    route: LIQUIDITY,
                    expires: 100,
                    ..Default::default()
                },
            };
            for action in [
                request(
                    1,
                    pos::Command {
                        op: pos::MINT,
                        desired: [3000, 0],
                        lower: 60,
                        upper: 180,
                        ..Default::default()
                    },
                ),
                request(
                    2,
                    pos::Command {
                        op: pos::PLACE,
                        id: 1,
                        limit: 120,
                        ..Default::default()
                    },
                ),
                Action::Admit {
                    owner,
                    now: 1,
                    execution: 0,
                    terms: Terms {
                        id: 3,
                        route: DIRECT,
                        amount: 6062,
                        expires: 100,
                        ..Default::default()
                    },
                },
                Action::Begin { now: 2 },
            ] {
                let plan = decide(&d, &action).unwrap();
                apply(&mut d, plan);
            }
            assert_eq!(d.worker_turns, MAX_WORKER_TURNS);
            assert!(matches!(begin(&d, u64::MAX), Err(BUSY)));
            let ticket = d.work;
            assert_ne!(ticket.generation, 0);
            let worker = Action::Execute { ticket, now: 3 };
            let cancel = request(
                4,
                pos::Command {
                    op: pos::CANCEL,
                    id: 1,
                    order: 1,
                    ..Default::default()
                },
            );
            let (winner, stale) = if manual {
                (&cancel, &worker)
            } else {
                (&worker, &cancel)
            };
            let plan = decide(&d, winner).unwrap();
            apply(&mut d, plan);
            assert!(decide(&d, stale).is_err());
            assert_eq!(d.work.generation, 0);
            assert_eq!(d.count, 4);
            assert_eq!(d.accounts[0].reserved, [0, 3044]);
            assert!(d.portfolio.get(1).is_none());
        }
    }
}
