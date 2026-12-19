use super::{
    Command, Job, job,
    management::{self, Image},
    registered, verify, window,
};
use crate::{
    caller, council, live, now, peer, root, root_role,
    types::{Action, DAY, Network, Upgrade},
    workflows::upgrade::{Operations, generated, memory::current as stage},
};
use cdk_rsx::{api, wire::bytes::ByteBuf};
use cdk_rsx_takt::{Key, Known, Phase};
use stage::Progress;

// Governance reserves its execution record before handing the approved
// tuple to the sole authority. An unknown admission can be repeated safely
// with the same bytes. Root returns the original workflow ID in that case.
#[cdk_rsx::update]
async fn execute_upgrade(id: u64, wasm: ByteBuf, args: ByteBuf) -> Result<u64, String> {
    let c = live()?;
    let (Action::Upgrade(spec), decided) = council::mandate(id)? else {
        return Err("not an app upgrade".into());
    };
    registered(&c, &spec)?;
    verify(&spec, &wasm, &args)?;
    root::with(|app| app.council().upgrade_started(app.audit(), id, now()))?;
    peer(c.root, "install_approved", (id, spec, decided, wasm, args)).await
}

fn authorized() -> Result<Network, String> {
    let c = root_role()?;
    if caller() != c.governance {
        return Err("only governance may request upgrades".into());
    }
    Ok(c)
}

#[cdk_rsx::update]
fn install_approved(
    id: u64,
    spec: Upgrade,
    decided: u64,
    wasm: ByteBuf,
    args: ByteBuf,
) -> Result<u64, String> {
    admit(
        authorized()?,
        caller(),
        (id, spec, decided),
        wasm,
        args,
        api::time(),
    )
}

fn admit(
    config: Network,
    authority: cdk_rsx::Principal,
    (id, spec, decided): (u64, Upgrade, u64),
    wasm: ByteBuf,
    args: ByteBuf,
    at: u64,
) -> Result<u64, String> {
    if authority != config.governance {
        return Err("only governance may request upgrades".into());
    }
    let since = at / 1_000_000_000;
    registered(&config, &spec)?;
    if !super::custody::ready_for_upgrade(spec.app) {
        return Err("app is outside active root custody".into());
    }
    window(decided, since)?;
    verify(&spec, &wasm, &args)?;

    root::with(|app| {
        let owner = app.upgrades();
        if let Some(saved) = owner.select(|data| job(data, id))? {
            if saved.spec != spec || saved.decided != decided {
                return Ok(Err("conflicting upgrade instruction".into()));
            }
            return Ok(Ok(saved.execution));
        }
        if owner.select(|data| data.locks.contains_key(&spec.app))? {
            return Ok(Err("upgrade target busy".into()));
        }
        if !app.audit().available(5, 4)? {
            return Ok(Err("upgrade history full".into()));
        }
        let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
        let progress = Progress::Mandate(stage::Mandate { id });
        let Ok(execution) = app.installations().send(&workflow, progress, at, 0)? else {
            return Ok(Err("upgrade queue full".into()));
        };
        // Zero inline steps. Any failure after queue admission must trap so
        // the IC rolls back both the Takt entry and its Store action.
        owner
            .dispatch(
                app.audit(),
                &Command::Open {
                    authority,
                    config,
                    job: Job {
                        id,
                        execution,
                        spec,
                        decided,
                        since,
                        status: "Checking".into(),
                    },
                    wasm: wasm.into_vec(),
                    args: args.into_vec(),
                },
            )?
            .expect("validated upgrade and reserved history");
        Ok(Ok(execution))
    })
}

#[cdk_rsx::query]
fn upgrade_job(id: u64) -> Option<Job> {
    crate::require_role(|c| c.root);
    lookup(id)
}

fn lookup(id: u64) -> Option<Job> {
    root::read(|app| app.upgrades().select(|data| job(data, id)))
}

// A caller supplies only the proposal ID. Verify a fresh receipt from the
// configured root even when the approval window has already closed.
#[cdk_rsx::update]
async fn resume_upgrade(id: u64) -> Result<(), String> {
    let c = live()?;
    let proposal = council::proposal(id).ok_or("unknown proposal")?;
    let Action::Upgrade(spec) = proposal.action else {
        return Err("not an app upgrade".into());
    };
    match proposal.status.as_str() {
        "Executed" => return Ok(()),
        "Adopted" => (),
        _ => return Err("proposal has no upgrade authority".into()),
    }
    let receipt: Option<Job> = peer(c.root, "reconcile_upgrade", (id, proposal.decided)).await?;
    let failure = if let Some(saved) = receipt {
        if saved.id != id || saved.spec != spec || saved.decided != proposal.decided {
            return Err("upgrade receipt mismatch".into());
        }
        match saved.status.as_str() {
            "Done" => return root::with(|app| app.council().executed(app.audit(), id)).map(|_| ()),
            "Rejected" => "upgrade rejected",
            "Stale" => "predecessor hash or sole controller mismatch",
            "Expired" => "upgrade expired",
            _ => return Err("upgrade pending confirmation".into()),
        }
    } else {
        // Root reports non-admission only after its clock excludes *all*
        // original requests, including a delayed governance dispatch.
        "upgrade expired before admission"
    };
    root::with(|app| app.council().upgrade_failed(app.audit(), id))?;
    Err(failure.into())
}

