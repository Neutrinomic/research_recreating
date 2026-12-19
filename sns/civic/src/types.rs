//! Public IC Wire contracts. Amounts are atomic units. Durations and deadlines are seconds.
use cdk_rsx::Principal;

pub const UNIT: u64 = 100_000_000;
pub const DAY: u64 = 86_400;
pub const YEAR: u64 = DAY * 365 + DAY / 4;
pub const MIN_STAKE: u64 = UNIT * 10;
pub const MAX_NEURONS: u64 = 10_000;

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub governance: Principal,
    pub root: Principal,
    pub swap: Principal,
    pub token: Principal,
    pub icp: Principal,
    pub apps: Vec<Principal>,
    pub opens: u64,
    pub closes: u64,
    pub pool: u64,
    pub reserve: u64,
    pub min_raise: u64,
    pub min_buyers: u64,
    pub min_bid: u64,
    pub max_bid: u64,
    pub cap: u64,
    pub icp_fee: u64,
    pub token_fee: u64,
}

/// Only the public Config crosses the existing peer Wire API. For unindexed
/// installations the serialized reducer input is byte-identical to Config.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Network {
    pub config: Config,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<Principal>,
}

impl std::ops::Deref for Network {
    type Target = Config;
    fn deref(&self) -> &Config {
        &self.config
    }
}

#[cfg(test)]
impl std::ops::DerefMut for Network {
    fn deref_mut(&mut self) -> &mut Config {
        &mut self.config
    }
}

#[cfg(test)]
impl From<Config> for Network {
    fn from(config: Config) -> Self {
        Self {
            config,
            index: None,
        }
    }
}

impl Network {
    pub(crate) fn fresh(config: Config, index: Option<Principal>) -> Result<Self, &'static str> {
        config.validate_peer_ids()?;
        let id = index.ok_or("a CIV index is required")?;
        check_peer(id)?;
        if config.is_civic_service(id) || config.apps.contains(&id) {
            return Err("index and canister IDs must be unique");
        }
        Ok(Self { config, index })
    }

    pub(crate) fn is_civic_service(&self, recipient: Principal) -> bool {
        Some(recipient) == self.index || self.config.is_civic_service(recipient)
    }
}

fn check_peer(id: Principal) -> Result<(), &'static str> {
    let bytes = id.as_slice();
    if bytes.len() != 10 || bytes[8..] != [1, 1] {
        return Err("configured peer is not a canister ID");
    }
    Ok(())
}

#[cdk_rsx::dto]
pub struct CanisterDirectory {
    pub governance: Principal,
    pub root: Principal,
    pub swap: Principal,
    pub ledger: Principal,
    pub index: Option<Principal>,
    pub icp: Principal,
    pub dapps: Vec<Principal>,
}

impl Config {
    // These canisters have no general withdrawal path for incoming
    // grants or wallet payouts. Registered apps are separate beneficiaries.
    pub(crate) fn is_civic_service(&self, recipient: Principal) -> bool {
        [self.governance, self.swap, self.root, self.token, self.icp].contains(&recipient)
    }

