pub mod memory;
pub(crate) mod upgrade;
use crate::{CLAIM, CONVERT, DIRECT, DONE, PREPARE, RECOVER, SECOND, TRANSFER, valid};
use cdk_rsx::Principal;
use cdk_rsx_store::{Access, Detached, Result, Scope};
use memory::current as Mem;
pub use memory::current::*;

#[cdk_rsx::service(memory=Mem, view=View)]
pub(crate) struct Desk;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Mem::Memory>> {
    scope.create(
        &Mem::KEY,
        Data {
            state: State::default(),
            at_end: false,
            prior_floor: 0,
            routes: [Route::default(); MAX],
            log: [Command::default(); CAP],
        },
    )
}

impl<A: Access> View<'_, A> {
    pub fn state(&self) -> Result<State> {
        Ok(self.memory.read()?.state)
    }
    pub fn route_cursor(&self) -> Result<u16> {
        Ok(self.memory.read()?.cursor())
    }
    pub fn earliest_log(&self) -> Result<u64> {
        let d = self.memory.read()?;
        Ok(if d.state.completed == 0 {
            0
        } else {
            d.floor() + 1
        })
    }
    pub fn route(&self, index: u8) -> Result<Route> {
        let d = self.memory.read()?;
        Ok(d.routes.get(index as usize).copied().unwrap_or_default())
    }
    pub fn history(&self, after: u64, limit: u8) -> Result<Vec<Command>> {
        self.events(0, after, limit)
    }
    pub fn events(&self, group: u8, after: u64, limit: u8) -> Result<Vec<Command>> {
        let d = self.memory.read()?;
        let n = d.state.completed;
        let start = after.max(d.floor());
        Ok((start..n)
            .map(|i| d.log[(i % CAP as u64) as usize])
            .filter(|c| match group {
                0 => true,
                1 => c.kind == CLAIM,
                2 => matches!(c.kind, CONVERT | DIRECT),
                3 => {
                    c.kind == TRANSFER
                        && c.code == 0
                        && c.wallet_ok
                        && c.paid > 0
                        && c.recipient == d.state.governance
                        && d.routes[c.route as usize].token(c.side) == d.state.ics
                }
                4 => c.kind == TRANSFER,
                5 => c.kind == RECOVER,
                6 => c.code != 0,
                _ => false,
            })
            .take(limit.min(32) as usize)
            .collect())
    }
    pub fn routes(&self) -> Result<Vec<Route>> {
        let d = self.memory.read()?;
        Ok(d.routes[..d.state.count as usize].to_vec())
    }
}

impl View<'_, Scope<'_>> {
    pub fn change<R>(&self, f: impl FnOnce(&mut Data) -> R) -> Result<R> {
        Ok(f(&mut *self.memory.write()?))
    }
}

impl State {
    pub fn idle(&self) -> bool {
        self.phase == 0 && self.active.id == 0 && self.lease == 0
    }
    pub fn listing_ready(&self) -> bool {
        self.registry == NEVER || (self.synced != 0 && !self.sync_failed && self.phase != 6)
    }
    pub fn configured(&self) -> bool {
        self.icp != NEVER
    }
}

pub fn due(now: u64, last: u64, interval: u64) -> bool {
    last == 0 || now.saturating_sub(last) >= interval.saturating_mul(SECOND)
}

