use super::{generated::Bindings, memory::current::*};
use crate::{
    upgrades::{
        self, Command, Job,
        management::{self, Image, Verdict},
    },
    workflows::Services,
};
use cdk_rsx::{Principal, api};
use cdk_rsx_store::Scope;
use cdk_rsx_takt::{Context, Known, Reply};

pub struct Operations<'a, 's> {
    services: &'a Services,
    scope: &'a Scope<'s>,
}

impl<'a, 's> Operations<'a, 's> {
    pub(crate) fn new(services: &'a Services, scope: &'a Scope<'s>) -> Self {
        Self { services, scope }
    }

    fn root(&self) -> Principal {
        self.services
            .settings
            .view(self.scope)
            .config()
            .expect("root configuration")
            .root
    }

    fn job(&self, context: &Context, id: u64, stages: &[&str]) -> Job {
        let job = self
            .services
            .upgrades
            .view(self.scope)
            .select(|d| upgrades::held(d, id, context.key.execution))
            .expect("upgrade state")
            .expect("held upgrade");
        assert!(stages.contains(&job.status.as_str()), "stale upgrade stage");
        job
    }

    fn commit(&self, command: Command) {
        self.services
            .upgrades
            .view(self.scope)
            .dispatch(self.services.audit(self.scope), &command)
            .expect("upgrade state")
            .expect("matching reserved upgrade step");
    }
}

fn refused(id: u64, reason: Reason, paused: bool) -> Decision {
    Decision::Deny(Rejected { id, reason, paused })
}

fn install_result(id: u64, verdict: Verdict) -> Reply<Decision, Error> {
    match verdict {
        Verdict::Applied => Reply::Ok(Decision::Applied(Result { id })),
        Verdict::Rejected => Reply::Ok(refused(id, Reason::Rejected, true)),
        Verdict::Unknown => Reply::Unknown,
    }
}

impl Bindings for Operations<'_, '_> {
    fn inspect(
        &self,
        ctx: Context,
        input: Mandate,
    ) -> impl Future<Output = Reply<Inspected, Error>> + 'static {
        let job = self.job(&ctx, input.id, &["Checking"]);
        let root = self.root();
        async move {
            if !job.live(crate::now()) {
                return Reply::Ok(Inspected {
                    id: input.id,
                    predecessor: false,
                });
            }
            match management::inspect(&job.spec, root).await {
                Ok(image) => Reply::Ok(Inspected {
                    id: input.id,
                    predecessor: image == Image::Old,
                }),
                Err(_) => Reply::Unknown,
            }
        }
    }

    fn check(&self, ctx: &Context, input: &Inspected) -> Known<Checked, Error> {
        let id = input.id;
        let now = ctx.now / 1_000_000_000;
        let job = self.job(ctx, id, &["Checking"]);
        let proceed = job.live(now) && input.predecessor;
        self.commit(Command::Check {
            id,
            execution: ctx.key.execution,
            now,
            predecessor: input.predecessor,
            proceed,
        });
        if proceed {
            Known::Ok(Checked { id })
        } else {
            // Terminal refusal. No call to the target has been issued.
            Known::Err(1)
        }
    }

    fn pause_app(
        &self,
        ctx: Context,
        input: Checked,
    ) -> impl Future<Output = Reply<Paused, Error>> + 'static {
        let id = input.id;
        let job = self.job(&ctx, id, &["Pausing"]);
        async move {
            if !job.live(crate::now()) {
                return Reply::Ok(Paused {
                    id,
                    paused: false,
                    drained: false,
                });
            }
            match management::pause(job.spec.app, true).await {
                Ok(drained) => Reply::Ok(Paused {
                    id,
                    paused: true,
                    drained,
                }),
                Err(_) => Reply::Unknown,
            }
        }
    }

    fn recheck(
        &self,
        ctx: Context,
        pause: Paused,
    ) -> impl Future<Output = Reply<Ready, Error>> + 'static {
        let job = self.job(&ctx, pause.id, &["Pausing"]);
        let root = self.root();
        async move {
            if !pause.drained || !job.live(crate::now()) {
                return Reply::Ok(Ready {
                    pause,
                    predecessor: false,
                });
            }
            match management::inspect(&job.spec, root).await {
                Ok(image) => Reply::Ok(Ready {
                    pause,
                    predecessor: image == Image::Old,
                }),
                Err(_) => Reply::Unknown,
            }
        }
    }

    fn authorize(&self, ctx: &Context, input: &Ready) -> Known<Decision, Error> {
        let Paused {
            id,
            paused,
            drained,
        } = input.pause;
        let now = ctx.now / 1_000_000_000;
        let job = self.job(ctx, id, &["Pausing"]);
        let decision = if !job.live(now) {
            refused(id, Reason::Expired, paused)
        } else if !paused || !drained {
            refused(id, Reason::Rejected, paused)
        } else if !input.predecessor {
            refused(id, Reason::Stale, paused)
        } else {
            Decision::Permit(Sent { id })
        };
        self.commit(Command::Authorize {
            id,
            execution: ctx.key.execution,
            now,
            paused,
            drained,
            predecessor: input.predecessor,
            permit: matches!(decision, Decision::Permit(_)),
        });
        Known::Ok(decision)
    }

    fn install(
        &self,
        ctx: Context,
        input: Sent,
    ) -> impl Future<Output = Reply<Decision, Error>> + 'static {
        let id = input.id;
        let job = self.job(&ctx, id, &["Sent"]);
        let root = self.root();
        let (wasm, args) = self
            .services
            .upgrades
            .view(self.scope)
            .select(|d| {
                let (wasm, args) = upgrades::bundle(d, id).expect("held bundle");
                (wasm.to_vec(), args.to_vec())
            })
            .expect("upgrade state");
        async move {
            // The async call starts after authorization. Recheck actual
            // dispatch time here, even when the previous step ran on time.
            if ctx.attempt != 1 || api::canister_self() != root {
                return Reply::Unknown;
            }
            if !job.live(crate::now()) {
                return Reply::Ok(refused(id, Reason::Expired, true));
            }
            if upgrades::verify(&job.spec, &wasm, &args).is_err() {
                return Reply::Ok(refused(id, Reason::Rejected, true));
            }
            let verdict = management::install(job.spec.app, wasm, args).await;
            install_result(id, verdict)
        }
    }

    fn confirm(&self, ctx: &Context, result: &Result) -> Known<Result, Error> {
        self.commit(Command::Confirm {
            id: result.id,
            execution: ctx.key.execution,
            now: ctx.now / 1_000_000_000,
        });
        Known::Ok(*result)
    }

    fn resume(
        &self,
        ctx: Context,
        input: Rejected,
    ) -> impl Future<Output = Reply<Resumed, Error>> + 'static {
        let job = self.job(&ctx, input.id, &["Resuming", "Sent"]);
        async move {
            if input.paused && management::pause(job.spec.app, false).await != Ok(true) {
                return Reply::Unknown;
            }
            Reply::Ok(Resumed {
                id: input.id,
                reason: input.reason,
            })
        }
    }

    fn release(&self, ctx: &Context, input: &Resumed) -> Known<Result, Error> {
        self.commit(Command::Release {
            id: input.id,
            execution: ctx.key.execution,
            now: ctx.now / 1_000_000_000,
            reason: input.reason,
        });
        Known::Ok(Result { id: input.id })
    }
}
