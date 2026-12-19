//! Root's remote calls. Only the management canister speaks Candid here.
use crate::types::Upgrade;
use candid::{CandidType, DecoderConfig, Deserialize, encode_one};
use cdk_rsx::{
    Principal, api,
    call::{Call, CallErrorExt, CallFailed, RejectCode},
    dispatch::{__LIMITS as DISPATCH_LIMITS, DispatchStatus},
    wire,
};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Image {
    Old,
    New,
    Different,
}

#[derive(CandidType)]
struct Target {
    canister_id: Principal,
}

// Read both facts from the same status snapshot. Never trust a hash supplied
// by the app, by an operator or by a caller requesting recovery.
#[derive(CandidType, Deserialize)]
struct Status {
    settings: Settings,
    module_hash: Option<Vec<u8>>,
}

#[derive(CandidType, Deserialize)]
struct Settings {
    controllers: Vec<Principal>,
}

impl Status {
    fn image(&self, spec: &Upgrade, root: Principal) -> Image {
        if self.settings.controllers != [root] || spec.old_hash == spec.new_hash {
            return Image::Different;
        }
        match self.module_hash.as_deref() {
            Some(hash) if hash.len() == 32 && hash == spec.old_hash => Image::Old,
            Some(hash) if hash.len() == 32 && hash == spec.new_hash => Image::New,
            _ => Image::Different,
        }
    }
}