impl Data {
    fn floor(&self) -> u64 {
        self.prior_floor
            .max(self.state.completed.saturating_sub(CAP as u64))
    }
    fn cursor(&self) -> u16 {
        if self.at_end {
            256
        } else {
            u16::from(self.state.cursor)
        }
    }
    pub fn configure(&mut self, icp: Principal, ics: Principal, governance: Principal) -> bool {
        if self.state.configured() || ![icp, ics, governance].into_iter().all(valid) || icp == ics {
            return false;
        }
        self.state.icp = icp;
        self.state.ics = ics;
        self.state.governance = governance;
        true
    }
    pub fn policy(&mut self, p: Policy) -> bool {
        if !self.state.idle()
            || p.slippage > 5000
            || p.deviation > 5000
            || p.delay >= p.max_age
            || p.icp_seconds < 3600
            || p.other_seconds < 3600
            || [p.max_age, p.icp_seconds, p.other_seconds]
                .into_iter()
                .any(|v| v > 3650 * 86400)
        {
            return false;
        }
        self.state.policy = p;
        true
    }
    pub fn register(&mut self, mut r: Route) -> bool {
        if !self.state.configured()
            || !self.state.idle()
            || ![r.pool, r.token0, r.token1].into_iter().all(valid)
            || r.token0 == r.token1
            || r.pool == r.token0
            || r.pool == r.token1
            || r.fee_ppm >= 1_000_000
        {
            return false;
        }
        for old in &mut self.routes[..self.state.count as usize] {
            if old.pool == r.pool {
                if r.token0 != old.token0 || r.token1 != old.token1 || r.fee_ppm != old.fee_ppm {
                    return false;
                }
                r.listed = old.listed;
                *old = r;
                return true;
            }
        }
        let Some(slot) = self.routes.get_mut(self.state.count as usize) else {
            return false;
        };
        r.listed = self.state.registry == NEVER;
        *slot = r;
        self.state.count += 1;
        true
    }
    pub fn begin(&mut self, force: bool, now: u64) -> bool {
        let s = &mut self.state;
        if !s.idle()
            || (s.count == 0 && s.registry == NEVER)
            || !s.configured()
            || (!force && !due(now, s.last_icp, s.policy.icp_seconds))
        {
            return false;
        }
        let Some(generation) = s.generation.checked_add(1) else {
            return false;
        };
        s.generation = generation;
        s.phase = if s.registry == NEVER { 1 } else { 6 };
        s.cursor = 0;
        self.at_end = false;
        s.next_swap = 0;
        s.force = force;
        s.include_other = force || due(now, s.last_other, s.policy.other_seconds);
        if s.registry == NEVER {
            for r in &mut self.routes[..s.count as usize] {
                r.sampled = 0;
            }
        }
        true
    }
    pub fn manual(&mut self, mut c: Command, nonce: u64, now: u64) -> bool {
        let s = &mut self.state;
        if !s.idle()
            || nonce <= s.request
            || nonce == u64::MAX
            || c.route >= s.count
            || c.side > 1
            || c.choice > 2
            || !matches!(c.kind, CLAIM | CONVERT | DIRECT | TRANSFER | RECOVER)
            || (c.kind == TRANSFER && !valid(c.recipient))
            || (c.choice == 1 && c.value > 5000)
        {
            return false;
        }
        let r = self.routes[c.route as usize];
        if ((!s.listing_ready() || !r.active || !r.listed)
            && !matches!(c.kind, CLAIM | TRANSFER | RECOVER))
            || (matches!(c.kind, CONVERT | DIRECT) && r.fee_ppm != 3000)
            || (c.kind == CONVERT && r.side(s.icp).is_none())
        {
            return false;
        }
        c.nonce = nonce;
        c.started = now;
        c.id = s.completed.checked_add(1).expect("log exhausted");
        c.stage = PREPARE;
        s.cursor = 0;
        self.at_end = false;
        s.request = nonce;
        s.active = c;
        true
    }
    // Reset only the worker lease, never the active command or its evidence.
    // A cycle can be cancelled between commands. An abandoned registry
    // refresh must fail closed even if its old reply arrives later.
    pub fn recover_worker(
        &mut self,
        generation: u64,
        phase: u8,
        id: u64,
        cancel: bool,
        now: u64,
    ) -> bool {
        let s = &mut self.state;
        if s.generation != generation || s.phase != phase || s.active.id != id || s.lease > now {
            return false;
        }
        if cancel {
            if id != 0 || phase == 0 {
                return false;
            }
        } else if s.lease == 0 {
            return false;
        }
        let Some(next) = s.generation.checked_add(1) else {
            return false;
        };
        s.generation = next;
        s.lease = 0;
        if cancel {
            for r in &mut self.routes[..s.count as usize] {
                r.sampled = 0;
            }
            s.sync_failed |= phase == 6;
            s.phase = 0;
            s.next_swap = 0;
            s.cursor = 0;
            self.at_end = false;
            s.force = false;
            s.include_other = false;
        }
        true
    }

