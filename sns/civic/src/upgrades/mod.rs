//! Every upgrade on the dedicated root binds one proposal, one target lock,
//! one immutable KEEP payload and exactly one Takt execution.
mod api;
pub(crate) mod custody;
pub(crate) mod custody_ic;
pub(crate) mod management;

use crate::{
    rows,
    types::{DAY, Network, Upgrade},
    workflows::upgrade::memory::current::Reason,
};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Vec as Retained;
use memory::current::Data;
use sha2::{Digest, Sha256};

crate::owner!(upgrades, Upgrades, 5);

pub(crate) fn initial<'s>(
    scope: &cdk_rsx_store::Scope<'s>,
    origins: Vec<crate::types::AppOrigin>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    scope.create(
        &OwnerMemory::KEY,
        Data {
            custody_origins: rows::pack(&origins),
            ..Data::default()
        },
    )
}

pub(crate) fn convert<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    old: cdk_rsx_store::Detached<'s, memory::v1::Memory>,
) -> cdk_rsx_store::Result<cdk_rsx_store::Detached<'s, OwnerMemory::Memory>> {
    up.convert(
        old,
        &memory::v1::KEY,
        &OwnerMemory::KEY,
        |_, prior| Ok(prior.into()),
        |_, (), ()| Ok(()),
    )
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Job {
    pub id: u64,
    pub execution: u64,
    pub spec: Upgrade,
    pub decided: u64,
    pub status: String,
    pub since: u64,
}

impl Job {
    pub(crate) fn live(&self, now: u64) -> bool {
        window(self.decided, now).is_ok()
    }
}

fn window(decided: u64, now: u64) -> Result<(), String> {
    match now.checked_sub(decided) {
        Some(age) if age >= 8 * DAY => Err("upgrade expired".into()),
        Some(age) if age >= DAY => Ok(()),
        _ => Err("upgrade timelock".into()),
    }
}

fn registered(config: &Network, spec: &Upgrade) -> Result<(), String> {
    if !config.apps.contains(&spec.app)
        || !crate::valid_id(spec.app)
        || [
            config.root,
            config.governance,
            config.swap,
            config.token,
            config.icp,
        ]
        .contains(&spec.app)
    {
        return Err("unregistered app".into());
    }
    if spec.old_hash.len() != 32
        || spec.new_hash.len() != 32
        || spec.args_hash.len() != 32
        || spec.old_hash == spec.new_hash
    {
        return Err("invalid or unchanged upgrade hashes".into());
    }
    Ok(())
}

