use super::*;

pub const DENY: u8 = 1;
pub(super) const CHANGE_LIMIT: u16 = 64;
pub const ALLOW: u8 = 2;
pub const ADMIN: u8 = 3;

pub(super) fn valid(p: Principal) -> bool {
    p != Principal::anonymous() && !p.as_slice().is_empty()
}

impl Policy {
    pub(super) fn empty() -> Self {
        let anon = Principal::anonymous();
        Self {
            activation: Activation {
                registry: anon,
                creation: 0,
                creator: anon,
                ledgers: [anon; 2],
                fees: [0; 2],
                tier: 0,
                spacing: 0,
                sqrt: [0; 3],
            },
            retired: false,
            receiver: anon,
            roles: [AccessRule {
                principal: anon,
                role: 0,
            }; 32],
            changes: 0,
            repricings: 0,
            refreshed_at: 0,
            modes: 0,
            orders: true,
            last_collection: 0,
        }
    }
    pub fn role(&self, user: Principal) -> u8 {
        self.roles
            .iter()
            .find(|r| r.principal == user)
            .map_or(0, |r| r.role)
    }
    pub fn blocked(&self, user: Principal) -> bool {
        self.role(user) == DENY
    }
}

impl Data {
    pub(super) fn can_quote(&self, caller: Principal) -> bool {
        self.epoch != 0
            && !self.policy.retired
            && !self.policy.blocked(caller)
            && (self.mode == 0 || self.permitted(caller, false))
    }

    pub(super) fn permitted(&self, user: Principal, exit: bool) -> bool {
        self.epoch != 0
            && valid(user)
            && !self.policy.blocked(user)
            && self.mode != 2
            && (exit
                || (!self.policy.retired
                    && self.policy.modes < u8::MAX - 1
                    && (self.mode == 0
                        || matches!(self.policy.role(user), ALLOW | ADMIN)
                        // The creator seeds the market before its first mode change.
                        // Later restrictions require an explicit, revocable role.
                        || (self.policy.modes == 0 && user == self.policy.activation.creator))))
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum Control {
    Pin(Principal),
    Activate(Activation),
    Retire { registry: Principal, creation: u64 },
    Rule { principal: Principal, role: u8 },
    Receiver(Principal),
    Orders(bool),
}

pub(super) fn decide(d: &Data, change: Control) -> Decision<Change> {
    let mut policy = d.policy;
    let mut mode = d.mode;
    let mut replace_market = None;
    match change {
        Control::Pin(p) => {
            if d.epoch != 0 || !valid(p) {
                return Err(INVALID);
            }
            if valid(policy.activation.registry) {
                return Err(if p == policy.activation.registry {
                    OK
                } else {
                    CONFLICT
                });
            }
            policy.activation.registry = p;
        }
        Control::Activate(a) => {
            if !valid(a.registry) || a.registry != policy.activation.registry {
                return Err(POLICY);
            }
            if d.epoch != 0 {
                return Err(if policy.activation == a { OK } else { CONFLICT });
            }
            if a.creation == 0
                || !valid(a.creator)
                || !a.ledgers.into_iter().all(valid)
                || a.ledgers[0].to_text() >= a.ledgers[1].to_text()
                || a.fees.into_iter().any(|fee| fee > 1_000_000_000)
                || !matches!((a.tier, a.spacing), (500, 10) | (3000, 60) | (10000, 200))
            {
                return Err(INVALID);
            }
            let m = amm::empty(a.sqrt, a.spacing, a.tier).ok_or(INVALID)?;
            replace_market = Some(Box::new(m));
            policy.activation = a;
            mode = 1;
        }
        Control::Retire { registry, creation } => {
            if !valid(registry)
                || registry != policy.activation.registry
                || creation == 0
                || creation != policy.activation.creation
            {
                return Err(POLICY);
            }
            if policy.retired {
                return Err(OK);
            }
            policy.retired = true;
            policy.orders = false;
            if mode != 2 {
                mode = 1;
            }
        }
        Control::Rule { principal, role } => {
            if d.epoch == 0 || !valid(principal) || role > ADMIN {
                return Err(INVALID);
            }
            if policy.role(principal) == role {
                return Err(OK);
            }
            // Keep enough capacity to remove every rule even at saturation.
            if role != 0 && policy.changes >= CHANGE_LIMIT {
                return Err(BUSY);
            }
            let i = policy
                .roles
                .iter()
                .position(|r| r.principal == principal)
                .or_else(|| policy.roles.iter().position(|r| r.role == 0))
                .ok_or(BUSY)?;
            policy.roles[i] = AccessRule { principal, role };
            policy.changes += 1;
        }
        Control::Receiver(p) => {
            if !valid(p) || d.epoch == 0 || policy.blocked(p) {
                return Err(INVALID);
            }
            if valid(policy.receiver) {
                return Err(if p == policy.receiver { OK } else { CONFLICT });
            }
            // Reserve a real account at binding so a later saturation
            // cannot strand revenue behind an unallocated receiver.
            d.planned_user(p)?;
            policy.receiver = p;
        }
        Control::Orders(enabled) => {
            if d.epoch == 0 || policy.retired {
                return Err(POLICY);
            }
            if policy.orders == enabled {
                return Err(OK);
            }
            if policy.changes >= CHANGE_LIMIT && enabled {
                return Err(BUSY);
            }
            policy.orders = enabled;
            policy.changes += 1;
        }
    }
    Ok(Change::Policy {
        policy: Box::new(policy),
        mode,
        replace_market,
    })
}

pub(super) fn update(
    d: &mut Data,
    policy: Policy,
    mode: u8,
    replace_market: Option<Box<amm::Market>>,
) {
    if d.policy.receiver != policy.receiver && d.user(policy.receiver).is_none() {
        d.save_account(Account::empty(policy.receiver));
    }
    d.policy = policy;
    d.mode = mode;
    if let Some(m) = replace_market {
        d.market = amm::Indexed::from_c9(*m).expect("empty activated market");
        d.inventory = [0; 2];
        d.ledgers = policy.activation.ledgers;
        d.fees = policy.activation.fees;
    }
    if d.epoch != 0 || policy.activation.creation != 0 {
        d.epoch += 1;
    }
    // A worker captured under an earlier policy cannot commit a burn.
    let mut orders = d.portfolio.orders();
    if d.work.generation != 0 {
        if policy.orders {
            // Refreshing metadata or policy revokes the ticket only. The
            // scan below tests the current conversion and owner again.
            orders
                .revoke_worker(d.work, d.market.tick)
                .expect("current order generation");
        }
        d.work = Default::default();
    }
    orders.set_orders_enabled(policy.orders);
    orders.after_trade(d.market.tick, |p| policy.blocked(p));
    d.portfolio.publish_orders(&orders);
}

impl<A: Access> View<'_, A> {
    pub fn can_quote(&self, caller: Principal) -> Result<bool> {
        Ok(self.memory.read()?.can_quote(caller))
    }
    pub fn epoch(&self) -> Result<u64> {
        Ok(self.memory.read()?.epoch)
    }
    pub fn policy(&self) -> Result<Policy> {
        Ok(self.memory.read()?.policy)
    }
    pub fn permitted(&self, owner: Principal, exit: bool) -> Result<bool> {
        Ok(self.memory.read()?.permitted(owner, exit))
    }
    pub fn can_pay(&self, slot: u32) -> Result<bool> {
        let row = self.row(slot)?;
        let d = self.memory.read()?;
        Ok(!cdk_rsx::dispatch::is_paused()
            && d.permitted(d.accounts[row.user as usize].owner, true))
    }
}
