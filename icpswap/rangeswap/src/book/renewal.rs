//! New full-balance exits after the final protected withdrawal failed.
//! Ordinary owner IDs, including u64::MAX, remain immutable. Each owner and
//! ledger has an independent consecutive sequence. Only the committed slot
//! and payment driver can tell the ledger to pay.
use super::*;
use cdk_rsx::api;
#[cfg(test)]
mod tests;

pub(crate) const ROUTE: u8 = 7;
const GUARANTEED: u8 = 8;
pub(super) const SHARED: u32 = 65_536;
const EXTRA: usize = 2 * USERS * GUARANTEED as usize + SHARED as usize;
pub(crate) const PHYSICAL_ROWS: usize = ROW_LIMIT + EXTRA;
// Admission, assignment, send and authoritative outcome. A stale
// assignment is charged to the common epoch reserve. BadFee is final.
pub(crate) const PHYSICAL_RECORDS: u64 = RECORD_LIMIT + 4 * EXTRA as u64;
const COOLDOWN: u64 = 900_000_000_000;
const LIFETIME: u64 = 300_000_000_000;
const _: () = assert!(PHYSICAL_ROWS < 1 << 30 && USERS <= u16::MAX as usize);

// The lower 80 bits retain the original (user, id) key. The top bit
// selects renewals and bit 80 selects the asset. The two highest keys
// are outside every operation range and store only allocation counts.
pub(super) const USED: u128 = u128::MAX;
pub(super) const TOTAL: u128 = USED - 1;
pub(super) fn key(user: u16, zero: bool, id: u64) -> u128 {
    (1 << 127) | (u128::from(!zero) << 80) | index::key(user, id)
}

#[cdk_rsx::dto]
pub struct RenewalRequest {
    pub id: u64,
    pub zero_for_one: bool,
    pub ledger: Principal,
    pub amount: u64,
    pub fee0: u64,
    pub fee1: u64,
    pub expires: u64,
    pub epoch: u64,
}
impl RenewalRequest {
    pub(crate) fn terms(&self) -> Terms {
        Terms {
            route: ROUTE,
            id: self.id,
            zero_for_one: self.zero_for_one,
            amount: self.amount,
            fees: [self.fee0, self.fee1],
            expires: self.expires,
            ..Default::default()
        }
    }
}

#[cdk_rsx::dto]
pub struct RenewalCapacity {
    pub next: u64,
    pub protected_remaining: u8,
    pub shared_remaining: u32,
    pub retry_at: u64,
    pub available: u64,
    pub reserved: u64,
    pub pending: u16,
    pub positions: u32,
    pub ledger: Principal,
    pub fee0: u64,
    pub fee1: u64,
    pub epoch: u64,
    pub reason: String,
    /// Ordinary protected withdrawals left on this asset.
    pub attempts: u8,
}

#[cdk_rsx::dto]
pub struct RenewalResult {
    pub code: u8,
    pub reason: String,
    pub id: u64,
}

impl Data {
    pub(super) fn find_renewal(&self, owner: Principal, zero: bool, id: u64) -> Option<u32> {
        self.requests
            .get(&key(*self.owners.get(&owner)?, zero, id))
            .copied()
    }

    pub(super) fn ordinary_rows_full(&self) -> bool {
        // An ordinary terminal operation never consumes a renewal slot.
        // Leave the common path free of extra index reads.
        self.count as usize >= ROW_LIMIT
            && self.count - self.requests.get(&TOTAL).copied().unwrap_or(0) >= ROW_LIMIT as u32
    }

    pub(super) fn index_renewal(&mut self, slot: u32, r: &Row) {
        let total = self.requests.entry(TOTAL).or_default();
        assert!(*total < EXTRA as u32);
        *total += 1;
        let t = r.terms;
        assert!(
            self.requests
                .insert(key(r.user, t.zero_for_one, t.id), slot)
                .is_none()
        );
        if t.id > u64::from(GUARANTEED) {
            let used = self.requests.entry(USED).or_default();
            assert!(*used < SHARED);
            *used += 1;
        }
    }

    fn last_renewal(&self, u: u16, zero: bool) -> Option<&Row> {
        let (_, slot) = self
            .requests
            .range(key(u, zero, 1)..=key(u, zero, u64::MAX))
            .next_back()?;
        self.rows.get(slot)
    }