pub(crate) fn verify(spec: &Upgrade, wasm: &[u8], args: &[u8]) -> Result<(), String> {
    // Limit the complete governance-to-root message, including both blobs.
    // Refuse compressed payloads so status can identify these exact bytes.
    if wasm.len() > 1_800_000 || args.len() > 65_536 || !wasm.starts_with(b"\0asm\x01\0\0\0") {
        return Err("invalid Wasm image or bundle size".into());
    }
    if Sha256::digest(wasm)[..] != spec.new_hash || Sha256::digest(args)[..] != spec.args_hash {
        return Err("upgrade hash mismatch".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub(crate) enum Command {
    Open {
        authority: Principal,
        config: Network,
        job: Job,
        #[serde(with = "serde_bytes")]
        wasm: Vec<u8>,
        #[serde(with = "serde_bytes")]
        args: Vec<u8>,
    },
    Check {
        id: u64,
        execution: u64,
        now: u64,
        predecessor: bool,
        proceed: bool,
    },
    Authorize {
        id: u64,
        execution: u64,
        now: u64,
        paused: bool,
        drained: bool,
        predecessor: bool,
        permit: bool,
    },
    Confirm {
        id: u64,
        execution: u64,
        now: u64,
    },
    Release {
        id: u64,
        execution: u64,
        now: u64,
        reason: Reason,
    },
    // Preserve all previous Rechain action ordinals.
    Custody(custody::Change),
}

fn audit(action: &Command) -> (u8, u64, i32) {
    match action {
        Command::Custody(change) => custody::audit(change),
        Command::Open { job, .. } => (1, job.id, 3),
        Command::Check {
            id, proceed: true, ..
        } => (2, *id, -1),
        Command::Check {
            id, proceed: false, ..
        } => (3, *id, -3),
        Command::Authorize {
            id, permit: true, ..
        } => (4, *id, -1),
        Command::Authorize {
            id, permit: false, ..
        } => (5, *id, -1),
        Command::Confirm { id, .. } => (6, *id, -1),
        Command::Release { id, .. } => (7, *id, -1),
    }
}

enum Plan {
    Open(Job, Vec<u8>, Vec<u8>),
    Move(Job),
    Close(Job),
    Custody(custody::ChangePlan),
}

pub(crate) fn job(data: &Data, id: u64) -> Option<Job> {
    data.jobs.get(&id).map(|row| rows::unpack(row))
}

pub(crate) fn held(data: &Data, id: u64, execution: u64) -> Result<Job, String> {
    let saved = job(data, id).ok_or("missing upgrade job")?;
    if saved.execution != execution || data.locks.get(&saved.spec.app) != Some(&id) {
        return Err("upgrade lock mismatch".into());
    }
    Ok(saved)
}

pub(crate) fn bundle(data: &Data, id: u64) -> Result<(&[u8], &[u8]), String> {
    let wasm = data.modules.get(&id).ok_or("missing module")?;
    let args = data.arguments.get(&id).ok_or("missing arguments")?;
    Ok((wasm, args))
}

fn decide(data: &Data, action: &Command) -> Result<Plan, String> {
    let advance = |id, execution, now, stages: &[&str]| {
        let mut current = held(data, id, execution)?;
        if !stages.contains(&current.status.as_str()) || current.since > now {
            return Err("stale upgrade transition".to_owned());
        }
        current.since = now;
        Ok(current)
    };
    match *action {
        Command::Custody(ref change) => custody::decide(data, change).map(Plan::Custody),
        Command::Open {
            authority,
            ref config,
            ref job,
            ref wasm,
            ref args,
        } => {
            if authority != config.governance {
                return Err("only governance".into());
            }
            registered(config, &job.spec)?;
            if !custody::eligible(data, job.spec.app) {
                return Err("app is not secured by root".into());
            }
            window(job.decided, job.since)?;
            if job.status != "Checking" || data.jobs.contains_key(&job.id) {
                return Err("duplicate upgrade proposal".into());
            }
            if data.locks.contains_key(&job.spec.app) {
                return Err("upgrade target busy".into());
            }
            verify(&job.spec, wasm, args)?;
            Ok(Plan::Open(job.clone(), wasm.clone(), args.clone()))
        }
        Command::Check {
            id,
            execution,
            now,
            predecessor,
            proceed,
        } => {
            let mut current = advance(id, execution, now, &["Checking"])?;
            if proceed != (current.live(now) && predecessor) {
                return Err("invalid preflight decision".into());
            }
            if !proceed {
                current.status = if current.live(now) {
                    "Stale"
                } else {
                    "Expired"
                }
                .into();
                return Ok(Plan::Close(current));
            }
            current.status = "Pausing".into();
            Ok(Plan::Move(current))
        }
        Command::Authorize {
            id,
            execution,
            now,
            paused,
            drained,
            predecessor,
            permit,
        } => {
            let mut current = advance(id, execution, now, &["Pausing"])?;
            if permit != (current.live(now) && paused && drained && predecessor) {
                return Err("invalid install decision".into());
            }
            if permit {
                let (wasm, args) = bundle(data, id)?;
                verify(&current.spec, wasm, args)?;
            }
            current.status = if permit { "Sent" } else { "Resuming" }.into();
            Ok(Plan::Move(current))
        }
        Command::Confirm { id, execution, now } => {
            // A reply may be late. Only the original dispatch is time-gated.
            let mut current = advance(id, execution, now, &["Sent"])?;
            current.status = "Done".into();
            Ok(Plan::Close(current))
        }
        Command::Release {
            id,
            execution,
            now,
            reason,
        } => {
            // This branch requires a known refusal and confirmation that
            // the predecessor has resumed dispatch.
            let mut current = advance(id, execution, now, &["Sent", "Resuming"])?;
            current.status = match reason {
                Reason::Rejected => "Rejected",
                Reason::Expired if !current.live(now) => "Expired",
                Reason::Stale if current.status == "Resuming" => "Stale",
                _ => return Err("invalid refusal reason".into()),
            }
            .into();
            Ok(Plan::Close(current))
        }
    }
}

fn apply(data: &mut Data, plan: Plan) {
    let job = match plan {
        Plan::Custody(change) => return custody::apply(data, change),
        Plan::Open(job, wasm, args) => {
            data.locks.insert(job.spec.app, job.id);
            data.modules.insert(job.id, Retained::from_transient(wasm));
            data.arguments
                .insert(job.id, Retained::from_transient(args));
            job
        }
        Plan::Move(job) => job,
        Plan::Close(job) => {
            data.locks.remove(&job.spec.app);
            data.modules.remove(&job.id);
            data.arguments.remove(&job.id);
            job
        }
    };
    data.jobs.insert(job.id, rows::pack(&job));
}