    // Only the most recent attempt for this input is eligible. A failed
    // conversion that already moved funds needs staging or credit recovery.
    pub fn retry(
        &mut self,
        id: u64,
        nonce: u64,
        choice: u8,
        value: u64,
        actor: Principal,
        now: u64,
    ) -> bool {
        let n = self.state.completed;
        if id <= self.floor() || id > n || choice > 2 {
            return false;
        }
        let at = |i: u64| self.log[((i - 1) % CAP as u64) as usize];
        let old = at(id);
        if old.kind != CONVERT
            || old.code == 0
            || old.sent_at != 0
            || old.deposited != 0
            || old.output != 0
        {
            return false;
        }
        let token = |c: Command| self.routes[c.route as usize].token(c.side);
        if (id..n).any(|i| {
            let c = at(i + 1);
            matches!(c.kind, CONVERT | DIRECT | TRANSFER) && token(c) == token(old)
        }) {
            return false;
        }
        self.manual(
            Command {
                kind: CONVERT,
                route: old.route,
                side: old.side,
                amount: old.amount,
                actor,
                forced: true,
                choice,
                value,
                ..Command::default()
            },
            nonce,
            now,
        )
    }
    // Only one helper can own a command. An expired helper cannot authorize a
    // new payment. Persisting the stage before dispatch prevents a blind retry.
    pub fn take(&mut self, now: u64) -> Option<(State, Route)> {
        let s = &mut self.state;
        if s.lease > now {
            return None;
        }
        if s.phase == 6 {
            s.generation = s.generation.checked_add(1)?;
            s.lease = now.saturating_add(240 * SECOND);
            return Some((*s, Route::default()));
        }
        if s.active.id == 0 {
            if s.phase == 0 || (s.phase == 2 && now < s.next_swap) {
                return None;
            }
            if s.phase == 2 {
                s.phase = 3;
                s.cursor = 0;
                self.at_end = false;
            }
            let mut item = None;
            let limit = u16::from(s.count) * 2;
            let mut cursor = if self.at_end {
                256
            } else {
                u16::from(s.cursor)
            };
            while cursor < limit {
                let route = (cursor / 2) as u8;
                let side = (cursor % 2) as u8;
                cursor += 1;
                let r = self.routes[route as usize];
                if !r.active || !r.listed {
                    continue;
                }
                let token = r.token(side);
                let kind = match s.phase {
                    1 if s.include_other || r.side(s.icp).is_some() => CLAIM,
                    3 if r.token(1 - side) == s.icp
                        && token != s.ics
                        && r.fee_ppm == 3000
                        && !self.routes[..route as usize].iter().any(|p| {
                            p.active
                                && p.listed
                                && p.fee_ppm == 3000
                                && p.side(token).is_some()
                                && p.side(s.icp).is_some()
                        }) =>
                    {
                        CONVERT
                    }
                    4 if token == s.icp && r.token(1 - side) == s.ics && r.fee_ppm == 3000 => {
                        CONVERT
                    }
                    5 if token == s.ics => TRANSFER,
                    _ => continue,
                };
                if s.phase >= 4 {
                    cursor = limit;
                }
                item = Some(Command {
                    id: s.completed.checked_add(1).expect("log exhausted"),
                    stage: PREPARE,
                    forced: s.force,
                    started: now,
                    kind,
                    route,
                    side,
                    recipient: if kind == TRANSFER {
                        s.governance
                    } else {
                        NEVER
                    },
                    ..Command::default()
                });
                break;
            }
            if let Some(c) = item {
                self.at_end = cursor > u16::from(u8::MAX);
                s.cursor = cursor.min(u16::from(u8::MAX)) as u8;
                s.active = c;
                s.automatic_id = c.id;
            } else {
                if s.phase == 1 {
                    if self.routes[..s.count as usize]
                        .iter()
                        .any(|r| r.active && r.listed && r.side(s.icp).is_some())
                    {
                        s.last_icp = now;
                    }
                    if s.include_other
                        && self.routes[..s.count as usize]
                            .iter()
                            .any(|r| r.active && r.listed && r.side(s.icp).is_none())
                    {
                        s.last_other = now;
                    }
                    s.phase = 2;
                    s.next_swap = now.saturating_add(s.policy.delay * SECOND);
                } else if s.phase == 3 && s.policy.to_ics {
                    s.phase = 4;
                } else if s.phase < 5 && s.policy.to_governance {
                    s.phase = 5;
                } else {
                    s.phase = 0;
                    s.force = false;
                    s.include_other = false;
                    s.next_swap = 0;
                }
                s.cursor = 0;
                self.at_end = false;
                return None;
            }
        }
        s.generation = s.generation.checked_add(1)?;
        s.lease = now.saturating_add(240 * SECOND);
        Some((*s, self.routes[s.active.route as usize]))
    }
    pub fn save(&mut self, generation: u64, c: Command, release: bool, now: u64) -> bool {
        let s = &mut self.state;
        if s.generation != generation || s.active.id != c.id || s.lease == 0 {
            return false;
        }
        s.active = c;
        if c.stage == DONE {
            self.log[(s.completed % CAP as u64) as usize] = Command {
                completed: now,
                ..c
            };
            s.completed = c.id;
            s.active = Command::default();
        }
        if release || c.stage == DONE {
            s.lease = 0
        }
        true
    }
    pub fn sample(&mut self, generation: u64, route: u8, sqrt: [u64; 3], now: u64) {
        if self.state.generation != generation || self.state.phase != 1 {
            return;
        }
        let r = &mut self.routes[route as usize];
        if r.sampled == 0 && r.fee_ppm == 3000 && r.side(self.state.icp).is_some() {
            [r.sqrt_lo, r.sqrt_mid, r.sqrt_hi] = sqrt;
            r.sampled = now;
        }
    }
    pub fn bind_registry(&mut self, registry: Principal) -> bool {
        if !self.state.idle() || !self.state.configured() || !valid(registry) {
            return false;
        }
        if self.state.registry == registry {
            return true;
        }
        self.state.registry = registry;
        self.state.synced = 0;
        self.state.sync_failed = false;
        for r in &mut self.routes {
            r.listed = false;
        }
        true
    }

