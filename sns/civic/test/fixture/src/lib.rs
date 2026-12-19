//! A controller-owned counter with a public IC Wire query.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]

mod counter;
mod root;

#[cdk_rsx::query]
fn count() -> u32 {
    root::read(|app| app.counter().count())
}

// Keep the refusal test below the IC ingress limit.
const INCREMENT_REQUEST: cdk_rsx::wire::Limits = cdk_rsx::wire::Limits {
    bytes: 400 * 1024,
    ..cdk_rsx::wire::DEFAULT_LIMITS
};

#[cdk_rsx::update(guard = cdk_rsx::guards::controller, request_limits = INCREMENT_REQUEST)]
fn increment(by: u32) -> bool {
    root::with(|app| app.counter().increment(by))
}

#[cdk_rsx::query]
fn dispatch_paused() -> bool {
    cdk_rsx::dispatch::is_paused()
}
