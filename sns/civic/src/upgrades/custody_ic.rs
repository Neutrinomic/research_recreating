//! Replicated management evidence remains available after Root gives up control.
use candid::{CandidType, DecoderConfig, Deserialize, Reserved, de::IDLDeserialize, encode_one};
use cdk_rsx::{
    Principal, api,
    call::{Call, CallFailed},
    wire,
};

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Info {
    pub controllers: Vec<Principal>,
    pub wasm_hash: Vec<u8>,
    pub changes: u64,
    pub last_controllers: Option<Vec<Principal>>,
    pub last_origin: Principal,
}

#[derive(CandidType)]
struct Request {
    canister_id: Principal,
    num_requested_changes: Option<u64>,
}

#[derive(CandidType, Deserialize)]
struct Snapshot {
    controllers: Vec<Principal>,
    module_hash: Option<Vec<u8>>,
    total_num_changes: u64,
    recent_changes: Vec<Change>,
}

#[derive(CandidType, Deserialize)]
struct Change {
    origin: Origin,
    details: Details,
}

#[derive(CandidType, Deserialize)]
enum Origin {
    #[serde(rename = "from_user")]
    User { user_id: Principal },
    #[serde(rename = "from_canister")]
    Canister { canister_id: Principal },
}

// The replica currently records controllers_change. The newer settings_change
// can also describe an unrelated change with no controller assignment.
#[derive(CandidType, Deserialize)]
enum Details {
    #[serde(rename = "controllers_change")]
    Controllers { controllers: Vec<Principal> },
    #[serde(rename = "settings_change")]
    Settings { controllers: Option<Vec<Principal>> },
    #[serde(rename = "creation")]
    Creation(Reserved),
    #[serde(rename = "code_deployment")]
    Deployment(Reserved),
    #[serde(rename = "code_uninstall")]
    Uninstall,
    #[serde(rename = "load_snapshot")]
    Snapshot(Reserved),
    #[serde(rename = "rename_canister")]
    Rename(Reserved),
}

fn sorted(mut ids: Vec<Principal>) -> Result<Vec<Principal>, &'static str> {
    ids.sort_unstable_by(|a, b| a.as_slice().cmp(b.as_slice()));
    if ids.len() > 10 || ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("invalid app controllers");
    }
    Ok(ids)
}

fn decode_info(bytes: &[u8]) -> Result<Info, &'static str> {
    let invalid = "invalid app info";
    let mut config = DecoderConfig::new();
    config
        .set_decoding_quota(500_000)
        .set_skipping_quota(16_384)
        .set_max_type_len(128)
        .set_full_error_message(false);
    let mut de = IDLDeserialize::new_with_config(bytes, &config).map_err(|_| invalid)?;
    let mut snapshot: Snapshot = de.get_value().map_err(|_| invalid)?;
    if !de.is_done() || de.done().is_err() {
        return Err(invalid);
    }
    if snapshot.total_num_changes == 0 || snapshot.recent_changes.len() != 1 {
        return Err("missing or ambiguous app history");
    }
    let change = snapshot.recent_changes.pop().ok_or(invalid)?;
    let last_origin = match change.origin {
        Origin::User { user_id } => user_id,
        Origin::Canister { canister_id } => canister_id,
    };
    let controllers = sorted(snapshot.controllers)?;
    let last_controllers = match change.details {
        Details::Controllers { controllers } => Some(controllers),
        Details::Settings { controllers } => controllers,
        _ => None,
    }
    .map(sorted)
    .transpose()?;
    if last_controllers
        .as_ref()
        .is_some_and(|last| last != &controllers)
    {
        return Err("inconsistent app controllers");
    }
    Ok(Info {
        controllers,
        wasm_hash: snapshot
            .module_hash
            .filter(|hash| hash.len() == 32)
            .ok_or("missing app hash")?,
        changes: snapshot.total_num_changes,
        last_controllers,
        last_origin,
    })
}

fn info_payload(app: Principal) -> candid::Result<Vec<u8>> {
    encode_one(Request {
        canister_id: app,
        num_requested_changes: Some(1),
    })
}

