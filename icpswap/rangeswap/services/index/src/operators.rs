//! Controller-owned policy. A grant authorizes maintenance of existing
//! projections only. The epoch binds every in-flight read to its original grant.
use crate::{ANONYMOUS, root, valid};
use cdk_rsx::{Principal, api, wire};
use root::memory::current::{Change, Data};

const OK: u8 = 0;
const INVALID: u8 = 1;
const STALE: u8 = 2;
const FULL: u8 = 4;
const REQUEST: wire::Limits = wire::Limits {
    bytes: 512,
    ..wire::DEFAULT_LIMITS
};

#[cdk_rsx::dto]
pub struct ServiceInfo {
    pub catalog: Principal,
    pub version: String,
    pub ic_version: u64,
    pub cycles: u128,
    pub admin_revision: u64,
}
#[cdk_rsx::dto]
pub struct CycleInfo {
    pub balance: u128,
    pub available: u128,
}
#[cdk_rsx::dto]
pub struct PolicyChange {
    pub revision: u64,
    pub expected: u64,
    pub actor: Principal,
    pub catalog: Principal,
    pub at: u64,
    pub admins: Vec<Principal>,
}

impl Change {
    fn members(&self) -> &[Principal] {
        &self.members[..usize::from(self.count)]
    }
}

impl Data {
    fn revision(&self) -> u64 {
        self.revisions.last_key_value().map_or(0, |(r, _)| *r)
    }
    fn members(&self) -> &[Principal] {
        self.revisions
            .last_key_value()
            .map_or(&[], |(_, change)| change.members())
    }
    fn propose(
        &self,
        expected: u64,
        admins: &[Principal],
        actor: Principal,
        now: u64,
        restricted: impl Fn(Principal) -> bool,
    ) -> Result<(u64, Change), u8> {
        if expected != self.revision() {
            return Err(STALE);
        }
        let next = expected.checked_add(1).ok_or(FULL)?;
        let mut members = [ANONYMOUS; 8];
        if admins.len() > members.len() {
            return Err(INVALID);
        }
        for (i, &p) in admins.iter().enumerate() {
            if !valid(p) || p == actor || admins[..i].contains(&p) || restricted(p) {
                return Err(INVALID);
            }
            members[i] = p;
        }
        Ok((
            next,
            Change {
                actor,
                at: now,
                members,
                count: admins.len() as u8,
            },
        ))
    }
    fn permit(&self, caller: Principal, controller: bool) -> Option<Permit> {
        (valid(caller) && (controller || self.members().contains(&caller))).then_some(Permit {
            caller,
            controller,
            revision: self.revision(),
        })
    }
}
fn restricted(p: Principal) -> bool {
    p == api::canister_self() || api::is_controller(&p)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Permit {
    caller: Principal,
    controller: bool,
    revision: u64,
}
impl Permit {
    fn for_caller(caller: Principal) -> Option<Self> {
        let controller = api::is_controller(&caller);
        root::read(|a| a.policy(|p| p.permit(caller, controller)))
    }
    pub fn capture() -> Option<Self> {
        Self::for_caller(api::msg_caller())
    }
    pub fn controller() -> Option<Self> {
        Self::capture().filter(|p| p.controller)
    }
    pub fn current(self) -> Option<()> {
        (Self::for_caller(self.caller) == Some(self)).then_some(())
    }
}
pub(crate) fn guard() -> Result<(), String> {
    Permit::capture()
        .map(|_| ())
        .ok_or_else(|| "catalog administrator or controller required".into())
}
#[cdk_rsx::query]
fn get_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}
#[cdk_rsx::query]
fn service_info() -> ServiceInfo {
    ServiceInfo {
        catalog: api::canister_self(),
        version: get_version(),
        ic_version: api::canister_version(),
        cycles: api::canister_cycle_balance(),
        admin_revision: root::read(|a| a.policy(Data::revision)),
    }
}
// IC exposes attached cycles in the update context. Reading them here
// neither accepts the cycles nor changes any business state.
#[cdk_rsx::update]
fn cycle_info() -> CycleInfo {
    CycleInfo {
        balance: api::canister_cycle_balance(),
        available: api::msg_cycles_available(),
    }
}
#[cdk_rsx::query]
fn get_admins() -> Vec<Principal> {
    root::read(|a| a.policy(|p| p.members().to_vec()))
}
#[cdk_rsx::query]
fn admin_changes(after: u64, limit: u8) -> Vec<PolicyChange> {
    let Some(start) = after.checked_add(1) else {
        return vec![];
    };
    let catalog = api::canister_self();
    root::read(|a| {
        a.policy(|p| {
            p.revisions
                .range(start..)
                .take(usize::from(limit.min(32)))
                .map(|(&revision, c)| PolicyChange {
                    revision,
                    expected: revision - 1,
                    actor: c.actor,
                    at: c.at,
                    catalog,
                    admins: c.members().to_vec(),
                })
                .collect()
        })
    })
}

