//! Controller-only inventory on the original retired canister. Every book
//! commit advances chain 0. Peer balances can change independently of it.
use super::*;
use crate::root;
use cdk_rsx::api;

const PAGE: usize = 16;

#[cdk_rsx::dto]
pub struct RetiredOwner {
    pub owner: Principal,
    pub staging: Vec<u8>,
    pub available0: u64,
    pub available1: u64,
    pub reserved0: u64,
    pub reserved1: u64,
    pub pending_funding: u16,
    pub high: u64,
    pub can_exit: bool,
}

#[cdk_rsx::dto]
pub struct RetiredLeg {
    pub asset: u8,
    // Use the book state. SENT includes blocked workflows until a final
    // disposition is recorded, keeping the page independent of timer turns.
    pub state: u8,
    pub gross: u64,
    pub fee: u64,
    pub block: Option<u64>,
}

#[cdk_rsx::dto]
pub struct RetiredOperation {
    pub owner: Principal,
    pub id: u64,
    pub route: u8,
    pub decision: u8,
    pub settled: bool,
    pub position: u64,
    pub order: u64,
    pub funding: RetiredLeg,
    pub output: RetiredLeg,
    pub refund: RetiredLeg,
}

#[cdk_rsx::dto]
pub struct RetiredPosition {
    pub owner: Principal,
    pub id: u64,
    pub liquidity: Vec<u64>,
    pub order: u64,
    pub state: u8,
    pub owed0: u64,
    pub owed1: u64,
}

#[cdk_rsx::dto]
pub struct RetirementPage {
    pub pool: Principal,
    pub registry: Principal,
    pub creation: u64,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub fee0: u64,
    pub fee1: u64,
    pub inventory0: u64,
    pub inventory1: u64,
    pub protocol0: u64,
    pub protocol1: u64,
    pub receiver: Principal,
    pub revision: u64,
    pub owner_count: u64,
    pub operation_count: u64,
    pub position_count: u64,
    pub owners: Vec<RetiredOwner>,
    pub operations: Vec<RetiredOperation>,
    pub positions: Vec<RetiredPosition>,
    pub next: Option<u64>,
    pub can_clear: bool,
}

impl Data {
    fn retirement_page(
        &self,
        pool: Principal,
        creation: u64,
        current: u64,
        revision: u64,
        offset: u64,
        limit: u8,
    ) -> Option<RetirementPage> {
        let p = self.policy;
        if !p.retired
            || creation == 0
            || creation != p.activation.creation
            || limit == 0
            || current == 0
            || (revision != current && (revision != 0 || offset != 0))
        {
            return None;
        }
        // Position IDs are sorted. The existing retirement cursor is
        // positional and revision-bound, so skip only when already in
        // the LP section. No positions are copied for preceding pages.
        let position_count = self.portfolio.live_count();
        let owners_end = self.accounts.len();
        let rows_end = owners_end + self.count as usize;
        let total = rows_end + position_count;
        let start = usize::try_from(offset).ok()?;
        if start > total {
            return None;
        }
        let end = (start + usize::from(limit).min(PAGE)).min(total);
        let mut owners = vec![];
        let mut operations = vec![];
        let mut positions = vec![];
        let mut live = self.portfolio.live().skip(start.saturating_sub(rows_end));
        for i in start..end {
            if i < owners_end {
                let a = self.accounts[i];
                owners.push(RetiredOwner {
                    owner: a.owner,
                    staging: ledger::staged(a.owner).to_vec(),
                    available0: a.available[0],
                    available1: a.available[1],
                    reserved0: a.reserved[0],
                    reserved1: a.reserved[1],
                    high: a.high,
                    pending_funding: a.pending_funding,
                    can_exit: self.permitted(a.owner, true),
                });
            } else if i < rows_end {
                let r = self.rows[&((i - owners_end) as u32)];
                let leg = |n: usize| {
                    let payment = r.legs[n];
                    RetiredLeg {
                        asset: r.asset(n) as u8,
                        state: payment.state,
                        gross: payment.gross,
                        fee: payment.fee,
                        block: matches!(payment.state, PAID | DISPUTED).then_some(payment.block),
                    }
                };
                operations.push(RetiredOperation {
                    owner: self.accounts[usize::from(r.user)].owner,
                    id: r.terms.id,
                    route: r.terms.route,
                    decision: r.decision,
                    settled: r.settled(),
                    position: r.position,
                    order: r.order,
                    funding: leg(0),
                    output: leg(1),
                    refund: leg(2),
                });
            } else {
                let q = live.next().expect("bounded position index");
                positions.push(RetiredPosition {
                    owner: q.owner,
                    id: q.id,
                    liquidity: crate::liquidity::limbs(q.liquidity),
                    order: q.order,
                    state: q.state,
                    owed0: q.owed[0],
                    owed1: q.owed[1],
                });
            }
        }
        Some(RetirementPage {
            pool,
            registry: p.activation.registry,
            creation,
            ledger0: self.ledgers[0],
            ledger1: self.ledgers[1],
            fee0: self.fees[0],
            fee1: self.fees[1],
            inventory0: self.inventory[0],
            inventory1: self.inventory[1],
            protocol0: self.portfolio.protocol[0],
            protocol1: self.portfolio.protocol[1],
            receiver: p.receiver,
            revision: current,
            owner_count: owners_end as u64,
            operation_count: self.count.into(),
            position_count: position_count as u64,
            owners,
            operations,
            positions,
            next: (end < total).then_some(end as u64),
            // Even a completely empty book does not prove that every ledger
            // account, including unregistered staging accounts, was reconciled.
            can_clear: false,
        })
    }
}

