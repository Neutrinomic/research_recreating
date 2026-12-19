//! Registry governance has separate validators and operators. Management
//! status is obtained by the canister. A proposal alone grants no permission.
use crate::{
    book::{governance::*, *},
    govern, management, record, root,
};
use cdk_rsx::{Principal, api, call::Call};
const UNKNOWN: u8 = 10;

#[cdk_rsx::dto]
pub struct Service {
    pub registry: Principal,
    pub version: String,
    pub ic_version: u64,
    pub release: u64,
    pub release_active: bool,
    pub cycles: u128,
    pub create_cost: u128,
}
#[cdk_rsx::query]
fn service_info() -> Service {
    let c = root::read(|a| a.book().metadata());
    let r = root::read(|a| a.book().release());
    Service {
        registry: api::canister_self(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        ic_version: api::canister_version(),
        release: r.version,
        release_active: r.version > 0 && c.ready && c.hash == r.hash,
        cycles: api::canister_cycle_balance(),
        create_cost: api::cost_create_canister(),
    }
}

fn auth(caller: Principal) -> Authority {
    Authority {
        caller,
        controller: api::is_controller(&caller),
    }
}
fn allowed(caller: Principal) -> Option<Roles> {
    root::read(|a| a.book().role_list(auth(caller)))
}
fn staff(admins: &[Principal], validators: &[Principal]) -> Verdict<Roles> {
    let list = Roles::new(admins, validators)?;
    if admins
        .iter()
        .chain(validators)
        .any(|p| *p == api::canister_self() || api::is_controller(p))
    {
        return Err(INVALID);
    }
    Ok(list)
}

#[cdk_rsx::query]
fn get_admins() -> (Vec<Principal>, Vec<Principal>) {
    let list = allowed(api::msg_caller()).unwrap_or_default();
    let members = |a: [Principal; 8]| a.into_iter().filter(|p| valid(*p)).collect::<Vec<_>>();
    (members(list.admins), members(list.validators))
}
#[cdk_rsx::query]
fn validate_admins(admins: Vec<Principal>, validators: Vec<Principal>) -> u8 {
    let caller = api::msg_caller();
    if allowed(caller).is_none() {
        return UNAUTHORIZED;
    }
    match staff(&admins, &validators) {
        Ok(r) => root::read(|a| a.book().validate_staff(auth(caller), r))
            .err()
            .unwrap_or(0),
        Err(code) => code,
    }
}
#[cdk_rsx::update]
fn set_admins(admins: Vec<Principal>, validators: Vec<Principal>) -> u8 {
    let caller = api::msg_caller();
    if allowed(caller).is_none() {
        return UNAUTHORIZED;
    }
    match staff(&admins, &validators) {
        Ok(r) => govern(Admin::Staff(r)),
        Err(code) => code,
    }
}

#[cdk_rsx::dto]
pub struct Profile {
    pub creation: u64,
    pub pool: Principal,
    pub version: u64,
    pub cycles: u128,
    pub hash: Vec<u8>,
}
async fn observe(creation: u64) -> Option<(Checked, u64, u128)> {
    if cdk_rsx::dispatch::is_paused() {
        return None;
    }
    let p = root::read(|a| a.book().by_creation(creation))?;
    if p.phase != ACTIVE || p.hash == [0; 32] {
        return None;
    }
    let governance = root::read(|a| a.book().metadata()).governance;
    let status = management::status(p.id, governance).await?;
    if status.module_hash.as_deref() != Some(&p.hash[..]) {
        return None;
    }
    let current = root::read(|a| a.book().by_creation(creation))?;
    if current.phase != ACTIVE || current.id != p.id || current.hash != p.hash {
        return None;
    }
    Some((
        Checked {
            id: p.id,
            hash: p.hash,
            governance,
        },
        status.version,
        status.cycles.0.try_into().ok()?,
    ))
}
#[cdk_rsx::update]
async fn pool_profile(creation: u64) -> Option<Profile> {
    let caller = api::msg_caller();
    allowed(caller)?;
    let (checked, version, cycles) = observe(creation).await?;
    allowed(caller)?;
    Some(Profile {
        creation,
        pool: checked.id,
        version,
        cycles,
        hash: checked.hash.to_vec(),
    })
}

#[cdk_rsx::dto]
pub struct BatchStatus {
    pub id: u64,
    pub owner: Principal,
    pub revision: u16,
    pub kind: u8,
    pub value: u8,
    pub subject: Principal,
    pub targets: Vec<u64>,
    pub versions: Vec<u64>,
    pub states: Vec<u8>,
}
#[cdk_rsx::query]
fn batch_status(id: u64) -> Option<BatchStatus> {
    let caller = api::msg_caller();
    let b = root::read(|a| a.book().batch(auth(caller), id))?;
    let p = b.plan;
    Some(BatchStatus {
        id,
        owner: b.caller,
        revision: p.stamp,
        kind: p.op,
        value: p.value,
        subject: p.subject,
        targets: p.targets[p.indices()].to_vec(),
        versions: p.versions[p.indices()].to_vec(),
        states: b.states[p.indices()].to_vec(),
    })
}

async fn validate(caller: Principal, plan: Verdict<Proposal>, review: bool) -> Verdict<Proposal> {
    let p = plan?;
    if cdk_rsx::dispatch::is_paused() {
        return Err(BUSY);
    }
    let recheck = || root::read(|a| a.book().validate_plan(auth(caller), p, review));
    recheck()?;
    if p.subject == api::canister_self() {
        return Err(INVALID);
    }
    for i in p.indices() {
        let (_, v, _) = observe(p.targets[i]).await.ok_or(DISABLED)?;
        recheck()?;
        if v != p.versions[i] {
            return Err(CONFLICT);
        }
    }
    Ok(p)
}

#[cdk_rsx::update]
async fn validate_batch(
    id: u64,
    revision: u16,
    kind: u8,
    value: u8,
    subject: Principal,
    targets: Vec<u64>,
    versions: Vec<u64>,
) -> u8 {
    let p = Proposal::new(id, revision, kind, value, subject, &targets, &versions);
    validate(api::msg_caller(), p, true)
        .await
        .err()
        .unwrap_or(0)
}

#[cdk_rsx::update]
async fn execute_batch(
    id: u64,
    revision: u16,
    kind: u8,
    value: u8,
    subject: Principal,
    targets: Vec<u64>,
    versions: Vec<u64>,
) -> u8 {
    let caller = api::msg_caller();
    let plan = Proposal::new(id, revision, kind, value, subject, &targets, &versions);
    let p = match validate(caller, plan, false).await {
        Ok(p) => p,
        Err(code) => return code,
    };
    let code = record(Action::BatchStart(auth(caller), p));
    if code != 0 {
        return code;
    }
    for i in p.indices() {
        let result = run(caller, p, i).await;
        if result != 0 {
            // A sent call stays held. Only unsent entries are skipped.
            record(Action::BatchSkip(id));
            return result;
        }
    }
    0
}

async fn run(caller: Principal, p: Proposal, i: usize) -> u8 {
    let Some((checked, version, _)) = observe(p.targets[i]).await else {
        return DISABLED;
    };
    if version != p.versions[i] {
        return CONFLICT;
    }
    let (floor, observed_version) = if crate::observation::supports(checked.hash) && p.op != RETIRE
    {
        let Some(floor) = crate::observation::cursor(checked.id).await else {
            return DISABLED;
        };
        let Some((proof, v, _)) = observe(p.targets[i]).await else {
            return DISABLED;
        };
        // The authorized history_page runs as one replicated call. It
        // advances the pool version once. Any other delta fences dispatch.
        if version.checked_add(1) != Some(v) || proof.hash != checked.hash || proof.id != checked.id
        {
            return CONFLICT;
        }
        (floor, v)
    } else {
        (0, version)
    };
    // A controller could have been removed during the peer checks while
    // retaining a delegated admin role. No await between this check and send.
    let authority = auth(caller);
    if let Err(code) = root::read(|a| a.book().authorize_send(authority, p)) {
        return code;
    }
    let code = record(Action::BatchSend(
        authority,
        p.id,
        i as u8,
        checked,
        observed_version,
        floor,
    ));
    if code != 0 {
        return code;
    }
    let target = checked.id;
    let call = match p.op {
        ACCESS => Call::bounded_wait(target, "set_access").with_args(&(p.subject, p.value)),
        MODE => Call::bounded_wait(target, "set_mode").with_arg(p.value),
        ORDERS => Call::bounded_wait(target, "set_orders_enabled").with_arg(p.value == 1),
        RETIRE => Call::bounded_wait(target, "retire_pool").with_arg(p.targets[i]),
        _ => unreachable!("validated proposal"),
    };
    let accepted = call
        .change_timeout(30)
        .await
        .ok()
        .and_then(|r| r.wire::<bool>().ok());
    // Prefer a command-specific history record when available. An
    // intervening event may shift its index. The authenticated direct response
    // is still conclusive on its own. An unknown never triggers a retry.
    if floor > 0
        && accepted != Some(false)
        && crate::observation::confirm(caller, p, i, checked, floor).await
    {
        return 0;
    }
    let Some(accepted) = accepted else {
        return UNKNOWN;
    };
    let result = record(Action::BatchReply(p.id, i as u8, accepted));
    if result != 0 {
        return result;
    }
    if accepted { 0 } else { DISABLED }
}

pub(super) async fn admit_retirement(caller: Principal, creation: u64) -> bool {
    let before = root::read(|a| a.book().metadata());
    if !valid(caller) || (caller != before.governance && !api::is_controller(&caller)) {
        return false;
    }
    if observe(creation).await.is_none() {
        return false;
    }
    let now = root::read(|a| a.book().metadata());
    before.changes == now.changes
        && record(Action::Govern(auth(caller), Admin::Retire(creation))) == 0
}