pub(crate) async fn inspect(spec: &Upgrade, root: Principal) -> Result<Image, String> {
    let request = encode_one(Target {
        canister_id: spec.app,
    })
    .map_err(|_| "invalid status request")?;
    let response = Call::bounded_wait(Principal::management_canister(), "canister_status")
        .with_response_limits(wire::Limits {
            bytes: 64 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(request)
        .await
        .map_err(|_| "app status unavailable")?;
    let mut config = DecoderConfig::new();
    config
        .set_decoding_quota(500_000)
        .set_skipping_quota(16_384)
        .set_max_type_len(128)
        .set_full_error_message(false);
    let status: Status =
        candid::decode_one_with_config(&response, &config).map_err(|_| "invalid app status")?;
    Ok(status.image(spec, root))
}

fn ready(paused: bool, status: DispatchStatus) -> Result<bool, String> {
    if status.paused != paused {
        return Err("unconfirmed app dispatch state".into());
    }
    // A resumed app may already have scheduled new work.
    Ok(!paused || (status.pending_call_callbacks == 0 && status.pending_timer_callbacks == 0))
}

pub(crate) async fn pause(app: Principal, paused: bool) -> Result<bool, String> {
    let response = Call::unbounded_wait(app, "set_dispatch_paused")
        .with_args_with_limits(&(paused,), DISPATCH_LIMITS)
        .with_response_limits(DISPATCH_LIMITS)
        .await
        .map_err(|_| "app dispatch status unavailable")?;
    ready(
        paused,
        response.wire().map_err(|_| "invalid app dispatch status")?,
    )
}

// Registered apps that expose this query can confirm a lost control reply.
// The flag alone cannot establish that pre-upgrade callbacks have drained.
pub(crate) async fn dispatch_paused(app: Principal) -> Result<bool, String> {
    Call::bounded_wait(app, "dispatch_paused")
        .with_args(&())
        .with_response_limits(DISPATCH_LIMITS)
        .await
        .map_err(|_| "app pause flag unavailable")?
        .wire()
        .map_err(|_| "invalid app pause flag".into())
}

// Deliberately expose only the upgrade and keep variants on this boundary.
#[derive(CandidType, Deserialize)]
enum Persistence {
    #[serde(rename = "keep")]
    Keep,
}

#[derive(CandidType, Deserialize)]
struct Options {
    skip_pre_upgrade: Option<bool>,
    wasm_memory_persistence: Option<Persistence>,
}

#[derive(CandidType, Deserialize)]
enum Mode {
    #[serde(rename = "upgrade")]
    Upgrade(Option<Options>),
}

#[derive(CandidType, Deserialize)]
struct Install {
    mode: Mode,
    canister_id: Principal,
    #[serde(with = "serde_bytes")]
    wasm_module: Vec<u8>,
    #[serde(with = "serde_bytes")]
    arg: Vec<u8>,
    sender_canister_version: Option<u64>,
}

fn install_payload(
    app: Principal,
    wasm: Vec<u8>,
    args: Vec<u8>,
    version: u64,
) -> candid::Result<Vec<u8>> {
    encode_one(Install {
        mode: Mode::Upgrade(Some(Options {
            skip_pre_upgrade: Some(false),
            wasm_memory_persistence: Some(Persistence::Keep),
        })),
        canister_id: app,
        wasm_module: wasm,
        arg: args,
        sender_canister_version: Some(version),
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Verdict {
    Applied,
    Rejected,
    Unknown,
}

// install_code rolls back when the module or an upgrade hook fails. This
// classification is specific to IC management. SDK callback cleanup can
// synthesize CanisterReject even after a successful install.
fn management_reject(code: Option<RejectCode>, cleanup: bool) -> Verdict {
    match (cleanup, code) {
        (
            false,
            Some(
                RejectCode::SysFatal
                | RejectCode::SysTransient
                | RejectCode::DestinationInvalid
                | RejectCode::CanisterReject
                | RejectCode::CanisterError,
            ),
        ) => Verdict::Rejected,
        _ => Verdict::Unknown,
    }
}

fn install_verdict(reply: Result<&[u8], &CallFailed>) -> Verdict {
    match reply {
        Ok(b"DIDL\0\0") => Verdict::Applied, // Candid's empty argument list.
        Err(CallFailed::CallRejected(err)) => {
            management_reject(err.reject_code().ok(), err.is_cleanup())
        }
        Err(err) if err.is_clean_reject() => Verdict::Rejected,
        _ => Verdict::Unknown,
    }
}

pub(crate) async fn install(app: Principal, wasm: Vec<u8>, args: Vec<u8>) -> Verdict {
    let Ok(request) = install_payload(app, wasm, args, api::canister_version()) else {
        return Verdict::Rejected;
    };
    let reply = Call::unbounded_wait(Principal::management_canister(), "install_code")
        .with_response_limits(wire::Limits {
            bytes: 6,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(request)
        .await;
    install_verdict(reply.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx::call::{CallRejected, DispatchPaused, ResponseLimitExceeded};

    #[test]
    fn image_evidence_requires_sole_control_and_an_exact_hash() {
        let root = Principal::from_slice(&[1]);
        let spec = Upgrade {
            app: Principal::from_slice(&[2]),
            old_hash: vec![1; 32],
            new_hash: vec![2; 32],
            args_hash: vec![3; 32],
        };
        let mut status = Status {
            settings: Settings {
                controllers: vec![root],
            },
            module_hash: Some(spec.old_hash.clone()),
        };
        assert_eq!(status.image(&spec, root), Image::Old);
        status.module_hash = Some(spec.new_hash.clone());
        assert_eq!(status.image(&spec, root), Image::New);
        status.settings.controllers.push(spec.app);
        assert_eq!(status.image(&spec, root), Image::Different);
        status.settings.controllers = vec![spec.app];
        assert_eq!(status.image(&spec, root), Image::Different);
        status.settings.controllers = vec![root];
        status.module_hash = Some(vec![9; 32]);
        assert_eq!(status.image(&spec, root), Image::Different);
        status.module_hash = None;
        assert_eq!(status.image(&spec, root), Image::Different);
    }

    #[test]
    fn pause_call_matches_the_generated_roots_wire_contract() {
        use cdk_rsx::wire::{
            self,
            evolve::{self, Fixed},
        };

        #[derive(ic_wire::Wire)]
        struct Request(Fixed<bool>);
        #[derive(ic_wire::Wire)]
        struct Reply(Fixed<DispatchStatus>);

        let args = wire::encode(&(true,), DISPATCH_LIMITS).unwrap();
        let Request(Fixed(paused)) = evolve::decode_payload(&args, DISPATCH_LIMITS).unwrap();
        assert!(paused);
        let status = DispatchStatus {
            paused,
            pending_call_callbacks: u64::MAX,
            pending_timer_callbacks: u32::MAX,
        };
        let bytes =
            evolve::with_encoded_payload(Reply(Fixed(status)), DISPATCH_LIMITS, <[u8]>::to_vec)
                .unwrap();
        assert_eq!(
            wire::decode::<DispatchStatus>(&bytes, DISPATCH_LIMITS).unwrap(),
            status
        );
    }

    #[test]
    fn pause_requires_both_callback_counts_to_reach_zero() {
        let mut status = DispatchStatus {
            paused: true,
            pending_call_callbacks: 0,
            pending_timer_callbacks: 1,
        };
        assert_eq!(ready(true, status), Ok(false));
        status.pending_timer_callbacks = 0;
        status.pending_call_callbacks = 1;
        assert_eq!(ready(true, status), Ok(false));
        status.pending_call_callbacks = 0;
        assert_eq!(ready(true, status), Ok(true));
        assert!(ready(false, status).is_err());
        status.paused = false;
        status.pending_call_callbacks = 1;
        assert!(ready(true, status).is_err());
        assert_eq!(ready(false, status), Ok(true));
    }

    #[test]
    fn upgrade_preserves_heap_and_runs_pre_upgrade() {
        let app = Principal::from_slice(&[1]);
        let bytes = install_payload(app, vec![1, 2], vec![3, 4], 42).unwrap();
        let request: Install = candid::decode_one(&bytes).unwrap();
        assert_eq!(request.canister_id, app);
        assert_eq!(request.sender_canister_version, Some(42));
        assert_eq!(request.wasm_module, [1, 2]);
        assert_eq!(request.arg, [3, 4]);
        assert!(matches!(
            request.mode,
            Mode::Upgrade(Some(Options {
                skip_pre_upgrade: Some(false),
                wasm_memory_persistence: Some(Persistence::Keep),
            }))
        ));
    }

    #[test]
    fn ambiguous_install_outcomes_do_not_release_the_lock() {
        let success = candid::encode_args(()).unwrap();
        assert_eq!(install_verdict(Ok(&success)), Verdict::Applied);
        assert_eq!(install_verdict(Ok(&[])), Verdict::Unknown);
        let oversized = ResponseLimitExceeded {
            actual: 128,
            limit: 64,
        };
        assert_eq!(install_verdict(Err(&oversized.into())), Verdict::Unknown);
        assert_eq!(
            install_verdict(Err(&DispatchPaused.into())),
            Verdict::Rejected
        );
        let reject = |code| {
            let err = CallRejected::with_rejection(code, String::new());
            install_verdict(Err(&err.into()))
        };
        assert_eq!(reject(RejectCode::SysUnknown as u32), Verdict::Unknown);
        assert_eq!(reject(99), Verdict::Unknown);
        assert_eq!(reject(RejectCode::CanisterError as u32), Verdict::Rejected);
        assert_eq!(reject(RejectCode::CanisterReject as u32), Verdict::Rejected);
        assert_eq!(
            management_reject(Some(RejectCode::CanisterReject), true),
            Verdict::Unknown
        );
    }
}
