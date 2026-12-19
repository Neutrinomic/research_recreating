use crate::{
    book::{Action, Activation, Control, OK},
    root,
};
use cdk_rsx::{Principal, api};

fn control(change: Control) -> bool {
    let actor = api::msg_caller();
    root::with(|app| {
        Ok(app
            .book()
            .record(app.history(), Action::Govern { actor, change })?
            == OK)
    })
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn authorize_registry(registry: Principal) -> bool {
    registry != api::canister_self() && control(Control::Pin(registry))
}

#[cdk_rsx::update]
fn activate_pool(
    creation: u64,
    creator: Principal,
    ledger0: Principal,
    ledger1: Principal,
    fee0: u64,
    fee1: u64,
    tier: u32,
    spacing: i32,
    sqrt: Vec<u64>,
) -> bool {
    let Ok(sqrt) = sqrt.try_into() else {
        return false;
    };
    if [ledger0, ledger1].contains(&api::canister_self()) {
        return false;
    }
    control(Control::Activate(Activation {
        registry: api::msg_caller(),
        creation,
        creator,
        ledgers: [ledger0, ledger1],
        fees: [fee0, fee1],
        tier,
        spacing,
        sqrt,
    }))
}

#[cdk_rsx::update]
fn retire_pool(creation: u64) -> bool {
    control(Control::Retire {
        registry: api::msg_caller(),
        creation,
    })
}

#[cdk_rsx::query]
fn registry_status(creation: u64) -> u8 {
    root::read(|app| {
        let p = app.book().policy()?;
        Ok(
            if creation == 0
                || p.activation.registry != api::msg_caller()
                || p.activation.creation != creation
            {
                0
            } else if p.retired {
                2
            } else {
                1
            },
        )
    })
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn set_access(principal: Principal, role: u8) -> bool {
    if principal == api::canister_self() || (role == 1 && api::is_controller(&principal)) {
        return false;
    }
    control(Control::Rule { principal, role })
}

#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
fn set_fee_receiver(receiver: Principal) -> bool {
    receiver != api::canister_self() && control(Control::Receiver(receiver))
}

#[cdk_rsx::update]
fn set_orders_enabled(enabled: bool) -> bool {
    let caller = api::msg_caller();
    let allowed =
        api::is_controller(&caller) || root::read(|a| Ok(a.book().policy()?.role(caller) == 3));
    allowed && control(Control::Orders(enabled))
}

#[cdk_rsx::update]
fn set_operator_mode(mode: u8) -> bool {
    let caller = api::msg_caller();
    root::with(|app| {
        // A delegated operator can adjust ordinary trading only.
        // Establishing or lifting a full freeze requires a controller.
        if app.book().policy()?.role(caller) != 3 || mode == 2 || app.book().config()?.2 == 2 {
            return Ok(false);
        }
        Ok(app
            .book()
            .record(app.history(), Action::Mode(caller, mode))?
            == OK)
    })
}
#[cdk_rsx::dto]
pub struct PoolTerms {
    pub registry: Principal,
    pub creation: u64,
    pub creator: Principal,
    pub retired: bool,
    pub fee_ppm: u32,
    pub spacing: i32,
    pub active: Vec<u64>,
    pub orders: bool,
    pub receiver: Principal,
    pub epoch: u64,
    pub role: u8,
    pub can_deposit: bool,
    pub can_exit: bool,
    pub protocol0: u64,
    pub protocol1: u64,
    pub next_request: u64,
    pub remaining: u64,
}

#[cdk_rsx::query]
fn pool_terms() -> PoolTerms {
    root::read(|app| {
        let b = app.book();
        let p = b.policy()?;
        let m = b.market()?;
        let caller = api::msg_caller();
        let a = p.activation;
        let [protocol0, protocol1] = b.protocol()?;
        Ok(PoolTerms {
            registry: a.registry,
            creation: a.creation,
            creator: a.creator,
            retired: p.retired,
            fee_ppm: m.fee_ppm,
            spacing: m.spacing,
            active: crate::liquidity::limbs(m.active),
            orders: p.orders,
            receiver: p.receiver,
            epoch: b.epoch()?,
            role: p.role(caller),
            can_deposit: b.permitted(caller, false)?,
            can_exit: b.permitted(caller, true)?,
            protocol0,
            protocol1,
            next_request: b.balances(caller)?.high.saturating_add(1),
            remaining: u64::from(
                b.remaining(caller, app.history().stats(0)?.expect("history").next_index)?,
            ),
        })
    })
}
/// A refreshed fee applies to future admissions only. Existing authorizations
/// retain their original explicit fees and the ledger must accept them.
#[cdk_rsx::update(guard=cdk_rsx::guards::controller)]
async fn refresh_fees() -> bool {
    read_fees(Probe::Controller, None).await
}

/// A signed caller can request a read of the pinned pair. No caller-supplied
/// price, token or account enters this update. Re-preview after success.
#[cdk_rsx::update]
async fn request_fee_refresh() -> bool {
    read_fees(Probe::Public, None).await
}

/// Refresh a single pinned ledger for exits during an outage on the other.
/// Shares the pair probe's rate limit. An epoch change invalidates the read.
#[cdk_rsx::update]
async fn request_asset_fee_refresh(asset: u8) -> bool {
    asset < 2 && read_fees(Probe::Public, Some(usize::from(asset))).await
}

#[cdk_rsx::query]
fn fee_refresh_after() -> u64 {
    root::read(|app| Ok(app.book().fee_refresh_after()))
}

#[cdk_rsx::query]
fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

enum Probe {
    Public,
    Controller,
    Restart,
}

pub(crate) async fn restart_fee_probe() -> bool {
    read_fees(Probe::Restart, None).await
}

// A real reprice rotates the epoch and revokes an active order generation.
// Do not let a maintenance wake turn into a cancellation or reassignment.
fn restart_probe_allowed(actor: Principal, epoch: u64) -> bool {
    !cdk_rsx::dispatch::is_paused()
        && api::is_controller(&actor)
        && root::read(|app| {
            let b = app.book();
            let policy = b.policy()?;
            Ok(policy.activation.creation != 0
                && !policy.retired
                && b.config()?.2 != 2
                && b.epoch()? == epoch
                && b.ticket()?.generation == 0
                && app.swaps().pending()? == 0
                && app.payments().pending()? == 0)
        })
}

async fn read_fees(probe: Probe, asset: Option<usize>) -> bool {
    let controller = !matches!(probe, Probe::Public);
    if cdk_rsx::dispatch::is_paused() {
        return false;
    }
    let actor = api::msg_caller();
    let (epoch, ledgers, mut fees) = root::read(|a| {
        let (ledgers, fees, _, _) = a.book().config()?;
        Ok((a.book().epoch()?, ledgers, fees))
    });
    let fresh = || !matches!(probe, Probe::Restart) || restart_probe_allowed(actor, epoch);
    if epoch == 0
        || !fresh()
        || (!controller && !root::with(|app| app.book().allow_fee_probe(actor, api::time())))
    {
        return false;
    }
    for (i, ledger) in ledgers.into_iter().enumerate() {
        if asset.is_some_and(|wanted| wanted != i) {
            continue;
        }
        let Some(fee) = crate::ledger::current_fee(ledger).await else {
            return false;
        };
        if !fresh() {
            return false;
        }
        fees[i] = fee;
    }
    if cdk_rsx::dispatch::is_paused()
        || (controller && !api::is_controller(&actor))
        || (!controller && !root::read(|a| a.book().permitted(actor, true)))
    {
        return false;
    }
    root::with(|app| {
        Ok(app.book().record(
            app.history(),
            Action::Refresh {
                actor,
                epoch,
                fees,
                now: api::time(),
            },
        )? == OK)
    })
}

#[cdk_rsx::update]
fn return_refused(id: u64, leg: u8) -> bool {
    let owner = api::msg_caller();
    root::with(|app| {
        Ok(app
            .book()
            .record(app.history(), Action::ReturnRefused { owner, id, leg })?
            == OK)
    })
}