    // After the eighth protected withdrawal there can be no pending funding,
    // new exposure or position on this owner. Only up to eight protected
    // withdrawals of the other asset can follow in the ordinary namespace.
    fn final_withdrawal(&self, u: u16, zero: bool) -> Option<&Row> {
        self.requests
            .range(index::key(u, 1)..=index::key(u, u64::MAX))
            .rev()
            .take(1 + EXIT_TRIES as usize)
            .map(|(_, slot)| &self.rows[slot])
            .find(|r| r.terms.route == WITHDRAW && r.terms.zero_for_one == zero)
    }

    fn capacity(&self, owner: Principal, zero: bool, now: u64) -> RenewalCapacity {
        let asset = usize::from(!zero);
        let user = self.owners.get(&owner).copied();
        let a = user
            .map(|u| self.accounts[usize::from(u)])
            .unwrap_or_else(|| Account::empty(owner));
        let positions = self.portfolio.owned_count(owner) as u32;
        let last = user.and_then(|u| self.last_renewal(u, zero));
        let high = last.map_or(0, |row| row.terms.id);
        let next = high.checked_add(1).expect("bounded renewal index");
        let protected_remaining = u64::from(GUARANTEED).saturating_sub(high) as u8;
        let shared_remaining = SHARED - self.requests.get(&USED).copied().unwrap_or(0);
        let retry_at = last.map_or(0, |r| r.created.saturating_add(COOLDOWN));
        let attempts = EXIT_TRIES - a.exits[asset];
        let available = a.available[asset];
        let reserved = a.reserved[asset];
        let reason = if !policy::valid(owner) {
            "invalid_owner"
        } else if attempts != 0 {
            "not_exhausted"
        } else if !self.permitted(owner, true) {
            "policy_denied"
        } else if a.pending_funding != 0 || reserved != 0 || positions != 0 {
            "pending_obligation"
        } else if available <= self.fees[asset] {
            "below_fee"
        } else if !last
            .or_else(|| user.and_then(|u| self.final_withdrawal(u, zero)))
            .is_some_and(|r| {
                r.settled() && r.legs[1].state == RELEASED && r.legs[1].gross == available
            })
        {
            "pending_obligation"
        } else if self.count as usize >= PHYSICAL_ROWS
            || (protected_remaining == 0 && shared_remaining == 0)
        {
            "capacity_exhausted"
        } else if now < retry_at {
            "cooldown"
        } else {
            "ready"
        };
        RenewalCapacity {
            next,
            protected_remaining,
            shared_remaining,
            retry_at,
            available,
            reserved,
            pending: a.pending_funding,
            positions,
            ledger: self.ledgers[asset],
            fee0: self.fees[0],
            fee1: self.fees[1],
            epoch: self.epoch,
            reason: reason.into(),
            attempts,
        }
    }

    fn check_renewal(
        &self,
        owner: Principal,
        terms: Terms,
        ledger: Principal,
        epoch: u64,
        now: u64,
    ) -> std::result::Result<u16, (u8, String)> {
        if !policy::valid(owner)
            || terms.id == 0
            || terms.route != ROUTE
            || terms.minimum != 0
            || terms.partial
            || terms.custom
            || terms.sub != [0; 32]
        {
            return Err((INVALID, "invalid_terms".into()));
        }
        let same_ledger = self.ledgers[terms.input()] == ledger;
        if let Some(slot) = self.find_renewal(owner, terms.zero_for_one, terms.id) {
            return Err(if same_ledger && self.rows[&slot].terms == terms {
                (OK, "replayed".into())
            } else {
                (CONFLICT, "conflict".into())
            });
        }
        if terms.expires <= now || terms.expires - now > LIFETIME || terms.amount == 0 {
            return Err((INVALID, "invalid_terms".into()));
        }
        let q = self.capacity(owner, terms.zero_for_one, now);
        if q.reason != "ready" {
            return Err((
                if q.reason == "policy_denied" {
                    POLICY
                } else {
                    BUSY
                },
                q.reason,
            ));
        }
        if !same_ledger
            || epoch != self.epoch
            || terms.id != q.next
            || terms.amount != q.available
            || terms.fees != self.fees
        {
            return Err((BUSY, "stale_exit_terms".into()));
        }
        Ok(self.owners[&owner])
    }
}

