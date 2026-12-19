//! Fresh sales must prove exclusive app custody before accepting a bid.
//! The sole release destination is fixed before the original owner transfers
//! control. A successful sale never requires a controller change.
use super::{Command, Data, custody_ic};
use crate::{
    root, rows,
    types::{AppOrigin, Network},
    workflows::return_app::{self, Operations, generated, memory::current as stage},
};
use cdk_rsx::{Principal, api};
use serde::{Deserialize, Serialize};

const PENDING: u8 = 0;
const ABORTED: u8 = 1;
const COMMITTED: u8 = 2;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum Status {
    Prepared,
    Secured,
    Unchanged,
    Blocked,
    Returning,
    Returned,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(super) struct Entry {
    status: Status,
    // Preserve the original observation even if confirmation arrived late.
    original_changes: u64,
    execution: Option<u64>,
}

#[cdk_rsx::dto]
pub struct CustodyStatus {
    pub app: Principal,
    pub status: String,
    pub original_changes: Option<u64>,
    pub execution: Option<u64>,
}

#[derive(Serialize)]
pub(crate) struct Evidence {
    controllers: Vec<Principal>,
    wasm_hash: Vec<u8>,
    changes: u64,
    last_controllers: Option<Vec<Principal>>,
    last_origin: Principal,
}

impl From<custody_ic::Info> for Evidence {
    fn from(v: custody_ic::Info) -> Self {
        Self {
            controllers: v.controllers,
            wasm_hash: v.wasm_hash,
            changes: v.changes,
            last_controllers: v.last_controllers,
            last_origin: v.last_origin,
        }
    }
}

impl Evidence {
    fn before(&self, origin: &AppOrigin) -> bool {
        self.controllers == origin.controllers && self.wasm_hash == origin.wasm_hash
    }

    fn sole(&self, origin: &AppOrigin, baseline: u64, root: Principal) -> bool {
        self.wasm_hash == origin.wasm_hash
            && self.controllers == [root]
            && self.last_controllers.as_deref() == Some(&[root][..])
            && origin.controllers.contains(&self.last_origin)
            && baseline.checked_add(1) == Some(self.changes)
    }
}

#[derive(Serialize)]
pub(crate) enum Change {
    Prepare {
        app: Principal,
        caller: Principal,
        evidence: Evidence,
        now: u64,
        closes: u64,
    },
    Secure {
        app: Principal,
        root: Principal,
        evidence: Evidence,
        now: u64,
        closes: u64,
    },
    Decision {
        aborted: bool,
    },
    Inspect {
        app: Principal,
        root: Principal,
        evidence: Evidence,
        unchanged: bool,
    },
    Start {
        app: Principal,
        root: Principal,
        evidence: Evidence,
        execution: u64,
    },
    Finish {
        app: Principal,
        execution: u64,
    },
}

pub(super) enum ChangePlan {
    Row(Principal, Entry),
    Decision(u8),
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    // Network requires ten-byte canister IDs with the same two tag bytes.
    let id = |app: Principal| {
        let mut bytes = [0; 8];
        if let Some(prefix) = app.as_slice().get(..8) {
            bytes.copy_from_slice(prefix);
        }
        u64::from_be_bytes(bytes)
    };
    match *change {
        Change::Prepare { app, .. } => (8, id(app), 0),
        Change::Secure { app, .. } => (9, id(app), 0),
        Change::Decision { aborted } => (if aborted { 10 } else { 11 }, 0, 0),
        Change::Inspect { app, unchanged, .. } => (if unchanged { 12 } else { 13 }, id(app), 0),
        Change::Start { app, .. } => (14, id(app), 1),
        Change::Finish { app, .. } => (15, id(app), -1),
    }
}

fn all(data: &Data) -> Option<Vec<AppOrigin>> {
    (!data.custody_origins.is_empty()).then(|| rows::unpack(&data.custody_origins))
}

fn registered(data: &Data, app: Principal) -> Result<AppOrigin, String> {
    all(data)
        .ok_or("legacy app custody")?
        .into_iter()
        .find(|x| x.app == app)
        .ok_or_else(|| "unregistered app".into())
}

fn entry(data: &Data, app: Principal) -> Option<Entry> {
    data.custody.get(&app).map(|row| rows::unpack(row))
}

fn secured(data: &Data, app: Principal) -> bool {
    entry(data, app).is_some_and(|e| e.status == Status::Secured)
}

pub(super) fn eligible(data: &Data, app: Principal) -> bool {
    data.custody_origins.is_empty() || (data.custody_decision != ABORTED && secured(data, app))
}

fn ready(data: &Data) -> bool {
    data.custody_decision == PENDING
        && all(data).is_some_and(|origins| origins.iter().all(|o| secured(data, o.app)))
}

fn open(data: &Data, now: u64, closes: u64) -> Result<(), String> {
    if data.custody_decision != PENDING || now >= closes {
        return Err("app custody preparation closed".into());
    }
    Ok(())
}

pub(crate) fn held(
    data: &Data,
    app: Principal,
    execution: u64,
) -> Result<(AppOrigin, u64), String> {
    let saved = entry(data, app).ok_or("missing app custody")?;
    if data.custody_decision != ABORTED
        || saved.status != Status::Returning
        || saved.execution != Some(execution)
        || data.locks.contains_key(&app)
    {
        return Err("unmatched controller return".into());
    }
    Ok((registered(data, app)?, saved.original_changes + 1))
}

fn returning(data: &Data, app: Principal) -> Result<(AppOrigin, Entry), String> {
    if data.custody_decision != ABORTED || data.locks.contains_key(&app) {
        return Err("app return requires a confirmed abort".into());
    }
    let origin = registered(data, app)?;
    let saved = entry(data, app).ok_or("no verified original controllers")?;
    if saved.execution.is_some() {
        return Err("return already admitted".into());
    }
    Ok((origin, saved))
}

pub(super) fn decide(data: &Data, change: &Change) -> Result<ChangePlan, String> {
    match *change {
        Change::Prepare {
            app,
            caller,
            ref evidence,
            now,
            closes,
        } => {
            open(data, now, closes)?;
            let origin = registered(data, app)?;
            if entry(data, app).is_some() || !origin.controllers.contains(&caller) {
                return Err("only original controllers may prepare once".into());
            }
            if !evidence.before(&origin) || evidence.changes.checked_add(2).is_none() {
                return Err("original controllers or module hash mismatch".into());
            }
            Ok(ChangePlan::Row(
                app,
                Entry {
                    status: Status::Prepared,
                    original_changes: evidence.changes,
                    execution: None,
                },
            ))
        }
        Change::Secure {
            app,
            root,
            ref evidence,
            now,
            closes,
        } => {
            open(data, now, closes)?;
            let origin = registered(data, app)?;
            let mut saved = entry(data, app).ok_or("app was not prepared")?;
            if saved.status != Status::Prepared
                || !evidence.sole(&origin, saved.original_changes, root)
            {
                return Err(
                    "expected sole root, pinned hash and verified controller handoff".into(),
                );
            }
            saved.status = Status::Secured;
            Ok(ChangePlan::Row(app, saved))
        }
        Change::Decision { aborted } => {
            if data.custody_origins.is_empty() || data.custody_decision != PENDING {
                return Err("custody outcome already fixed or unavailable".into());
            }
            if !aborted && !ready(data) {
                return Err("cannot commit an unsecured sale".into());
            }
            Ok(ChangePlan::Decision(if aborted {
                ABORTED
            } else {
                COMMITTED
            }))
        }
        Change::Inspect {
            app,
            root,
            ref evidence,
            unchanged,
        } => {
            let (origin, mut saved) = returning(data, app)?;
            let untouched = evidence.before(&origin) && evidence.changes == saved.original_changes;
            if evidence.sole(&origin, saved.original_changes, root)
                || unchanged != untouched
                || matches!(saved.status, Status::Blocked)
                || (unchanged && saved.status != Status::Prepared)
            {
                return Err("stale app observation".into());
            }
            saved.status = if unchanged {
                Status::Unchanged
            } else {
                Status::Blocked
            };
            Ok(ChangePlan::Row(app, saved))
        }
        Change::Start {
            app,
            root,
            ref evidence,
            execution,
        } => {
            let (origin, mut saved) = returning(data, app)?;
            if !evidence.sole(&origin, saved.original_changes, root) {
                return Err("unverified controller handoff".into());
            }
            saved.status = Status::Returning;
            saved.execution = Some(execution);
            Ok(ChangePlan::Row(app, saved))
        }
        Change::Finish { app, execution } => {
            held(data, app, execution)?;
            let mut saved = entry(data, app).expect("held entry");
            saved.status = Status::Returned;
            Ok(ChangePlan::Row(app, saved))
        }
    }
}

pub(super) fn apply(data: &mut Data, plan: ChangePlan) {
    match plan {
        ChangePlan::Row(app, entry) => {
            data.custody.insert(app, rows::pack(&entry));
        }
        ChangePlan::Decision(value) => data.custody_decision = value,
    }
}

fn select<T>(f: impl FnOnce(&Data) -> T) -> T {
    root::read(|app| app.upgrades().select(f))
}

fn commit(change: Change) -> Result<(), String> {
    root::with(|app| {
        app.upgrades()
            .dispatch(app.audit(), &Command::Custody(change))
    })
    .map(|_| ())
}

pub(crate) fn origins() -> Option<Vec<AppOrigin>> {
    select(all)
}

// A single already-armed wake can follow the final outcome. Do not keep
// charging root forever for successful sales or completed returns. An
// unchanged preparation can still receive a late transfer and must be polled.
fn pending_work(data: &Data, apps: &[Principal]) -> bool {
    if apps.is_empty() || data.custody_origins.is_empty() {
        return false;
    }
    match data.custody_decision {
        PENDING => true,
        ABORTED => apps
            .iter()
            .any(|&app| entry(data, app).is_some_and(|s| s.status != Status::Returned)),
        _ => false,
    }
}

pub(crate) fn needs_wake(apps: &[Principal]) -> bool {
    select(|d| pending_work(d, apps))
}

pub(crate) fn ready_for_upgrade(app: Principal) -> bool {
    select(|d| eligible(d, app))
}

#[cdk_rsx::query]
fn custody_origins() -> Option<Vec<AppOrigin>> {
    origins()
}

#[cdk_rsx::query]
fn app_custody(app: Principal) -> Option<CustodyStatus> {
    if api::canister_self() != crate::config().root {
        return None;
    }
    let (saved, aborted) = select(|d| {
        registered(d, app).ok()?;
        Some((entry(d, app), d.custody_decision == ABORTED))
    })?;
    let execution = saved.and_then(|e| e.execution);
    let status = match saved.map(|e| e.status) {
        None if aborted => "Unchanged",
        None => "Unprepared",
        Some(Status::Prepared) => "Prepared",
        Some(Status::Secured) => "Secured",
        Some(Status::Unchanged) => "Unchanged",
        Some(Status::Blocked) => "Blocked",
        Some(Status::Returning) if execution.is_some_and(return_app::blocked) => "Blocked",
        Some(Status::Returning) => "Returning",
        Some(Status::Returned) => "Returned",
    };
    Some(CustodyStatus {
        app,
        status: status.into(),
        execution,
        original_changes: saved.map(|e| e.original_changes),
    })
}

#[cdk_rsx::update]
async fn prepare_app(app: Principal) -> Result<(), String> {
    let c = crate::root_role()?;
    let caller = crate::caller();
    let prepared = select(|d| {
        open(d, crate::now(), c.closes)?;
        if !registered(d, app)?.controllers.contains(&caller) {
            return Err("only original controllers may prepare".to_owned());
        }
        Ok(entry(d, app).is_some())
    })?;
    if prepared {
        return Ok(());
    }
    let evidence = custody_ic::info(app).await?.into();
    commit(Change::Prepare {
        app,
        caller,
        evidence,
        now: crate::now(),
        closes: c.closes,
    })
}

#[cdk_rsx::update]
async fn confirm_app(app: Principal) -> Result<(), String> {
    let c = crate::root_role()?;
    let confirmed = select(|d| {
        open(d, crate::now(), c.closes)?;
        let saved = entry(d, app).ok_or("app was not prepared")?;
        Ok::<_, String>(saved.status == Status::Secured)
    })?;
    if confirmed {
        return Ok(());
    }
    let evidence = custody_ic::info(app).await?.into();
    commit(Change::Secure {
        app,
        root: c.root,
        evidence,
        now: crate::now(),
        closes: c.closes,
    })
}

// This is an inter-canister update. Re-read all registered targets before
// allowing the swap to rely on them. Neither a user nor an app supplies
// any of the management observations used in this decision.
#[cdk_rsx::update]
async fn custody_ready() -> Result<(), String> {
    let c = crate::root_role()?;
    if crate::caller() != c.swap {
        return Err("only swap may verify custody".into());
    }
    if !select(ready) || crate::now() >= c.closes {
        return Err("app custody is not ready".into());
    }
    for origin in origins().ok_or("legacy app custody")? {
        let baseline = select(|d| entry(d, origin.app))
            .ok_or("missing app preparation")?
            .original_changes;
        let evidence = Evidence::from(custody_ic::info(origin.app).await?);
        if !evidence.sole(&origin, baseline, c.root) {
            return Err("app custody evidence changed".into());
        }
    }
    if !select(ready) || crate::now() >= c.closes {
        return Err("app custody window closed".into());
    }
    Ok(())
}

async fn aborted(c: &Network) -> Result<bool, String> {
    if select(|d| d.custody_origins.is_empty()) {
        return Err("legacy app custody".into());
    }
    if select(|d| d.custody_decision) == PENDING {
        // Swap only replies with a bool for a final outcome. A pending
        // sale, missing reply, or malformed reply cannot authorize release.
        let aborted = crate::peer::<bool>(c.swap, "swap_custody_aborted", ()).await?;
        if select(|d| d.custody_decision) == PENDING {
            commit(Change::Decision { aborted })?;
        }
    }
    Ok(select(|d| d.custody_decision == ABORTED))
}

fn admit(
    app: Principal,
    root_id: Principal,
    evidence: Evidence,
    now_ns: u64,
) -> Result<(), String> {
    root::with(|view| {
        let owner = view.upgrades();
        let (origin, saved) = match owner.select(|d| returning(d, app))? {
            Ok(valid) => valid,
            Err(e) => return Ok(Err(e)),
        };
        if !evidence.sole(&origin, saved.original_changes, root_id) {
            let unchanged = evidence.before(&origin) && evidence.changes == saved.original_changes;
            // Do not write unbounded records for polling an app whose
            // owner never handed over, or whose evidence is still invalid.
            if (unchanged && saved.status == Status::Prepared)
                || (!unchanged && saved.status != Status::Blocked)
            {
                let change = Change::Inspect {
                    app,
                    root: root_id,
                    evidence,
                    unchanged,
                };
                if let Err(e) = owner.dispatch(view.audit(), &Command::Custody(change))? {
                    return Ok(Err(e));
                }
            }
            return Ok(
                if unchanged && matches!(saved.status, Status::Prepared | Status::Unchanged) {
                    Ok(())
                } else {
                    Err("app controller evidence cannot authorize return".into())
                },
            );
        }
        if !view.audit().available(5, 2)? {
            return Ok(Err("controller return history full".into()));
        }
        let workflow = generated::Workflow::new(Operations::new(view.services(), view.scope()));
        let request = stage::Progress::Request(stage::Request { app });
        let Ok(execution) = view.returns().send(&workflow, request, now_ns, 0)? else {
            return Ok(Err("controller return queue full".into()));
        };
        // No inline step runs before the hold. A failure at this point
        // must roll back both the Takt admission and the recorded grant.
        owner
            .dispatch(
                view.audit(),
                &Command::Custody(Change::Start {
                    app,
                    root: root_id,
                    evidence,
                    execution,
                }),
            )?
            .expect("checked controller return with reserved completion");
        Ok(Ok(()))
    })
}

async fn resume(app: Principal, root_id: Principal) -> Result<(), String> {
    let Some(saved) = select(|d| entry(d, app)) else {
        return Err("app was not prepared".into());
    };
    if saved.status == Status::Returned {
        return Ok(());
    }
    if let Some(execution) = saved.execution {
        return return_app::recover(app, execution).await;
    }
    let evidence = custody_ic::info(app).await?.into();
    if select(|d| entry(d, app)).is_some_and(|e| e.execution.is_some()) {
        return Ok(());
    }
    admit(app, root_id, evidence, api::time())
}

#[cdk_rsx::update]
async fn resume_return(app: Principal) -> Result<(), String> {
    let c = crate::root_role()?;
    select(|d| registered(d, app))?;
    if !aborted(&c).await? {
        return Err("committed sale cannot release app control".into());
    }
    resume(app, c.root).await
}

// Scan only a bounded registry. Rotating the starting point keeps an
// unavailable target from consuming every wake. The cursor is only a
// scheduling hint. After a KEEP the durable entries still decide work.
thread_local! {
    static CURSOR: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
pub(crate) async fn advance() {
    let c = crate::config();
    if api::canister_self() != c.root || crate::now() < c.closes || c.apps.is_empty() {
        return;
    }
    if !matches!(aborted(&c).await, Ok(true)) {
        return;
    }
    let start = CURSOR.get() % c.apps.len();
    let mut dispatched = 0;
    for offset in 0..c.apps.len() {
        let i = (start + offset) % c.apps.len();
        let app = c.apps[i];
        let Some(saved) = select(|d| entry(d, app)) else {
            continue;
        };
        if saved.status == Status::Returned {
            continue;
        }
        let root_id = c.root;
        cdk_rsx::futures::spawn(async move {
            let _ = resume(app, root_id).await;
        });
        dispatched += 1;
        if dispatched == 4 {
            CURSOR.set(i + 1);
            break;
        }
    }
}

#[cfg(test)]
pub(crate) fn seed_return(
    c: &Network,
    origin: &AppOrigin,
    original_changes: u64,
    now_ns: u64,
) -> Result<u64, String> {
    let app = origin.app;
    let caller = origin.controllers[0];
    commit(Change::Prepare {
        app,
        caller,
        evidence: Evidence {
            controllers: origin.controllers.clone(),
            wasm_hash: origin.wasm_hash.clone(),
            changes: original_changes,
            last_controllers: None,
            last_origin: caller,
        },
        now: c.opens,
        closes: c.closes,
    })?;
    let sole = || Evidence {
        controllers: vec![c.root],
        wasm_hash: origin.wasm_hash.clone(),
        changes: original_changes + 1,
        last_controllers: Some(vec![c.root]),
        last_origin: caller,
    };
    commit(Change::Secure {
        app,
        root: c.root,
        evidence: sole(),
        now: c.opens,
        closes: c.closes,
    })?;
    commit(Change::Decision { aborted: true })?;
    admit(app, c.root, sole(), now_ns)?;
    select(|d| entry(d, app))
        .and_then(|e| e.execution)
        .ok_or("no admission".into())
}

#[cfg(test)]
#[path = "custody_tests.rs"]
mod tests;
