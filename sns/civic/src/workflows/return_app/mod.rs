pub mod memory;
pub mod operations;
pub mod rules;

use crate::workflows::Services;
use cdk_rsx_store::Scope;
use memory::current as Mem;
pub use operations::Operations;

cdk_rsx_takt::workflow!("return_app");

pub(crate) struct Factory(pub(crate) Services);

impl cdk_rsx_takt::DefinitionFactory for Factory {
    type Data = Mem::Progress;
    type Error = Mem::Error;
    type View<'a, 's>
        = generated::Workflow<Operations<'a, 's>>
    where
        Self: 'a,
        's: 'a;

    fn view<'a, 's>(&'a self, scope: &'a Scope<'s>) -> Self::View<'a, 's> {
        generated::Workflow::new(Operations::new(&self.0, scope))
    }
}

use crate::{
    root,
    types::AppOrigin,
    upgrades::{custody, custody_ic},
};
use Mem::{Decision, Progress, Request};
use cdk_rsx::{Principal, api};
use cdk_rsx_takt::{Key, Known, Phase};

fn pending(execution: u64, now: u64) -> Option<(Key, Progress)> {
    root::read(|app| {
        let saved = app.returns().status(execution, now)?;
        Ok(saved.and_then(|s| {
            s.nodes.into_iter().find_map(|node| {
                if node.uncertain && matches!(node.phase, Phase::Blocked(_)) {
                    Some((node.operation_key?, node.data))
                } else {
                    None
                }
            })
        }))
    })
}

pub(crate) fn blocked(execution: u64) -> bool {
    pending(execution, api::time()).is_some()
}

pub(crate) async fn recover(app: Principal, execution: u64) -> Result<(), String> {
    let (origin, secured_at) =
        root::read(|view| view.upgrades().select(|d| custody::held(d, app, execution)))?;
    let Some((key, input)) = pending(execution, api::time()) else {
        return Ok(());
    };
    let bound = match input {
        Progress::Request(r) => r.app == app,
        Progress::Permit(p) => p.app == app && p.secured_at == secured_at,
        _ => false,
    };
    let root = crate::config().root;
    if !bound || origin.app != app || key.execution != execution || api::canister_self() != root {
        return Err("app return visit mismatch".into());
    }
    let info = custody_ic::info(app).await?;
    resolve(key, origin, secured_at, &info, api::time())
}

fn resolve(
    key: Key,
    origin: AppOrigin,
    secured_at: u64,
    info: &custody_ic::Info,
    now: u64,
) -> Result<(), String> {
    let app = origin.app;
    let execution = key.execution;
    let proof = match rules::observe(app, crate::config().root, &origin, secured_at, info) {
        Some(done @ Decision::Confirm(_)) => done,
        // A helper only authorizes another inspection. A fresh workflow
        // visit must verify sole custody again before another settings call.
        Some(Decision::Send(_)) => Decision::Recheck(Request { app }),
        _ => return Err("app return evidence unavailable".into()),
    };
    root::with(|view| {
        let held = view
            .upgrades()
            .select(|d| custody::held(d, app, execution))?;
        if held != Ok((origin, secured_at)) {
            return Ok(Err("app return already advanced".into()));
        }
        // Takt atomically matches the blocked visit, including its task key.
        // Concurrent helpers and late replies cannot advance it twice.
        Ok(view
            .returns()
            .resolve(key, Known::Ok(Progress::Decision(proof)), now)?
            .map_err(|_| "app return already advanced".to_owned()))
    })
}

#[cfg(test)]
mod tests;