    pub fn refresh(
        &mut self,
        generation: u64,
        rows: crate::peers::Listing,
        now: u64,
    ) -> std::result::Result<(), u8> {
        let s = &mut self.state;
        if s.phase != 6 || s.lease == 0 || s.generation != generation {
            return Err(crate::STALE);
        }
        s.lease = 0;
        s.cursor = 0;
        self.at_end = false;
        // Never expose a partial snapshot. Retain all original pool keys for
        // readback and exits, including a pool retired since the prior scan.
        let mut routes = self.routes;
        let mut count = s.count as usize;
        let result = rows.and_then(|rows| {
            if rows.len() > MAX {
                return Err(crate::LIMIT);
            }
            for route in &mut routes {
                route.listed = false;
                route.sampled = 0;
            }
            let mut last = 0;
            for p in rows {
                if p.creation <= last
                    || p.phase != 3
                    || ![p.id, p.ledger0, p.ledger1].into_iter().all(valid)
                    || p.id == p.ledger0
                    || p.id == p.ledger1
                    || p.ledger0 == p.ledger1
                    || p.tier >= 1_000_000
                {
                    return Err(crate::DENIED);
                }
                last = p.creation;
                if let Some(old) = routes[..count].iter_mut().find(|r| r.pool == p.id) {
                    if old.listed
                        || old.token0 != p.ledger0
                        || old.token1 != p.ledger1
                        || old.fee_ppm != p.tier
                    {
                        return Err(crate::DENIED);
                    }
                    old.listed = true;
                } else {
                    if count == MAX {
                        return Err(crate::LIMIT);
                    }
                    routes[count] = Route {
                        pool: p.id,
                        token0: p.ledger0,
                        token1: p.ledger1,
                        fee_ppm: p.tier,
                        active: true,
                        listed: true,
                        ..Route::default()
                    };
                    count += 1;
                }
            }
            Ok(())
        });
        s.sync_failed = result.is_err();
        if let Err(code) = result {
            s.phase = 0;
            s.force = false;
            s.include_other = false;
            return Err(code);
        }
        self.routes = routes;
        s.count = count as u8;
        s.synced = now;
        s.phase = 1;
        Ok(())
    }

