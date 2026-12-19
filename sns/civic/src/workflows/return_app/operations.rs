use super::{generated::Bindings, memory::current::*, rules};
use crate::{
    types::AppOrigin,
    upgrades::{Command, custody, custody_ic},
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

    fn held(&self, ctx: &Context, app: Principal) -> Result<(AppOrigin, u64), String> {
        self.services
            .upgrades
            .view(self.scope)
            .select(|d| custody::held(d, app, ctx.key.execution))
            .expect("app custody state")
    }
}

impl Bindings for Operations<'_, '_> {
    fn inspect(
        &self,
        ctx: Context,
        input: Request,
    ) -> impl Future<Output = Reply<Decision, Error>> + 'static {
        let held = self.held(&ctx, input.app);
        let root = self.root();
        async move {
            let Ok((origin, secured_at)) = held else {
                return Reply::Unknown;
            };
            if api::canister_self() != root || origin.app != input.app {
                return Reply::Unknown;
            }
            let Ok(info) = custody_ic::info(input.app).await else {
                return Reply::Unknown;
            };
            match rules::observe(input.app, root, &origin, secured_at, &info) {
                Some(next) => Reply::Ok(next),
                None => Reply::Unknown,
            }
        }
    }

    fn restore(
        &self,
        ctx: Context,
        input: Permit,
    ) -> impl Future<Output = Reply<Decision, Error>> + 'static {
        // Rebuild authority after Inspect. The custody owner requires a
        // terminal abort and a live reservation for this exact execution.
        let held = self.held(&ctx, input.app);
        let root = self.root();
        async move {
            let Ok((origin, secured_at)) = held else {
                return Reply::Unknown;
            };
            if api::canister_self() != root
                || ctx.attempt != 1
                || input.app != origin.app
                || input.secured_at != secured_at
            {
                return Reply::Unknown;
            }
            // Never conclude from an acknowledgement, timeout or denial.
            // After a lost reply root may already have given up all control.
            let _ = custody_ic::restore(input.app, origin.controllers.clone()).await;
            let Ok(info) = custody_ic::info(input.app).await else {
                return Reply::Unknown;
            };
            match rules::observe(input.app, root, &origin, secured_at, &info) {
                Some(done @ Decision::Confirm(_)) => Reply::Ok(done),
                _ => Reply::Unknown,
            }
        }
    }

    fn finish(&self, ctx: &Context, receipt: &Receipt) -> Known<Receipt, Error> {
        let app = receipt.app;
        let (origin, secured_at) = self.held(ctx, app).expect("reserved app return");
        assert_eq!(origin.app, app);
        assert_eq!(secured_at.checked_add(1), Some(receipt.restored_at));
        self.services
            .upgrades
            .view(self.scope)
            .dispatch(
                self.services.audit(self.scope),
                &Command::Custody(custody::Change::Finish {
                    app,
                    execution: ctx.key.execution,
                }),
            )
            .expect("app custody state")
            .expect("matching reserved return");
        Known::Ok(*receipt)
    }
}
