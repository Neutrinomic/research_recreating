//! Public discovery for this pool's recovery allowlist. No owner records,
//! outstanding transfers or quota windows are part of the view.
use super::{Data, Principal, api, root};

#[cdk_rsx::dto]
pub struct TrustedLedgers {
    pub pool: Principal,
    pub version: u64,
    pub capacity: u8,
    pub ledgers: Vec<Principal>,
}

impl Data {
    fn public_trust(&self, pool: Principal) -> TrustedLedgers {
        TrustedLedgers {
            pool,
            version: self.version,
            capacity: self.trusted.len() as u8,
            ledgers: self
                .trusted
                .iter()
                .copied()
                .filter(|&p| p != Principal::anonymous())
                .collect(),
        }
    }
}

#[cdk_rsx::query]
fn trusted_ledgers() -> TrustedLedgers {
    root::read(|app| Ok(app.recovery().memory.read()?.public_trust(root::source())))
}

#[cdk_rsx::query]
fn is_canister_trusted(ledger: Principal) -> bool {
    super::trusted(ledger)
}

#[cdk_rsx::dto]
pub struct CycleInfo {
    pub balance: u128,
    pub available: u128,
}

// Offered cycles are visible in an update. Reading the amount accepts none.
#[cdk_rsx::update]
fn cycle_info() -> CycleInfo {
    CycleInfo {
        balance: api::canister_cycle_balance(),
        available: api::msg_cycles_available(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_membership_preserves_holes_and_exhausted_versions() {
        let id = |n: u8| Principal::from_slice(&[n, 1]);
        let pool = id(100);
        let mut d = Data::empty();
        assert!(d.public_trust(pool).ledgers.is_empty());
        for i in 1..=16 {
            assert!(d.set_trust(id(i), true));
        }
        assert!(!d.set_trust(id(17), true));
        assert!(d.set_trust(id(8), false));
        assert!(d.set_trust(id(8), false));
        let snapshot = d.public_trust(pool);
        assert_eq!(snapshot.pool, pool);
        assert_eq!(snapshot.capacity, 16);
        assert_eq!(snapshot.version, 17);
        assert_eq!(
            snapshot.ledgers,
            (1..=16).filter(|&i| i != 8).map(id).collect::<Vec<_>>()
        );
        d.version = u64::MAX;
        assert!(!d.set_trust(id(17), true));
        assert!(!d.set_trust(id(7), false));
        assert_eq!(d.public_trust(pool).ledgers, snapshot.ledgers);
        assert_eq!(d.public_trust(pool).version, u64::MAX);
    }
}
