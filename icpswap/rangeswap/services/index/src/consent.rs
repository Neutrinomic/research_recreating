//! Candid wallet boundary. The argument inside the envelope must match
//! exactly the proposed catalog update's generated IC Wire bytes.
use crate::{ANONYMOUS, directory::Source, inspect, valid};
use candid::{CandidType, DecoderConfig, encode_one};
use cdk_rsx::{Principal, api, wire};
use serde::Deserialize;
use std::fmt::Write as _;
use wire::evolve::{Fixed, decode_payload, encode_payload};

#[derive(ic_wire::Wire)]
struct Follow(Fixed<Principal>, Fixed<bool>);
#[derive(ic_wire::Wire)]
struct Remove(Fixed<Principal>);

const LIMIT: wire::Limits = wire::Limits {
    bytes: 1024,
    allocation: 64 * 1024,
    nodes: 512,
    depth: 24,
};

// Projection may ignore unknown optional fields. Only render an argument if
// the displayed schema can reproduce the transaction byte for byte.
fn exact<'de, T: wire::upstream::evolution::Evolving<'de>>(bytes: &'de [u8]) -> Result<T, Error> {
    let bad = |_| invalid("Invalid transaction payload");
    let parsed = decode_payload(bytes, LIMIT).map_err(bad)?;
    if encode_payload(&parsed, LIMIT).map_err(bad)? != bytes {
        return Err(invalid("Unsupported transaction fields"));
    }
    Ok(parsed)
}

#[derive(CandidType)]
struct Standard {
    name: String,
    url: String,
}

#[cdk_rsx::query(raw, max_arg_bytes = 128)]
fn icrc10_supported_standards(bytes: Vec<u8>) -> Vec<u8> {
    if bytes != b"DIDL\0\0" {
        api::trap("expected no Candid arguments")
    }
    let standards = vec![
        Standard {
            name: "ICRC-10".into(),
            url: "https://github.com/dfinity/ICRCs/ICRC-10".into(),
        },
        Standard {
            name: "ICRC-21".into(),
            url: "https://github.com/dfinity/ICRC/blob/main/ICRCs/ICRC-21/ICRC-21.md".into(),
        },
    ];
    encode_one(standards).expect("fixed standards")
}

#[derive(CandidType, Deserialize)]
struct Metadata {
    language: String,
    utc_offset_minutes: Option<i16>,
}
#[derive(CandidType, Deserialize)]
#[allow(clippy::enum_variant_names)] // These variant names are part of the wallet Candid interface.
enum Device {
    GenericDisplay,
    FieldsDisplay,
    LineDisplay {
        characters_per_line: u16,
        lines_per_page: u16,
    },
}
#[derive(CandidType, Deserialize)]
struct Preferences {
    metadata: Metadata,
    device_spec: Option<Device>,
}
#[derive(CandidType, Deserialize)]
struct Envelope {
    method: String,
    arg: Vec<u8>,
    user_preferences: Preferences,
}

#[derive(CandidType)]
struct ErrorInfo {
    description: String,
}
#[derive(CandidType)]
enum Error {
    UnsupportedCanisterCall(ErrorInfo),
    ConsentMessageUnavailable(ErrorInfo),
}

fn invalid(reason: &str) -> Error {
    Error::UnsupportedCanisterCall(ErrorInfo {
        description: reason.to_owned(),
    })
}

// The catalog emits fixed wording, canonical principal text and decimal numbers.
#[derive(CandidType)]
enum Value {
    Text { content: String },
}
#[derive(CandidType)]
struct Fields {
    intent: String,
    fields: Vec<(String, Value)>,
}
// Each response describes only its selected display variant. A legacy
// LineDisplay wallet can decode this without knowing FieldsDisplay, and
// current wallets need no support for the legacy variant.
#[derive(CandidType)]
enum Generic {
    GenericDisplayMessage(String),
}
#[derive(CandidType)]
enum Structured {
    FieldsDisplayMessage(Fields),
}
#[derive(CandidType)]
enum Lines {
    LineDisplayMessage { pages: Vec<Page> },
}
#[derive(CandidType)]
struct Page {
    lines: Vec<String>,
}
#[derive(CandidType)]
struct Info<M> {
    metadata: Metadata,
    consent_message: M,
}

fn unavailable(description: &str) -> Error {
    Error::ConsentMessageUnavailable(ErrorInfo {
        description: description.into(),
    })
}

fn reply<M: CandidType>(message: M) -> Vec<u8> {
    encode_one(Ok::<_, Error>(Info {
        metadata: Metadata {
            language: "en".into(),
            utc_offset_minutes: None,
        },
        consent_message: message,
    }))
    .expect("bounded wallet response")
}