#[cdk_rsx::query(guard=cdk_rsx::guards::controller,request_limits=REQUEST)]
fn validate_admins(expected: u64, admins: Vec<Principal>) -> u8 {
    let caller = api::msg_caller();
    root::read(|a| {
        a.policy(|p| {
            p.propose(expected, &admins, caller, api::time(), restricted)
                .err()
                .unwrap_or(OK)
        })
    })
}
#[cdk_rsx::update(guard=cdk_rsx::guards::controller,request_limits=REQUEST)]
fn set_admins(expected: u64, admins: Vec<Principal>) -> u8 {
    let caller = api::msg_caller();
    root::with(|a| {
        a.edit_policy(
            |p| match p.propose(expected, &admins, caller, api::time(), restricted) {
                Ok((rev, record)) => {
                    assert!(p.revisions.insert(rev, record).is_none());
                    OK
                }
                Err(code) => code,
            },
        )
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn person(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }
    fn replace(p: &mut Data, expected: u64, admins: &[Principal]) -> u8 {
        match p.propose(expected, admins, person(1), 5, |candidate| {
            candidate == person(9)
        }) {
            Ok((n, change)) => {
                assert!(p.revisions.insert(n, change).is_none());
                OK
            }
            Err(e) => e,
        }
    }
    #[test]
    fn invalid_members_and_conflicts_do_not_change_journal() {
        let mut p = Data::default();
        for list in [
            vec![ANONYMOUS],
            vec![Principal::management_canister()],
            vec![person(1)],
            vec![person(9)],
            vec![person(2), person(2)],
            (11..20).map(person).collect(),
        ] {
            assert_eq!(replace(&mut p, 0, &list), INVALID);
        }
        assert_eq!(p.revision(), 0);
        let full: Vec<_> = (11..19).map(person).collect();
        assert_eq!(replace(&mut p, 0, &full), OK);
        assert_eq!(replace(&mut p, 0, &[]), STALE);
        assert_eq!(replace(&mut p, 2, &[]), STALE);
        assert_eq!(p.revision(), 1);
        assert_eq!(p.members(), full);
        assert_eq!(replace(&mut p, 1, &[]), OK);
        assert!(p.members().is_empty());
        assert_eq!(p.revisions[&1].members(), full);
    }
    #[test]
    fn old_grant_does_not_revive_after_reattachment_or_role_change() {
        let mut p = Data::default();
        let operator = person(2);
        assert_eq!(p.permit(operator, false), None);
        assert_eq!(p.permit(ANONYMOUS, true), None);
        assert_eq!(replace(&mut p, 0, &[operator]), OK);
        let grant = p.permit(operator, false).unwrap();
        assert_ne!(p.permit(operator, true), Some(grant));
        assert_eq!(replace(&mut p, 1, &[]), OK);
        assert!(p.permit(operator, false).is_none());
        assert_eq!(replace(&mut p, 2, &[operator]), OK);
        assert_ne!(p.permit(operator, false), Some(grant));
        assert!(p.permit(person(1), true).is_some());
        assert!(p.permit(person(1), false).is_none());
    }
    #[test]
    fn revision_exhaustion_cannot_wrap_to_a_previous_grant() {
        let mut p = Data::default();
        let (_, c) = p.propose(0, &[], person(1), 1, |_| false).unwrap();
        p.revisions.insert(u64::MAX, c);
        assert_eq!(replace(&mut p, u64::MAX, &[person(2)]), FULL);
        assert_eq!(p.revision(), u64::MAX);
    }
}