#[cdk_rsx::query(guard=crate::book::audit::authenticated_controller)]
fn retirement_inventory(
    creation: u64,
    revision: u64,
    offset: u64,
    limit: u8,
) -> Option<RetirementPage> {
    root::read(|app| {
        let current = app.history().stats(0)?.expect("pool history").next_index;
        let book = app.book();
        let data = book.memory.read()?;
        Ok(data.retirement_page(root::source(), creation, current, revision, offset, limit))
    })
}

#[cdk_rsx::dto]
pub struct StagingObservation {
    pub balance: u64,
    pub fee: u64,
}

#[cdk_rsx::dto]
pub struct RetiredStaging {
    pub pool: Principal,
    pub creation: u64,
    pub owner: Principal,
    pub staging: Vec<u8>,
    pub ledger0: Principal,
    pub ledger1: Principal,
    pub token0: Option<StagingObservation>,
    pub token1: Option<StagingObservation>,
    pub started: u64,
    pub finished: u64,
    pub can_clear: bool,
}

// Owners can send directly to staging without ever having a local book row.
// Read only the pinned ledgers, at the exact original canister and subaccount.
// Never turn an unavailable read into a zero balance or a withdrawal right.
#[cdk_rsx::update(guard=crate::book::audit::authenticated_controller)]
async fn retirement_staging(creation: u64, owner: Principal) -> Option<RetiredStaging> {
    let caller = api::msg_caller();
    let pool = root::source();
    if !policy::valid(owner) || owner == pool || creation == 0 {
        return None;
    }
    let a = root::read(|app| {
        let p = app.book().policy()?;
        Ok((p.retired && p.activation.creation == creation).then_some(p.activation))
    })?;
    let started = api::time();
    let observe = |(balance, fee)| StagingObservation { balance, fee };
    let token0 = ledger::staged_balance(a.ledgers[0], owner)
        .await
        .map(observe);
    let token1 = ledger::staged_balance(a.ledgers[1], owner)
        .await
        .map(observe);
    if !api::is_controller(&caller)
        || !root::read(|app| {
            let p = app.book().policy()?;
            Ok(p.retired && p.activation == a)
        })
    {
        return None;
    }
    Some(RetiredStaging {
        pool,
        creation,
        owner,
        staging: ledger::staged(owner).to_vec(),
        ledger0: a.ledgers[0],
        ledger1: a.ledgers[1],
        token0,
        token1,
        started,
        finished: api::time(),
        can_clear: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_inventory_requires_an_unchanged_book() {
        let pool = Principal::from_slice(&[99, 1]);
        let mut d = Data::empty();
        d.policy.activation.creation = 1;
        d.epoch = 1;
        assert!(d.retirement_page(pool, 1, 1, 0, 0, 1).is_none());
        d.policy.retired = true;
        for i in 1..=17 {
            let owner = Principal::from_slice(&[i, 1]);
            d.save_account(Account::empty(owner));
        }
        let first = d.retirement_page(pool, 1, 12, 0, 0, 255).unwrap();
        assert_eq!(first.owners.len(), PAGE);
        assert_eq!(first.next, Some(16));
        assert!(!first.can_clear);
        for (creation, current, revision, offset, limit) in [
            (2, 12, 12, 16, 1),
            (1, 13, 12, 16, 1),
            (1, 12, 0, 16, 1),
            (1, 12, 12, 18, 1),
            (1, 12, 12, u64::MAX, 1),
            (1, 12, 12, 16, 0),
        ] {
            assert!(
                d.retirement_page(pool, creation, current, revision, offset, limit)
                    .is_none()
            );
        }
        let last = d
            .retirement_page(pool, 1, 12, first.revision, 16, 1)
            .unwrap();
        assert_eq!(last.next, None);
        assert_eq!(last.owners[0].owner, Principal::from_slice(&[17, 1]));
    }
}
