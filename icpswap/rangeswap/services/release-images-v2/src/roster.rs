//! An installer controller can replace uploaders but cannot approve an
//! image, clear another person's bytes, install code or alter the registry.
use crate::{CONTROL, Manifest, api, releases, root, update};
use cdk_rsx::Principal;

#[cdk_rsx::dto]
pub struct Roster {
    pub service: Principal,
    pub registry: Principal,
    pub approver: Principal,
    pub revision: u32,
    pub first: Principal,
    pub second: Principal,
    pub high: u64,
    pub version: u64,
    pub staged: Option<Manifest>,
    pub limit: u32,
    pub paused: bool,
    pub blocked: bool,
}

#[cdk_rsx::dto]
#[derive(PartialEq, Eq)]
pub struct RosterChange {
    pub service: Principal,
    pub registry: Principal,
    pub approver: Principal,
    pub revision: u32,
    pub first: Principal,
    pub second: Principal,
    pub high: u64,
    pub version: u64,
    pub staged: Option<Manifest>,
    pub next_first: Principal,
    pub next_second: Principal,
}

#[cdk_rsx::dto]
pub struct Receipt {
    pub revision: u32,
    pub by: Principal,
    pub change: RosterChange,
}

#[cfg(target_family = "wasm")]
fn authenticated_controller() -> Result<(), String> {
    let caller = api::msg_caller();
    if caller == Principal::anonymous() || caller.as_slice().is_empty() {
        return Err("authenticated controller required".into());
    }
    cdk_rsx::guards::controller()
}

fn roster() -> Option<Roster> {
    root::read(|app| {
        app.releases()
            .roster(api::canister_self(), cdk_rsx::dispatch::is_paused())
    })
}

fn receipt(revision: u32) -> Option<Receipt> {
    root::read(|app| app.releases().receipt(api::canister_self(), revision))
}

#[cdk_rsx::query(guard=authenticated_controller,request_limits=CONTROL)]
fn installer_roster() -> Option<Roster> {
    roster()
}

#[cdk_rsx::update(guard=authenticated_controller,request_limits=CONTROL)]
fn read_installer_roster() -> Option<Roster> {
    roster()
}

#[cdk_rsx::query(guard=authenticated_controller,request_limits=CONTROL)]
fn installer_rotation(revision: u32) -> Option<Receipt> {
    receipt(revision)
}

#[cdk_rsx::update(guard=authenticated_controller,request_limits=CONTROL)]
fn read_installer_rotation(revision: u32) -> Option<Receipt> {
    receipt(revision)
}

#[cdk_rsx::update(guard=authenticated_controller,request_limits=CONTROL)]
fn set_installer_admins(change: RosterChange) -> u8 {
    update(releases::Action::Replace {
        service: api::canister_self(),
        request: &change,
    })
}