pub(crate) async fn info(app: Principal) -> Result<Info, String> {
    let request = info_payload(app).map_err(|_| "invalid app info request")?;
    let response = Call::bounded_wait(Principal::management_canister(), "canister_info")
        .with_response_limits(wire::Limits {
            bytes: 64 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(request)
        .await
        .map_err(|_| "app info unavailable")?;
    decode_info(&response).map_err(String::from)
}

#[derive(CandidType)]
struct Restore {
    canister_id: Principal,
    settings: Settings,
    sender_canister_version: Option<u64>,
}

#[derive(CandidType)]
struct Settings {
    controllers: Option<Vec<Principal>>,
}

fn restore_payload(
    app: Principal,
    controllers: Vec<Principal>,
    version: u64,
) -> Result<Vec<u8>, String> {
    if !crate::valid_id(app)
        || !(1..=10).contains(&controllers.len())
        || controllers
            .iter()
            .any(|id| !crate::valid_id(*id) || *id == app)
        || controllers
            .windows(2)
            .any(|pair| pair[0].as_slice() >= pair[1].as_slice())
    {
        return Err("invalid app return".into());
    }
    encode_one(Restore {
        canister_id: app,
        settings: Settings {
            controllers: Some(controllers),
        },
        sender_canister_version: Some(version),
    })
    .map_err(|_| "invalid app return request".into())
}

// A denial can follow a successful call whose reply was lost. Only accept
// the replica's exact acknowledgement. Any error requires re-observation.
fn acknowledge(reply: Result<&[u8], &CallFailed>) -> Result<(), String> {
    match reply {
        Ok(b"DIDL\0\0") => Ok(()),
        _ => Err("app return unconfirmed".into()),
    }
}

pub(crate) async fn restore(app: Principal, controllers: Vec<Principal>) -> Result<(), String> {
    let request = restore_payload(app, controllers, api::canister_version())?;
    let reply = Call::bounded_wait(Principal::management_canister(), "update_settings")
        .with_response_limits(wire::Limits {
            bytes: 6,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(request)
        .await;
    acknowledge(reply.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx::call::{CallRejected, RejectCode, ResponseLimitExceeded};

    // Exercise record projection against upstream fields the adapter omits.
    #[derive(CandidType, Deserialize)]
    struct Reply {
        controllers: Vec<Principal>,
        module_hash: Option<Vec<u8>>,
        total_num_changes: u64,
        recent_changes: Vec<Record>,
    }

    #[derive(CandidType, Deserialize)]
    struct Record {
        timestamp_nanos: u64,
        canister_version: u64,
        origin: Sender,
        details: Action,
    }

    #[derive(CandidType, Deserialize)]
    enum Sender {
        #[serde(rename = "from_user")]
        User { user_id: Principal },
        #[serde(rename = "from_canister")]
        Canister {
            canister_id: Principal,
            canister_version: Option<u64>,
        },
    }

    #[derive(CandidType, Deserialize)]
    enum Action {
        #[serde(rename = "controllers_change")]
        Controllers { controllers: Vec<Principal> },
        #[serde(rename = "settings_change")]
        Settings {
            controllers: Option<Vec<Principal>>,
            environment_variables_hash: Option<Vec<u8>>,
        },
        #[serde(rename = "code_deployment")]
        Deployment { module_hash: Vec<u8> },
        #[serde(rename = "creation")]
        Creation { controllers: Vec<Principal> },
    }

    fn owners() -> Vec<Principal> {
        vec![Principal::from_slice(&[1, 1]), Principal::from_slice(&[2])]
    }

    fn sample() -> Reply {
        let mut controllers = owners();
        controllers.reverse();
        Reply {
            controllers: controllers.clone(),
            module_hash: Some(vec![7; 32]),
            total_num_changes: 92,
            recent_changes: vec![Record {
                timestamp_nanos: 98_000,
                canister_version: 401,
                origin: Sender::User {
                    user_id: owners()[1],
                },
                details: Action::Controllers { controllers },
            }],
        }
    }

    #[test]
    fn both_controller_records_bind_the_origin_and_order_by_raw_bytes() {
        let mut reply = sample();
        let mut expected = Info {
            controllers: owners(),
            wasm_hash: vec![7; 32],
            changes: 92,
            last_controllers: Some(owners()),
            last_origin: owners()[1],
        };
        assert_eq!(decode_info(&encode_one(&reply).unwrap()).unwrap(), expected);

        let root = Principal::from_slice(&[9]);
        reply.recent_changes[0].origin = Sender::Canister {
            canister_id: root,
            canister_version: Some(87),
        };
        reply.recent_changes[0].details = Action::Settings {
            controllers: Some(owners()),
            environment_variables_hash: None,
        };
        expected.last_origin = root;
        assert_eq!(decode_info(&encode_one(&reply).unwrap()).unwrap(), expected);
    }

    #[test]
    fn unrelated_changes_never_certify_a_controller_assignment() {
        let mut reply = sample();
        for action in [
            Action::Settings {
                controllers: None,
                environment_variables_hash: Some(vec![1; 32]),
            },
            Action::Creation {
                controllers: owners(),
            },
            Action::Deployment {
                module_hash: vec![7; 32],
            },
        ] {
            reply.recent_changes[0].details = action;
            let info = decode_info(&encode_one(&reply).unwrap()).unwrap();
            assert_eq!(info.controllers, owners());
            assert_eq!(info.last_controllers, None);
        }
    }

    #[test]
    fn malformed_incomplete_and_inconsistent_history_is_unusable() {
        let rejected = |reply: Reply| assert!(decode_info(&encode_one(reply).unwrap()).is_err());
        for hash in [None, Some(vec![1; 31]), Some(vec![2; 33])] {
            rejected(Reply {
                module_hash: hash,
                ..sample()
            });
        }
        rejected(Reply {
            total_num_changes: 0,
            ..sample()
        });
        rejected(Reply {
            recent_changes: vec![],
            ..sample()
        });
        let mut extra = sample();
        extra.recent_changes.extend(sample().recent_changes);
        rejected(extra);
        rejected(Reply {
            controllers: vec![owners()[0]],
            ..sample()
        });
        rejected(Reply {
            controllers: vec![owners()[0]; 2],
            ..sample()
        });
        assert!(decode_info(&candid::encode_args((sample(), 1u8)).unwrap()).is_err());
        let mut bytes = encode_one(sample()).unwrap();
        assert!(decode_info(&bytes[..bytes.len() - 1]).is_err());
        bytes.push(0);
        assert!(decode_info(&bytes).is_err());
    }

    #[test]
    fn reads_one_change_and_returns_only_to_a_canonical_controller_list() {
        #[derive(CandidType, Deserialize)]
        struct Read {
            canister_id: Principal,
            num_requested_changes: Option<u64>,
        }
        #[derive(CandidType, Deserialize)]
        struct Assignment {
            canister_id: Principal,
            settings: Patch,
            sender_canister_version: Option<u64>,
        }
        #[derive(CandidType, Deserialize)]
        struct Patch {
            controllers: Option<Vec<Principal>>,
            compute_allocation: Option<candid::Nat>,
            memory_allocation: Option<candid::Nat>,
        }
        let app = Principal::from_slice(&[19]);
        let read: Read = candid::decode_one(&info_payload(app).unwrap()).unwrap();
        assert_eq!(read.canister_id, app);
        assert_eq!(read.num_requested_changes, Some(1));

        let ten: Vec<_> = (1..=10)
            .map(|id| Principal::from_slice(&[id; 29]))
            .collect();
        let payload = restore_payload(app, ten.clone(), 42).unwrap();
        let write: Assignment = candid::decode_one(&payload).unwrap();
        assert_eq!(write.canister_id, app);
        assert_eq!(write.sender_canister_version, Some(42));
        assert_eq!(write.settings.controllers, Some(ten.clone()));
        assert_eq!(write.settings.compute_allocation, None);
        assert_eq!(write.settings.memory_allocation, None);
        let mut eleven = ten;
        eleven.push(Principal::from_slice(&[11; 29]));
        for invalid in [
            vec![],
            vec![app],
            vec![Principal::anonymous()],
            vec![Principal::management_canister()],
            vec![owners()[0]; 2],
            owners().into_iter().rev().collect(),
            eleven,
        ] {
            assert!(restore_payload(app, invalid, 42).is_err());
        }
    }

    #[test]
    fn denial_loss_and_malformed_replies_never_confirm_return() {
        let success = candid::encode_args(()).unwrap();
        assert_eq!(acknowledge(Ok(&success)), Ok(()));
        assert!(acknowledge(Ok(&[])).is_err());
        assert!(acknowledge(Ok(&encode_one(()).unwrap())).is_err());
        for code in [
            RejectCode::SysUnknown,
            RejectCode::CanisterReject,
            RejectCode::CanisterError,
        ] {
            let err = CallRejected::with_rejection(code as u32, String::new());
            assert!(acknowledge(Err(&err.into())).is_err());
        }
        let oversized = ResponseLimitExceeded {
            actual: 7,
            limit: 6,
        };
        assert!(acknowledge(Err(&oversized.into())).is_err());
    }
}