    pub fn daily(&mut self, now: u64) -> bool {
        if !self.state.policy.automatic {
            return false;
        }
        if self.state.idle() && due(now, self.state.last_check, 86400) {
            self.state.last_check = now;
            self.begin(false, now);
        }
        self.state.phase != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{SENT, peers::Entry};

    fn p(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }
    fn route(pool: u8, token0: u8, token1: u8) -> Route {
        Route {
            pool: p(pool),
            token0: p(token0),
            token1: p(token1),
            fee_ppm: 3000,
            active: true,
            ..Route::default()
        }
    }
    fn desk() -> Data {
        let mut d = Data {
            state: State::default(),
            at_end: false,
            prior_floor: 0,
            routes: [Route::default(); MAX],
            log: [Command::default(); CAP],
        };
        assert!(d.configure(p(1), p(2), p(3)));
        assert!(d.register(route(50, 4, 1)));
        d
    }
    fn complete(d: &mut Data, now: u64) -> Command {
        let (s, _) = d.take(now).unwrap();
        assert!(d.save(
            s.generation,
            Command {
                stage: DONE,
                ..s.active
            },
            true,
            now
        ));
        s.active
    }
    #[test]
    fn timing_scopes_exclusions_and_deduplication() {
        let mut d = desk();
        for r in [route(51, 1, 4), route(52, 1, 2), route(53, 5, 6)] {
            assert!(d.register(r));
        }
        d.state.last_icp = SECOND;
        d.state.last_other = SECOND;
        let due = SECOND + 30 * 86400 * SECOND;
        assert!(!d.begin(false, due - 1));
        assert!(d.begin(false, due));
        assert!(!d.begin(true, due));
        for _ in 0..6 {
            assert_eq!(complete(&mut d, due).kind, CLAIM);
        }
        assert!(d.take(due).is_none());
        assert_eq!(d.state.phase, 2);
        assert_eq!(d.state.last_other, SECOND);
        let convert = due + 1800 * SECOND;
        assert!(d.take(convert - 1).is_none());
        let c = complete(&mut d, convert);
        assert_eq!((c.route, c.side, c.kind), (0, 0, CONVERT));
        assert!(d.take(convert).is_none());
        assert!(d.state.idle());
        assert!(d.begin(true, convert));
        for _ in 0..8 {
            assert_eq!(complete(&mut d, convert).kind, CLAIM);
        }
        assert!(d.take(convert).is_none());
        assert_eq!(d.state.last_other, convert);
    }
    #[test]
    fn ambiguous_send_survives_lease_expiry_and_stale_helper() {
        let mut d = desk();
        let c = Command {
            kind: CONVERT,
            actor: p(80),
            ..Command::default()
        };
        assert!(d.manual(c, 9, SECOND));
        let (a, _) = d.take(SECOND).unwrap();
        let sent = Command {
            stage: SENT,
            sent_amount: 98,
            ..a.active
        };
        assert!(d.save(a.generation, sent, false, SECOND));
        assert!(d.take(a.lease - 1).is_none());
        let (b, _) = d.take(a.lease).unwrap();
        assert_eq!((b.active.stage, b.active.sent_amount), (SENT, 98));
        assert!(!d.save(
            a.generation,
            Command {
                stage: DONE,
                ..sent
            },
            true,
            a.lease
        ));
        assert!(!d.manual(c, 10, a.lease));
        assert!(!d.begin(true, a.lease));
        assert_eq!(d.state.completed, 0);
        assert!(d.save(
            b.generation,
            Command {
                stage: DONE,
                ..sent
            },
            true,
            a.lease
        ));
        assert_eq!(d.state.completed, 1);
        assert!(!d.manual(c, 9, a.lease));
    }
    fn entry(i: u8) -> Entry {
        Entry {
            id: p(i),
            creation: i.into(),
            phase: 3,
            hash: vec![0; 32],
            creator: p(10),
            ledger0: p(4),
            ledger1: p(1),
            tier: 3000,
            spacing: 60,
        }
    }
    #[test]
    fn registry_refresh_is_atomic_and_does_not_recycle_route_keys() {
        let mut d = desk();
        assert!(d.bind_registry(p(72)));
        assert!(d.begin(true, SECOND));
        let (s, _) = d.take(SECOND).unwrap();
        assert_eq!(s.phase, 6);
        assert_eq!(
            d.refresh(s.generation, Ok(vec![entry(51), entry(51)]), SECOND),
            Err(crate::DENIED)
        );
        assert!(!d.routes[0].listed);
        assert_eq!(d.state.count, 1);
        assert!(d.begin(true, SECOND));
        let (s, _) = d.take(SECOND).unwrap();
        assert_eq!(d.refresh(s.generation, Ok(vec![entry(51)]), SECOND), Ok(()));
        assert!(!d.routes[0].listed);
        assert!(d.routes[1].listed);
        let c = complete(&mut d, SECOND);
        assert_eq!(c.route, 1);
    }
    #[test]
    fn full_inventory_is_atomic_recoverable_and_never_licenses_a_trade() {
        let mut d = desk();
        assert!(d.bind_registry(p(72)));
        let refresh = |d: &mut Data, rows: crate::peers::Listing, now: u64| {
            assert!(d.begin(true, now));
            let (s, _) = d.take(now).unwrap();
            d.refresh(s.generation, rows, now)
        };
        assert_eq!(refresh(&mut d, Ok(vec![entry(50)]), SECOND), Ok(()));
        assert!(d.recover_worker(d.state.generation, 1, 0, true, SECOND));
        for id in 51..177 {
            assert!(d.register(route(id, 4, 1)));
        }
        d.routes[0].sampled = SECOND;
        assert_eq!(d.state.count, 127);
        // The first new pool fits but the second overflows the lifetime set.
        // Neither the first addition nor the delisting of 50 may leak.
        let old = d.routes;
        for (incoming, code) in [
            (Ok(vec![entry(177), entry(178)]), crate::LIMIT),
            (Err(crate::PEER), crate::PEER),
            (Ok(vec![entry(177), entry(177)]), crate::DENIED),
            (Ok((50..179).map(entry).collect()), crate::LIMIT),
        ] {
            assert_eq!(refresh(&mut d, incoming, 2 * SECOND), Err(code));
            assert!(d.state.idle());
            assert!(d.state.sync_failed);
            assert!(!d.state.listing_ready());
            assert_eq!((d.state.count, d.state.synced), (127, SECOND));
            for (r, previous) in d.routes.iter().zip(old.iter()) {
                assert_eq!(
                    (r.pool, r.listed, r.sampled),
                    (previous.pool, previous.listed, previous.sampled)
                );
            }
            for kind in [CONVERT, DIRECT] {
                assert!(!d.manual(
                    Command {
                        kind,
                        choice: 2,
                        ..Command::default()
                    },
                    1,
                    2 * SECOND
                ));
            }
        }
        assert!(d.manual(
            Command {
                kind: CLAIM,
                ..Command::default()
            },
            1,
            2 * SECOND
        ));
        complete(&mut d, 2 * SECOND);
        assert_eq!(
            refresh(&mut d, Ok((50..178).map(entry).collect()), 3 * SECOND),
            Ok(())
        );
        assert!(d.state.listing_ready());
        assert_eq!(d.state.count, 128);
        assert_eq!(d.routes[127].pool, p(177));
        assert_eq!(d.routes[0].sampled, 0);
        assert!(d.recover_worker(d.state.generation, 1, 0, true, 3 * SECOND));
        assert_eq!(refresh(&mut d, Ok(vec![entry(177)]), 4 * SECOND), Ok(()));
        assert_eq!(d.state.count, 128);
        assert!(!d.routes[0].listed);
        assert!(d.routes[127].listed);
    }

    #[test]
    fn stale_helper_release_preserves_the_whole_pending_command() {
        let mut d = desk();
        let mut c = Command {
            kind: TRANSFER,
            actor: p(70),
            recipient: p(72),
            ..Command::default()
        };
        assert!(d.manual(c, 9, SECOND));
        let (s, _) = d.take(SECOND).unwrap();
        c = Command {
            stage: SENT,
            sent_at: SECOND,
            sent_amount: 98,
            ..s.active
        };
        assert!(d.save(s.generation, c, false, SECOND));
        assert!(!d.recover_worker(s.generation, 0, c.id, false, s.lease - 1));
        assert!(!d.recover_worker(s.generation, 0, c.id + 1, false, s.lease));
        assert!(!d.recover_worker(s.generation, 0, c.id, true, s.lease));
        assert!(d.recover_worker(s.generation, 0, c.id, false, s.lease));
        assert!(!d.recover_worker(s.generation, 0, c.id, false, s.lease));
        assert!(!d.save(s.generation, Command { stage: DONE, ..c }, true, s.lease));
        assert!(!d.begin(true, s.lease));
        assert!(!d.manual(c, 10, s.lease));
        let (next, _) = d.take(s.lease).unwrap();
        assert_eq!(
            (
                next.active.stage,
                next.active.sent_at,
                next.active.sent_amount,
                next.active.recipient
            ),
            (SENT, SECOND, 98, p(72))
        );
        assert_eq!(next.completed, 0);
    }

    #[test]
    fn abandon_sync_rejects_late_reply_and_removes_reference_and_listing() {
        let mut d = desk();
        assert!(d.bind_registry(p(72)));
        assert!(d.begin(true, SECOND));
        let (s, _) = d.take(SECOND).unwrap();
        assert!(!d.recover_worker(s.generation, 6, 0, true, s.lease - 1));
        assert!(d.recover_worker(s.generation, 6, 0, true, s.lease));
        assert!(d.state.idle());
        assert!(d.state.sync_failed);
        assert_eq!(
            d.refresh(s.generation, Ok(vec![entry(50)]), s.lease),
            Err(crate::STALE)
        );
        assert!(!d.routes[0].listed);
        assert!(d.begin(true, s.lease));
        assert!(!d.recover_worker(s.generation, 6, 0, true, s.lease));
    }

    #[test]
    fn retries_do_not_replay_payments_or_old_superseded_work() {
        let mut d = desk();
        let make = |d: &mut Data, nonce, sent_at| {
            assert!(d.manual(
                Command {
                    kind: CONVERT,
                    amount: 100,
                    ..Command::default()
                },
                nonce,
                SECOND
            ));
            let (s, _) = d.take(SECOND).unwrap();
            assert!(d.save(
                s.generation,
                Command {
                    stage: DONE,
                    code: 4,
                    sent_at,
                    ..s.active
                },
                true,
                SECOND
            ));
        };
        make(&mut d, 1, 0);
        assert!(!d.retry(0, 2, 1, 0, p(88), SECOND));
        assert!(!d.retry(1, 2, 1, 5001, p(88), SECOND));
        assert!(d.retry(1, 2, 1, 500, p(88), SECOND));
        assert!(d.state.active.forced);
        assert_eq!((d.state.active.amount, d.state.active.actor), (100, p(88)));
        complete(&mut d, SECOND);
        assert!(!d.retry(1, 3, 1, 500, p(88), SECOND));
        make(&mut d, 3, SECOND);
        assert!(!d.retry(3, 4, 1, 500, p(88), SECOND));
        for nonce in 4..=519 {
            make(&mut d, nonce, 0);
        }
        assert!(!d.retry(7, 520, 2, 0, p(88), SECOND));
        assert!(d.retry(519, 520, 2, 0, p(88), SECOND));
    }

    #[test]
    fn hour_minimum_and_route_tier_are_enforced() {
        let mut d = desk();
        assert!(!d.policy(Policy {
            icp_seconds: 3599,
            ..Policy::default()
        }));
        assert!(!d.policy(Policy {
            other_seconds: 3599,
            ..Policy::default()
        }));
        assert!(d.policy(Policy {
            icp_seconds: 3600,
            other_seconds: 3600,
            ..Policy::default()
        }));
        assert!(d.register(Route {
            fee_ppm: 500,
            ..route(56, 1, 4)
        }));
        for kind in [CONVERT, DIRECT] {
            assert!(!d.manual(
                Command {
                    kind,
                    route: 1,
                    ..Command::default()
                },
                1,
                SECOND
            ));
        }
        assert!(d.manual(
            Command {
                kind: CLAIM,
                route: 1,
                ..Command::default()
            },
            1,
            SECOND
        ));
    }
    #[test]
    fn optional_governance_transfer_is_off_by_default() {
        let mut d = desk();
        assert!(d.register(route(51, 1, 2)));
        d.state.phase = 3;
        assert_eq!(complete(&mut d, SECOND).kind, CONVERT);
        assert!(d.take(SECOND).is_none());
        assert!(d.state.idle());
        assert!(d.policy(Policy {
            to_ics: true,
            to_governance: true,
            ..Policy::default()
        }));
        d.state.phase = 3;
        complete(&mut d, SECOND);
        assert!(d.take(SECOND).is_none());
        assert_eq!(d.state.phase, 4);
        let icp = complete(&mut d, SECOND);
        assert_eq!((icp.kind, icp.route, icp.side), (CONVERT, 1, 0));
        assert!(d.take(SECOND).is_none());
        let ics = complete(&mut d, SECOND);
        assert_eq!(
            (ics.kind, ics.route, ics.side, ics.recipient),
            (TRANSFER, 1, 1, p(3))
        );
        assert!(d.take(SECOND).is_none());
        assert!(d.state.idle());
    }

    #[test]
    fn endpoint_cancellation_manual_and_refresh_restart_at_zero() {
        let mut d = desk();
        for i in 51..178 {
            assert!(d.register(route(i, 4, 1)));
        }
        assert!(d.begin(true, SECOND));
        for _ in 0..256 {
            complete(&mut d, SECOND);
        }
        assert_eq!(d.cursor(), 256);
        assert!(d.recover_worker(d.state.generation, 1, 0, true, SECOND));
        assert_eq!(d.cursor(), 0);
        assert!(d.manual(
            Command {
                kind: CLAIM,
                route: 127,
                side: 1,
                ..Default::default()
            },
            1,
            SECOND
        ));
        assert_eq!(complete(&mut d, SECOND).route, 127);
        assert_eq!(d.cursor(), 0);
        assert!(d.bind_registry(p(199)));
        assert!(d.begin(true, SECOND));
        let (s, _) = d.take(SECOND).unwrap();
        assert_eq!(s.phase, 6);
        assert_eq!(
            d.refresh(s.generation, Ok((50..178).map(entry).collect()), SECOND),
            Ok(())
        );
        assert_eq!(d.cursor(), 0);
        assert_eq!(complete(&mut d, SECOND).route, 0);
        assert_eq!(d.cursor(), 1);
    }
}