pub(super) fn plan(
    d: &Data,
    owner: Principal,
    terms: Terms,
    ledger: Principal,
    epoch: u64,
    now: u64,
) -> Decision<Change> {
    let user = d
        .check_renewal(owner, terms, ledger, epoch, now)
        .map_err(|(code, _)| code)?;
    let mut account = d.accounts[usize::from(user)];
    account.available[terms.input()] -= terms.amount;
    let mut row = Row {
        user,
        terms,
        created: now,
        tick: d.market.tick,
        decision: WITHDRAWING,
        ..Default::default()
    };
    promise(&mut row, &mut account, 1, terms.amount);
    Ok(Change::Expanded(Box::new(Change::Row(Box::new(
        RowChange {
            slot: d.count,
            row,
            account,
            market: None,
            inventory: d.inventory,
        },
    )))))
}

impl<A: Access> View<'_, A> {
    pub(crate) fn renewal_lookup(
        &self,
        owner: Principal,
        zero: bool,
        id: u64,
    ) -> Result<Option<u32>> {
        Ok(self.memory.read()?.find_renewal(owner, zero, id))
    }
    pub(crate) fn renewal_capacity(
        &self,
        owner: Principal,
        zero: bool,
        now: u64,
    ) -> Result<RenewalCapacity> {
        Ok(self.memory.read()?.capacity(owner, zero, now))
    }
}

#[cdk_rsx::query]
fn renewal_capacity(zero_for_one: bool) -> RenewalCapacity {
    crate::root::read(|app| {
        app.book()
            .renewal_capacity(api::msg_caller(), zero_for_one, api::time())
    })
}

#[cdk_rsx::update]
fn renew_withdrawal(request: RenewalRequest) -> RenewalResult {
    let owner = api::msg_caller();
    let now = api::time();
    let terms = request.terms();
    let id = terms.id;
    let verdict = crate::root::read(|app| {
        Ok(app.book().memory.read()?.check_renewal(
            owner,
            terms,
            request.ledger,
            request.epoch,
            now,
        ))
    });
    if let Err((code, reason)) = verdict {
        return RenewalResult { id, code, reason };
    }
    if cdk_rsx::dispatch::is_paused() {
        return RenewalResult {
            id,
            code: POLICY,
            reason: "dispatch_paused".into(),
        };
    }
    // Same turn, rechecked by the reducer. Only newly admitted slots enqueue.
    let code = crate::root::position_change(
        Action::Renew {
            owner,
            terms,
            ledger: request.ledger,
            epoch: request.epoch,
            now,
        },
        now,
    );
    RenewalResult {
        id,
        code,
        reason: if code == OK {
            "accepted"
        } else {
            "stale_exit_terms"
        }
        .into(),
    }
}

#[cdk_rsx::query]
fn renewal_status(zero_for_one: bool, id: u64) -> crate::Status {
    let row = crate::root::read(|app| {
        let Some(slot) = app
            .book()
            .renewal_lookup(api::msg_caller(), zero_for_one, id)?
        else {
            return Ok(None);
        };
        Ok(Some(app.book().row(slot)?))
    });
    row.map(crate::status).unwrap_or_default()
}

#[cdk_rsx::update]
fn resume_renewal(zero_for_one: bool, id: u64) -> bool {
    crate::root::resume_renewal_slot(api::msg_caller(), zero_for_one, id, api::time())
}

#[cdk_rsx::update]
async fn verify_renewal_receipt(zero_for_one: bool, id: u64, block: u64) -> bool {
    crate::resolve_operation(
        api::msg_caller(),
        id,
        1,
        Some(block),
        false,
        Some(zero_for_one),
    )
    .await
}

#[cdk_rsx::update]
async fn reconcile_renewal_at(zero_for_one: bool, id: u64, block: u64) -> bool {
    crate::resolve_operation(
        api::msg_caller(),
        id,
        1,
        Some(block),
        true,
        Some(zero_for_one),
    )
    .await
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn assist_reconcile_renewal_at(
    owner: Principal,
    zero_for_one: bool,
    id: u64,
    block: u64,
) -> bool {
    crate::resolve_operation(owner, id, 1, Some(block), true, Some(zero_for_one)).await
}
