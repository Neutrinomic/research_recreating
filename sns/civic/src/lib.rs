//! Civic. One prepared image, with the role fixed by its principal at install.
#![feature(arbitrary_self_types_pointers)]
#![cfg_attr(not(target_family = "wasm"), allow(unused_imports, dead_code))]

mod audit;
mod council;
mod funds;
mod grants;
mod history;
mod ledger;
mod root;
mod rows;
mod runtime;
mod settings;
mod swap;
mod types;
mod upgrades;
mod workflows;

use cdk_rsx::{Principal, api, call::Call};
use types::Network;

pub(crate) fn valid_id(p: Principal) -> bool {
    p != Principal::management_canister() && p != Principal::anonymous()
}
fn caller() -> Principal {
    api::msg_caller()
}
fn now() -> u64 {
    api::time() / 1_000_000_000
}

fn reward_parameters() -> types::RewardParameters {
    root::read(|app| app.council().select(council::parameters))
}
// Shared code is installed under three principals. An address or a
// plausible empty balance from the wrong one could misdirect a deposit.
fn require_role(selector: fn(&Network) -> Principal) {
    assert_eq!(
        api::canister_self(),
        selector(&config()),
        "wrong Civic query role"
    );
}

mod queries {
    #[cdk_rsx::query]
    fn role() -> String {
        let c = super::config();
        let here = super::api::canister_self();
        if here == c.governance {
            "governance"
        } else if here == c.swap {
            "swap"
        } else if here == c.root {
            "root"
        } else {
            "unknown"
        }
        .to_owned()
    }

    #[cdk_rsx::query]
    fn reward_parameters() -> crate::types::RewardParameters {
        super::reward_parameters()
    }
    #[cdk_rsx::query]
    fn config() -> crate::types::Config {
        super::config().config
    }

    #[cdk_rsx::query]
    fn token_index() -> Option<cdk_rsx::Principal> {
        super::config().index
    }

    /// Static configured IDs only. Live archive ranges belong to the ledger.
    #[cdk_rsx::query]
    fn list_sns_canisters() -> crate::types::CanisterDirectory {
        super::require_role(|c| c.root);
        let c = super::config();
        crate::types::CanisterDirectory {
            governance: c.governance,
            root: c.root,
            swap: c.swap,
            ledger: c.token,
            index: c.index,
            icp: c.icp,
            dapps: c.config.apps,
        }
    }
}
fn config() -> Network {
    root::read(|app| app.settings().config())
}

fn authorized(role: fn(&Network) -> Principal) -> Result<Network, String> {
    let c = config();
    if api::canister_self() != role(&c) {
        return Err("wrong role".into());
    }
    if !valid_id(caller()) {
        return Err("authentication required".into());
    }
    Ok(c)
}
fn governance() -> Result<Network, String> {
    authorized(|c| c.governance)
}
fn swap_role() -> Result<Network, String> {
    authorized(|c| c.swap)
}
fn root_role() -> Result<Network, String> {
    authorized(|c| c.root)
}
fn live() -> Result<Network, String> {
    let c = governance()?;
    if !council::stats().live {
        return Err("governance inactive".into());
    }
    Ok(c)
}

async fn peer<T: serde::de::DeserializeOwned>(
    target: Principal,
    method: &str,
    args: impl serde::Serialize,
) -> Result<T, String> {
    Call::bounded_wait(target, method)
        .with_args(&args)
        .await
        .map_err(|_| "peer response unavailable")?
        .wire::<Result<T, String>>()
        .map_err(|_| "invalid peer reply")?
}

// Capture the guard before the timer is polled. A normal wake drops it
// immediately, before any await. If that first turn traps, IC rollback
// restores the unpolled one-shot (including this guard). RSX timers 0.1.5
// drops that task outside its table borrow on a terminal rejection, giving
// the next minute a fresh chance. Transient rejections retry the same task.
// This timer is never cancelled. Takt continuations use Reactor separately.
struct Rearm;

impl Drop for Rearm {
    fn drop(&mut self) {
        // KEEP drops registrations after detaching the old root. The new
        // root schedules its own timer only after restoring the Store.
        if root::is_bound() {
            schedule();
        }
    }
}

pub(crate) fn schedule() {
    let c = config();
    let this = api::canister_self();
    if this == c.root && !upgrades::custody::needs_wake(&c.apps) {
        return;
    }
    let next = Rearm;
    cdk_rsx_timers::set_timer(std::time::Duration::from_secs(60), async move {
        drop(next);
        if this == c.root {
            upgrades::custody::advance().await;
        } else if this == c.governance {
            council::advance();
            if reward_parameters().enabled() && council::stats().live {
                council::maturity::advance().await;
                council::rewards::advance().await;
            }
        } else {
            swap::advance(c).await
        }
    });
}