    // Match CanisterId::try_from_principal_id. Member identities use
    // different rules. A well-formed ID still needs a verified installation.
    pub(crate) fn validate_peer_ids(&self) -> Result<(), &'static str> {
        for p in [self.governance, self.swap, self.root, self.icp, self.token]
            .iter()
            .chain(&self.apps)
        {
            check_peer(*p)?;
        }
        Ok(())
    }

    pub fn validate(&self, source: Principal) -> Result<(), &'static str> {
        let roles = [self.governance, self.swap, self.root];
        if !roles.contains(&source) || self.apps.len() > 32 {
            return Err("unassigned role or too many apps");
        }
        let mut unique = std::collections::BTreeSet::new();
        for p in roles
            .iter()
            .chain([&self.icp, &self.token])
            .chain(&self.apps)
        {
            if !crate::valid_id(*p) || !unique.insert(*p) {
                return Err("canister roles and app IDs must be unique");
            }
        }
        if self.opens >= self.closes
            || self.closes > u64::MAX / 1_000_000_000
            || self.icp_fee == 0
            || !(1..UNIT).contains(&self.token_fee)
            || self.min_bid <= self.icp_fee
            || self.min_bid > self.max_bid
            || self.max_bid > self.cap
            || self.min_raise == 0
            || self.min_raise > self.cap
            || self.pool == 0
            || self.reserve == 0
            || self.pool.saturating_add(self.reserve) > u64::MAX / 3
            || !(2..=MAX_NEURONS).contains(&self.min_buyers)
        {
            return Err("invalid amounts, fee, buyer count or deadline");
        }
        // Early maximum bids must leave room for the last required participant.
        let occupancy =
            u128::from(self.max_bid) * u128::from(self.min_buyers - 1) + u128::from(self.min_bid);
        let smallest = u128::from(self.min_bid) * u128::from(self.pool) / u128::from(self.cap);
        if occupancy > u128::from(self.cap)
            || self.cap / self.min_bid > MAX_NEURONS
            || self.cap - self.min_bid + 1 < self.min_raise
            || smallest < u128::from(MIN_STAKE + self.token_fee)
        {
            return Err("unreachable launch or insufficient stake");
        }
        Ok(())
    }
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Motion,
    ChangeFee {
        revision: u64,
        fee: u64,
    },
    Grant {
        icp: bool,
        recipient: Principal,
        gross: u64,
    },
    Upgrade(Upgrade),
    ManageSnsMetadata {
        digest: Vec<u8>,
    },
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Upgrade {
    pub app: Principal,
    pub old_hash: Vec<u8>,
    pub new_hash: Vec<u8>,
    pub args_hash: Vec<u8>,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    pub live: bool,
    pub builder: u64,
    pub open: u64,
    pub neurons: u64,
    pub proposals: u64,
    pub fee: u64,
    pub revision: u64,
    pub icp_treasury: u64,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Neuron {
    pub id: u64,
    pub owner: Principal,
    pub stake: u64,
    pub delay: u64,
    pub unlock: u64,
    pub since: u64,
    pub held: u64,
    pub fees: u64,
    pub follow: u64,
    pub followers: Vec<u64>,
    pub withdrawing: bool,
}

/// Only the fresh installer accepts issuance terms. The original Config stays
/// byte compatible in Settings, the peer API and earlier Council commands.
#[cdk_rsx::dto]
pub struct Launch {
    pub config: Config,
    pub rewards: Option<RewardParameters>,
    pub origins: Vec<AppOrigin>,
    pub index: Option<Principal>,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppOrigin {
    pub app: Principal,
    pub wasm_hash: Vec<u8>,
    pub controllers: Vec<Principal>,
}

impl AppOrigin {
    pub(crate) fn validate_set(config: &Network, origins: &[Self]) -> Result<(), &'static str> {
        if origins.len() != config.apps.len() {
            return Err("every registered app needs one origin");
        }
        for (app, origin) in config.apps.iter().zip(origins) {
            if *app != origin.app || origin.wasm_hash.len() != 32 {
                return Err("invalid app order or module hash");
            }
            if !(1..=10).contains(&origin.controllers.len())
                || origin
                    .controllers
                    .windows(2)
                    .any(|p| p[0].as_slice() >= p[1].as_slice())
                || origin.controllers.iter().any(|id| {
                    !crate::valid_id(*id)
                        || config.is_civic_service(*id)
                        || config.apps.contains(id)
                })
            {
                return Err("invalid or noncanonical original controllers");
            }
        }
        Ok(())
    }
}

#[cdk_rsx::dto]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RewardParameters {
    pub round_duration_seconds: u64,
    pub reward_rate_transition_duration_seconds: u64,
    pub initial_reward_rate_basis_points: u64,
    pub final_reward_rate_basis_points: u64,
}

impl Default for RewardParameters {
    fn default() -> Self {
        Self {
            round_duration_seconds: DAY,
            reward_rate_transition_duration_seconds: 0,
            initial_reward_rate_basis_points: 0,
            final_reward_rate_basis_points: 0,
        }
    }
}

impl RewardParameters {
    pub fn enabled(&self) -> bool {
        self.initial_reward_rate_basis_points > 0
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        if !(1..=YEAR).contains(&self.round_duration_seconds) {
            return Err("reward round must be between one second and one year");
        }
        if self.initial_reward_rate_basis_points >= 10_000
            || self.final_reward_rate_basis_points > self.initial_reward_rate_basis_points
        {
            return Err("reward rates must be nonincreasing and below 100 percent");
        }
        Ok(())
    }
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recipient {
    pub owner: Principal,
    pub subaccount: Option<Vec<u8>>,
}

/// Canonicalize once, before creating the payment intent. In particular,
/// do not turn a withdrawal into a burn or deposit into a governed vault.
pub(crate) fn destination(
    c: &Network,
    owner: Principal,
    requested: Option<Recipient>,
) -> Result<(Principal, Vec<u8>), String> {
    let account = requested.unwrap_or(Recipient {
        owner,
        subaccount: None,
    });
    // This check runs only at order entry. Never revisit an accepted
    // order's destination at maturity or while proving a historical block.
    if !crate::valid_id(account.owner) || c.is_civic_service(account.owner) {
        return Err("invalid or protected payout account".into());
    }
    let sub = match account.subaccount {
        None => Vec::new(),
        Some(bytes) if bytes.len() != 32 => return Err("subaccount must have 32 bytes".into()),
        Some(bytes) if bytes.iter().all(|b| *b == 0) => Vec::new(),
        Some(bytes) => bytes,
    };
    if sub.is_empty() && account.owner == crate::ledger::fixed_issuer() {
        return Err("invalid or protected payout account".into());
    }
    Ok((account.owner, sub))
}