impl Fields {
    fn add(&mut self, label: &str, content: impl ToString) {
        self.fields.push((
            label.into(),
            Value::Text {
                content: content.to_string(),
            },
        ));
    }
    fn text(&self, markdown: bool) -> String {
        let mut text = if markdown {
            format!("**{}**", self.intent)
        } else {
            self.intent.clone()
        };
        for (label, Value::Text { content }) in &self.fields {
            if markdown {
                write!(text, "\n\n**{label}** {content}").unwrap();
            } else {
                write!(text, "\n{label}: {content}").unwrap();
            }
        }
        text
    }
    fn pages(&self, width: u16, height: u16) -> Result<Vec<Page>, Error> {
        if width == 0 || height == 0 {
            return Err(invalid("Display dimensions must be positive"));
        }
        let text = self.text(false);
        // All fields are fixed English words, numbers and principal strings.
        // Chunk the actual message, never allocate by requested screen size.
        if !text.is_ascii() {
            return Err(unavailable("Cannot render text on this device"));
        }
        let lines: Vec<String> = text
            .lines()
            .flat_map(|line| line.as_bytes().chunks(usize::from(width)))
            .map(|part| std::str::from_utf8(part).expect("ASCII").to_owned())
            .collect();
        Ok(lines
            .chunks(usize::from(height))
            .map(|lines| Page {
                lines: lines.to_vec(),
            })
            .collect())
    }
    fn render(self, device: Option<Device>) -> Result<Vec<u8>, Error> {
        Ok(match device {
            Some(Device::FieldsDisplay) => reply(Structured::FieldsDisplayMessage(self)),
            Some(Device::LineDisplay {
                characters_per_line,
                lines_per_page,
            }) => reply(Lines::LineDisplayMessage {
                pages: self.pages(characters_per_line, lines_per_page)?,
            }),
            _ => reply(Generic::GenericDisplayMessage(self.text(true))),
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Action {
    Follow(bool),
    Remove,
}
fn decode(method: &str, arg: &[u8]) -> Result<(Principal, Action), Error> {
    let (pool, action) = match method {
        "follow" => {
            let Follow(Fixed(pool), Fixed(show)) = exact(arg)?;
            (pool, Action::Follow(show))
        }
        "remove_if_empty" => {
            let Remove(Fixed(pool)) = exact(arg)?;
            (pool, Action::Remove)
        }
        _ => return Err(invalid("Only follow and remove_if_empty can be previewed")),
    };
    if !valid(pool) {
        return Err(invalid("Invalid pool principal"));
    }
    Ok((pool, action))
}

fn envelope(bytes: &[u8]) -> Result<(Principal, Action, Option<Device>), Error> {
    let mut config = DecoderConfig::new();
    config
        .set_decoding_quota(128 * 1024)
        .set_skipping_quota(0)
        .set_max_header_len(2048)
        .set_max_type_len(64)
        .set_full_error_message(false);
    let req: Envelope = candid::utils::decode_one_with_config(bytes, &config)
        .map_err(|_| invalid("Invalid ICRC-21 request"))?;
    let (pool, action) = decode(&req.method, &req.arg)?;
    Ok((pool, action, req.user_preferences.device_spec))
}

fn display(
    source: Source,
    action: Action,
    caller: Principal,
    catalog: Principal,
    visible: Option<bool>,
) -> Fields {
    let intent = match action {
        Action::Follow(true) => "Pin a pool to your public list",
        Action::Follow(false) => "Hide a pool from your public list",
        Action::Remove => "Remove a pool from your public list if empty",
    };
    let mut f = Fields {
        intent: intent.into(),
        fields: Vec::new(),
    };
    f.add("Catalog", catalog);
    f.add(
        "Method",
        if action == Action::Remove {
            "remove_if_empty"
        } else {
            "follow"
        },
    );
    if let Some(shown) = visible {
        f.add("Account", caller);
        f.add("Currently listed", if shown { "Yes" } else { "No" });
    } else {
        f.add(
            "Account",
            "Signing principal (anonymous preview). Sign in to check your list.",
        );
    }
    f.add("Pool", source.pool);
    if source.registry != ANONYMOUS {
        f.add("Registry", source.registry);
        f.add("Creation number", source.creation);
    }
    f.add("Token 0 ledger", source.ledger0);
    f.add("Token 1 ledger", source.ledger1);
    f.add("Pool swap fee", format!("{} ppm", source.fee_ppm));
    match action {
        Action::Follow(show) => {
            f.add("Show", show);
            f.add("Effect", if show {
                "Keep this pool on your public list even without positions. This replaces any previous visibility choice."
            } else {
                "Hide this pool even if you hold positions. Positions remain publicly readable. Pin the pool to show it again."
            });
        }
        Action::Remove => {
            f.add("Effect","The signed update asks this pool about your positions. Only a confirmed empty result can remove the listing. A newer position snapshot may restore it.");
            f.add("Check limit","One check per minute for your account and this pool, even if the check fails. A preview uses no check.");
        }
    }
    f.add(
        "Assets",
        "No position changes, token transfers, approvals or token fees.",
    );
    f.add(
        "Preview",
        "This preview grants no authority. The catalog rechecks the signed update.",
    );
    f
}

fn preview(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let (pool, action, device) = envelope(bytes)?;
    if cdk_rsx::dispatch::is_paused() {
        return Err(unavailable("Catalog dispatch is paused"));
    }
    let caller = api::msg_caller();
    if caller == ANONYMOUS && action == Action::Remove {
        return Err(unavailable("Sign in to check your public list"));
    }
    let (source, visible) = inspect(|directory| {
        directory.review_preference(caller, pool, action == Action::Remove, api::time())
    })
    .ok_or_else(|| {
        unavailable("Pool unknown or preference unavailable for this account right now")
    })?;
    display(source, action, caller, api::canister_self(), visible).render(device)
}

#[cdk_rsx::update(raw, max_arg_bytes = 4096)]
fn icrc21_canister_call_consent_message(bytes: Vec<u8>) -> Vec<u8> {
    preview(&bytes).unwrap_or_else(|error| {
        encode_one(Err::<Info<Generic>, _>(error)).expect("bounded wallet error")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }
    #[test]
    fn exact_arguments_reject_extra_fields_truncation_and_wrong_method() {
        let pool = id(8);
        let wire = encode_payload(&Follow(Fixed(pool), Fixed(false)), LIMIT).unwrap();
        let body = encode_one(Envelope {
            method: "follow".into(),
            arg: wire.clone(),
            user_preferences: Preferences {
                metadata: Metadata {
                    language: "en".into(),
                    utc_offset_minutes: None,
                },
                device_spec: Some(Device::FieldsDisplay),
            },
        })
        .unwrap();
        assert!(
            matches!(envelope(&body),Ok((p,Action::Follow(false),Some(Device::FieldsDisplay))) if p==pool)
        );
        for n in 0..body.len() {
            assert!(envelope(&body[..n]).is_err());
        }
        for n in 0..wire.len() {
            assert!(decode("follow", &wire[..n]).is_err());
        }
        assert!(decode("remove_if_empty", &wire).is_err());
        assert!(decode("set_admins", &wire).is_err());
        assert!(decode("follow", &[&wire[..], &[1]].concat()).is_err());
        #[derive(ic_wire::Wire)]
        struct Future(Fixed<Principal>, Fixed<bool>, #[wire(id = 3)] Option<u8>);
        let future = encode_payload(&Future(Fixed(pool), Fixed(false), Some(9)), LIMIT).unwrap();
        assert!(decode_payload::<Follow>(&future, LIMIT).is_ok());
        assert!(decode("follow", &future).is_err());
        let valid = encode_payload(&Remove(Fixed(pool)), LIMIT).unwrap();
        assert!(matches!(decode("remove_if_empty",&valid),Ok((p,Action::Remove)) if p==pool));
    }
    #[test]
    fn legacy_pages_retain_every_character_without_device_sized_reservations() {
        let source = Source {
            pool: id(1),
            creation: u64::MAX,
            registry: id(2),
            creator: id(3),
            ledger0: Principal::from_slice(&[7; 29]),
            ledger1: Principal::from_slice(&[8; 29]),
            fee_ppm: 10_000,
            spacing: 200,
        };
        let f = display(source, Action::Remove, id(4), id(5), Some(true));
        for (w, h) in [(1, 1), (19, 6), (u16::MAX, u16::MAX)] {
            let Ok(pages) = f.pages(w, h) else {
                panic!("valid display")
            };
            let mut plain = String::new();
            for p in pages {
                assert!(!p.lines.is_empty() && p.lines.len() <= usize::from(h));
                for line in p.lines {
                    assert!(line.len() <= usize::from(w));
                    plain.push_str(&line);
                }
            }
            assert_eq!(plain, f.text(false).replace('\n', ""));
        }
        assert!(f.pages(0, 1).is_err());
        assert!(f.pages(1, 0).is_err());
    }
}