fn blocked(execution: u64, at: u64) -> Option<(Key, Progress)> {
    root::read(|app| {
        let saved = app.installations().status(execution, at)?;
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

fn installed(id: u64, image: Image) -> Result<Progress, String> {
    if image != Image::New {
        // Even a perfectly matching predecessor could have an install
        // waiting in the IC queue. Never resend or resume on that basis.
        return Err("installation uncertain, target remains locked".into());
    }
    Ok(Progress::Decision(stage::Decision::Applied(
        stage::Result { id },
    )))
}

// A blocked installation is not an invitation to dispatch it again.
// Expose uncertainty separately so old Job.status clients remain compatible.
#[cdk_rsx::query]
fn upgrade_blocked(id: u64) -> bool {
    crate::require_role(|c| c.root);
    lookup(id).is_some_and(|job| blocked(job.execution, api::time()).is_some())
}

fn observed_pause(id: u64, paused: bool) -> Progress {
    // Even an observed pause says nothing about pending callbacks. Continue
    // through the refusal branch, restoring dispatch only if it was paused.
    Progress::Paused(stage::Paused {
        id,
        paused,
        drained: false,
    })
}

async fn evidence(
    c: &Network,
    saved: &Job,
    key: Key,
    progress: Progress,
) -> Result<Progress, String> {
    let id = saved.id;
    let app = saved.spec.app;
    match progress {
        Progress::Mandate(input) if input.id == id && saved.status == "Checking" => {
            let predecessor =
                saved.live(now()) && management::inspect(&saved.spec, c.root).await? == Image::Old;
            Ok(Progress::Inspected(stage::Inspected { id, predecessor }))
        }
        Progress::Checked(input) if input.id == id && saved.status == "Pausing" => {
            // The synchronous RSX setter and this read travel on the same
            // Root-to-app link. A false observation also proves a safe denial.
            Ok(observed_pause(id, management::dispatch_paused(app).await?))
        }
        Progress::Paused(pause) if pause.id == id && saved.status == "Pausing" => {
            let predecessor = pause.drained
                && saved.live(now())
                && management::inspect(&saved.spec, c.root).await? == Image::Old;
            Ok(Progress::Ready(stage::Ready { pause, predecessor }))
        }
        Progress::Sent(input) if input.id == id && saved.status == "Sent" => {
            installed(id, management::inspect(&saved.spec, c.root).await?)
        }
        Progress::Rejected(input)
            if input.id == id && matches!(saved.status.as_str(), "Sent" | "Resuming") =>
        {
            if input.paused && management::dispatch_paused(app).await? {
                // Recheck the visit after the read and before the *only*
                // repeatable write. A slower helper must never unpause
                // a later proposal. A lost reply leaves this visit blocked.
                if blocked(saved.execution, api::time()) != Some((key, progress)) {
                    return Err("upgrade already advanced".into());
                }
                if !management::pause(app, false).await? {
                    return Err("unconfirmed app resume".into());
                }
            }
            Ok(Progress::Resumed(stage::Resumed {
                id,
                reason: input.reason,
            }))
        }
        _ => Err("upgrade reconciliation unavailable".into()),
    }
}

#[cdk_rsx::update]
async fn reconcile_upgrade(id: u64, decided: u64) -> Result<Option<Job>, String> {
    let c = authorized()?;
    let Some(saved) = lookup(id) else {
        return if now().saturating_sub(decided) >= 8 * DAY {
            Ok(None)
        } else {
            Err("upgrade not yet admitted".into())
        };
    };
    if saved.decided != decided {
        return Err("upgrade decision mismatch".into());
    }
    let Some((key, progress)) = blocked(saved.execution, api::time()) else {
        return Ok(Some(saved));
    };
    let proof = evidence(&c, &saved, key, progress).await?;
    resolve(&saved, key, proof, api::time())?;
    Ok(lookup(id))
}

fn resolve(saved: &Job, key: Key, proof: Progress, at: u64) -> Result<(), String> {
    root::with(|app| {
        let held = app
            .upgrades()
            .select(|data| super::held(data, saved.id, key.execution))?;
        if held.as_ref() != Ok(saved) {
            return Ok(Err("upgrade already advanced".into()));
        }
        // Takt checks this exact task visit is still blocked. A concurrent
        // reply or second resolver cannot change the next transition.
        Ok(app
            .installations()
            .resolve(key, Known::Ok(proof), at)?
            .map_err(|_| "upgrade already advanced".to_owned()))
    })
}

#[cfg(test)]
mod tests;
