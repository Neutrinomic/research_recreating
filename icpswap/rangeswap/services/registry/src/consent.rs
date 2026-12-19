//! ICRC-10 and ICRC-21 use Candid. The proposed transaction uses the
//! registry's generated IC Wire schema. A preview never calls the ledger,
//! dispatches an update, grants authority or exposes a delegation origin.
use crate::{
    book::{
        consent::{Intent, Terms},
        *,
    },
    ledger, root,
};
use candid::{CandidType, DecoderConfig, Nat, encode_one};
use cdk_rsx::{Principal, api, wire};
use serde::Deserialize;
use std::fmt::Write as _;
use wire::evolve::{Fixed, decode_payload, encode_payload};

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Move(Fixed<u64>, Fixed<u8>, Fixed<u64>, Fixed<u64>, Fixed<u64>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Issue(
    Fixed<u64>,
    Fixed<Principal>,
    Fixed<Principal>,
    Fixed<u32>,
    Fixed<u64>,
    Fixed<u64>,
);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct GiveBack(Fixed<u64>, Fixed<u64>, Fixed<u64>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Create(Fixed<u64>, Fixed<u64>, Fixed<Vec<u64>>, Fixed<u64>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Recover(Fixed<u64>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct RecoverAt(Fixed<u64>, Fixed<u64>);

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Exit(
    Fixed<Principal>,
    Fixed<u32>,
    Fixed<Principal>,
    Fixed<u64>,
    Fixed<u64>,
    Fixed<u16>,
    Fixed<u64>,
    Fixed<u64>,
);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct ExitProof(Fixed<u32>, Fixed<Option<u64>>);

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
enum Device {
    GenericDisplay,
    FieldsDisplay,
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

// Only text fields are emitted. The registry stores atoms and ledger principals,
// so using mutable token symbols or inferring display decimals could mislead.
#[derive(CandidType)]
enum Value {
    Text { content: String },
}
#[derive(CandidType)]
struct Fields {
    intent: String,
    fields: Vec<(String, Value)>,
}
#[derive(CandidType)]
enum Message {
    GenericDisplayMessage(String),
    FieldsDisplayMessage(Fields),
}
#[derive(CandidType)]
struct Info {
    metadata: Metadata,
    consent_message: Message,
}

impl Fields {
    fn new(intent: &str) -> Self {
        Self {
            intent: intent.into(),
            fields: Vec::new(),
        }
    }
    fn add(&mut self, label: &str, content: impl ToString) {
        self.fields.push((
            label.into(),
            Value::Text {
                content: content.to_string(),
            },
        ));
    }
    fn render(self, device: Option<Device>) -> Message {
        if matches!(device, Some(Device::FieldsDisplay)) {
            return Message::FieldsDisplayMessage(self);
        }
        let mut text = format!("**{}**", self.intent);
        for (label, Value::Text { content }) in self.fields {
            write!(text, "\n\n**{label}** {content}").unwrap();
        }
        Message::GenericDisplayMessage(text)
    }
}

fn decode(method: &str, arg: &[u8]) -> Result<Intent, Error> {
    let req = match method {
        "withdraw_exit" => {
            let Exit(
                Fixed(owner),
                Fixed(sequence),
                Fixed(ledger),
                Fixed(gross),
                Fixed(fee),
                Fixed(revision),
                Fixed(anchor),
                Fixed(expires),
            ) = exact(arg)?;
            return Ok(Intent::Exit(ExitTerms {
                owner,
                sequence,
                ledger,
                gross,
                fee,
                revision,
                anchor,
                expires,
            }));
        }
        "reconcile_exit" => {
            let ExitProof(Fixed(sequence), Fixed(block)) = exact(arg)?;
            return Ok(Intent::ExitProof { sequence, block });
        }
        "move_funds" => {
            let Move(Fixed(id), Fixed(kind), Fixed(amount), Fixed(fee), Fixed(expires)) =
                exact(arg)?;
            if !matches!(kind, STAGE | PULL | WITHDRAW) {
                return Err(invalid("Unsupported payment route"));
            }
            Request {
                id,
                kind,
                amount,
                fee,
                expires,
                ..Default::default()
            }
        }
        "issue" => {
            let Issue(Fixed(id), Fixed(a), Fixed(b), Fixed(tier), Fixed(amount), Fixed(expires)) =
                exact(arg)?;
            let pair =
                canonical(a, b, tier).ok_or_else(|| invalid("Invalid token pair or fee tier"))?;
            Request {
                id,
                kind: ISSUE,
                pair,
                amount,
                expires,
                ..Default::default()
            }
        }
        "return_code" => {
            let GiveBack(Fixed(id), Fixed(link), Fixed(expires)) = exact(arg)?;
            Request {
                id,
                kind: RETURN,
                link,
                expires,
                ..Default::default()
            }
        }
        "create_pool" => {
            let Create(Fixed(id), Fixed(link), Fixed(sqrt), Fixed(expires)) = exact(arg)?;
            let sqrt = sqrt
                .try_into()
                .map_err(|_| invalid("Expected exactly three Q96 words"))?;
            Request {
                id,
                kind: CREATE,
                link,
                sqrt,
                expires,
                ..Default::default()
            }
        }
        "reconcile" => {
            let Recover(Fixed(id)) = exact(arg)?;
            return Ok(Intent::Recover { id, hint: None });
        }
        "reconcile_at" => {
            let RecoverAt(Fixed(id), Fixed(block)) = exact(arg)?;
            return Ok(Intent::Recover {
                id,
                hint: Some(block),
            });
        }
        _ => {
            return Err(invalid(
                "Unsupported method. Only creator wallet, passcode, creation and recovery calls are available",
            ));
        }
    };
    Ok(Intent::New(req))
}

fn envelope(bytes: &[u8]) -> Result<(Intent, Option<Device>), Error> {
    let mut config = DecoderConfig::new();
    config
        .set_decoding_quota(128 * 1024)
        .set_skipping_quota(0)
        .set_max_header_len(2048)
        .set_max_type_len(64)
        .set_full_error_message(false);
    let req: Envelope = candid::utils::decode_one_with_config(bytes, &config)
        .map_err(|_| invalid("Invalid ICRC-21 request"))?;
    Ok((
        decode(&req.method, &req.arg)?,
        req.user_preferences.device_spec,
    ))
}

// The creation price is an unsigned Q96 square root. Divide its square
// by 2^192 exactly by multiplying by 5^192 and placing a decimal point.
// All accepted values have at most 160 bits, including the low word.
fn initial_price(words: [u64; 3]) -> (String, String) {
    let n = words
        .into_iter()
        .rev()
        .fold(Nat::from(0u8).0, |acc, w| (acc << 64usize) + w);
    let scaled = &n * &n * Nat::from(5u8).0.pow(192);
    let digits = format!("{scaled:0193}");
    let split = digits.len() - 192;
    let price = format!("{}.{}", &digits[..split], &digits[split..]);
    (
        n.to_string(),
        price.trim_end_matches('0').trim_end_matches('.').into(),
    )
}

fn atoms(value: u64) -> String {
    format!("{value} atoms")
}

fn display(t: Terms, caller: Principal, registry: Principal) -> Fields {
    let r = t.req;
    let recovery = t.recovery.is_some();
    let route = match r.kind {
        STAGE => "Deposit from your registry staging subaccount",
        PULL => "Deposit using a wallet allowance",
        WITHDRAW => "Withdraw from your creation wallet",
        ISSUE => "Buy a refundable pool creation passcode",
        RETURN => "Return an unused pool creation passcode",
        CREATE => "Create a pool using your passcode",
        _ => unreachable!("reviewed operation"),
    };
    let mut f = Fields::new(if recovery {
        "Check a pending operation without sending it again"
    } else {
        route
    });
    f.add("Registry", registry);
    let method = match (t.recovery, r.kind) {
        (Some((_, Some(_))), _) => "reconcile_at",
        (Some((_, None)), _) => "reconcile",
        (_, STAGE | PULL | WITHDRAW) => "move_funds",
        (_, ISSUE) => "issue",
        (_, RETURN) => "return_code",
        (_, CREATE) => "create_pool",
        _ => unreachable!("reviewed operation"),
    };
    f.add("Method", method);
    if caller == Principal::anonymous() {
        f.add(
            "Account",
            "Signing principal (anonymous preview). Sign in to check private terms.",
        );
    } else {
        f.add("Account", caller);
    }
    f.add("Creation wallet ledger", t.ledger);
    f.add("Request", r.id);
    if let Some((row, hint)) = t.recovery {
        f.add("Original request", route);
        f.add("Original expiry (Unix nanoseconds)", r.expires);
        if let Some(block) = hint {
            f.add("Ledger block to verify", block);
        }
        f.add(
"Effect",
"Only matching evidence can settle this pending request. No new transfer or activation will be sent.",
);
        if r.kind == CREATE {
            f.add("Reserved pool", row.pool);
            f.add("Creation number", row.creation);
        }
    } else {
        f.add("Expires at (Unix nanoseconds)", r.expires);
        f.add(
"Admission",
"The registry may refuse this request. An accepted operation can settle after expiry. Replaying a request cannot repeat its effect.",
);
    }
    if matches!(r.kind, STAGE | PULL | WITHDRAW) {
        f.add(
            if recovery {
                "Original signed ledger fee"
            } else {
                "Signed ledger fee"
            },
            atoms(r.fee),
        );
        match r.kind {
            STAGE => {
                f.add(
                    "Source",
                    "Registry staging account for the signing principal",
                );
                if valid(caller) {
                    let mut sub = String::from("0x");
                    for b in ledger::staged(caller) {
                        write!(sub, "{b:02x}").unwrap();
                    }
                    f.add("Staging subaccount", sub);
                }
                f.add("Staged debit including fee", atoms(r.amount));
                f.add(
                    "Credit to your creation wallet if funded",
                    atoms(r.amount - r.fee),
                );
            }
            PULL => {
                f.add("Source", "Signing wallet, default account");
                f.add("ICRC-2 spender", registry);
                f.add("Wallet debit including fee", atoms(r.amount + r.fee));
                f.add("Credit to your creation wallet if funded", atoms(r.amount));
                if !recovery {
                    f.add(
"Allowance",
"Uses an existing approval. This call does not grant or revoke an allowance.",
);
                }
            }
            WITHDRAW => {
                f.add("Creation wallet debit including fee", atoms(r.amount));
                f.add("Recipient", "Signing wallet, default account");
                f.add("Net receipt if delivered", atoms(r.amount - r.fee));
                f.add(
"Reservation",
"The entire debit is held until delivery or a definite refusal. A refusal restores the gross amount.",
);
            }
            _ => unreachable!(),
        }
        if r.kind != WITHDRAW {
            f.add(
"Settlement",
"Only confirmed funding credits your creation wallet. An uncertain transfer stays pending.",
);
        }
    } else {
        f.add("Token 0 ledger", r.pair.a);
        f.add("Token 1 ledger", r.pair.b);
        f.add("Pool swap fee", format!("{} ppm", r.pair.tier));
        f.add(
            "Tick spacing",
            spacing(r.pair.tier).expect("retained valid pair"),
        );
        if matches!(r.kind, CREATE | RETURN) {
            f.add("Passcode ticket", r.link);
            f.add("Original passcode price", atoms(r.amount));
        }
        if r.kind != RETURN {
            for (i, fee) in t.token_fees.into_iter().enumerate() {
                f.add(
                    &format!("Token {i} transfer fee"),
                    atoms(fee.expect("reviewed transfer fee")),
                );
            }
            let fees = if recovery {
                "Retained at activation request. No token transfer is performed."
            } else {
                "Current registry estimates. These fees can change before activation and are not signed. No token transfer is performed."
            };
            f.add("Token fees", fees);
        }
        match r.kind {
            ISSUE => {
                f.add("Signed passcode price", atoms(r.amount));
                f.add("Debit from your creation wallet", atoms(r.amount));
                f.add(
"Passcode",
"For this account, pair and tier only. Return it unused for the original price. Successful activation spends it permanently.",
);
            }
            RETURN => {
                f.add("Credit to your creation wallet", atoms(r.amount));
                f.add(
"Passcode",
"Returning this passcode permanently cancels it. No withdrawal to an external wallet is included.",
);
            }
            CREATE => {
                let (q, price) = initial_price(r.sqrt);
                f.add("Signed initial square root price (Q96)", q);
                f.add("Initial price (token 1 atoms per token 0 atom)", price);
                f.add(
                    "Creator",
                    "Signing principal. A new pool starts with zero liquidity.",
                );
                if !recovery {
                    f.add(
"Pool selection",
"The registry selects the approved pool at admission. Its address and code are not signed. An existing pool leaves your passcode unused.",
);
                }
                f.add(
"Passcode",
"No second charge. Successful activation permanently spends the passcode. A definite refusal restores it. An uncertain result keeps it reserved.",
);
            }
            _ => unreachable!(),
        }
    }
    f.add(
        "Preview",
        "This message grants no authority and moves no funds.",
    );
    f
}

fn terminal_display(q: ExitTerms, proof: Option<Option<u64>>) -> Fields {
    let mut f = Fields::new(if proof.is_some() {
        "Verify an existing terminal withdrawal"
    } else {
        "Withdraw a terminal creation wallet balance"
    });
    f.add("Owner", q.owner);
    f.add("Registry", api::canister_self());
    f.add("Ledger", q.ledger);
    f.add("Recovery sequence", q.sequence);
    f.add("Gross debit", atoms(q.gross));
    f.add("Ledger fee", atoms(q.fee));
    f.add("Net to your default account", atoms(q.gross - q.fee));
    f.add("Policy revision", q.revision);
    f.add("Prior refusal anchor (ns)", q.anchor);
    f.add("Expires (ns)", q.expires);
    if let Some(hint) = proof {
        f.add("Method", "reconcile_exit");
        f.add(
            "Ledger block",
            hint.map_or_else(|| "Ledger lookup".to_owned(), |id| id.to_string()),
        );
        f.add("Recovery","Verify the original transfer. No payment is sent. The original signed fee and amount stay fixed.");
    } else {
        f.add("Method", "withdraw_exit");
        f.add("Capacity",if q.sequence <= PROTECTED {
            "Uses one protected recovery attempt. A later refusal requires a new signed request after cooldown."
        } else {
            "Uses one shared recovery attempt. Shared capacity is finite. A later refusal requires a new signed request after 24 hours."
        });
        f.add("Recovery","Reserve your full available balance and pay your default ledger account once. A definite refusal restores the gross debit. Uncertain delivery keeps it reserved until verified.");
    }
    f.add(
        "Preview",
        "This message grants no authority and moves no funds.",
    );
    f
}

fn review_fields(caller: Principal, intent: Intent) -> Result<Fields, Error> {
    let unavailable = |reason: &str| {
        Error::ConsentMessageUnavailable(ErrorInfo {
            description: reason.into(),
        })
    };
    match intent {
        Intent::Exit(q) => {
            root::read(|a| a.book().check_exit(caller,q,api::time())).map_err(|code| {
                unavailable(match code {
                    REPLAY | CONFLICT => "Stale terms or sequence. Inspect the existing recovery receipt",
                    exit::COOLDOWN => "Wait until the next recovery time and request fresh consent",
                    exit::LIMIT => "No recovery allowance remains",
                    INSUFFICIENT => "The available wallet does not cover the ledger fee",
                    _ => "Terminal withdrawal unavailable. Check your account and refresh the full terms",
                })
            })?;
            Ok(terminal_display(q, None))
        }
        Intent::ExitProof { sequence, block } => {
            let row = root::read(|a| a.book().exit_row(caller, sequence))
                .filter(|r| r.state == PENDING && valid(caller))
                .ok_or_else(|| {
                    unavailable("No pending terminal withdrawal for this account and sequence")
                })?;
            Ok(terminal_display(row.terms, Some(block)))
        }
        _ => {
            let terms = root::read(|a| a.book().review(caller, intent, api::time()))
                .map_err(unavailable)?;
            Ok(display(terms, caller, api::canister_self()))
        }
    }
}

#[cdk_rsx::update(raw, max_arg_bytes = 4096)]
fn icrc21_canister_call_consent_message(bytes: Vec<u8>) -> Vec<u8> {
    let response = envelope(&bytes).and_then(|(intent, device)| {
        if cdk_rsx::dispatch::is_paused() {
            return Err(Error::ConsentMessageUnavailable(ErrorInfo {
                description: "Registry dispatch is paused".into(),
            }));
        }
        let caller = api::msg_caller();
        let fields = review_fields(caller, intent)?;
        Ok(Info {
            metadata: Metadata {
                language: "en".into(),
                utc_offset_minutes: None,
            },
            consent_message: fields.render(device),
        })
    });
    encode_one(response).expect("bounded response")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn wrap(method: &str, arg: Vec<u8>) -> Vec<u8> {
        encode_one(Envelope {
            method: method.to_owned(),
            arg,
            user_preferences: Preferences {
                device_spec: Some(Device::FieldsDisplay),
                metadata: Metadata {
                    language: "en".into(),
                    utc_offset_minutes: None,
                },
            },
        })
        .unwrap()
    }

    #[test]
    fn exact_framing_rejects_truncation_and_ignored_fields() {
        let transfer = Move(Fixed(7), Fixed(PULL), Fixed(8), Fixed(2), Fixed(100));
        let raw = encode_payload(&transfer, LIMIT).unwrap();
        let body = wrap("move_funds", raw.clone());
        assert!(matches!(
            envelope(&body),
            Ok((
                Intent::New(Request {
                    kind: PULL,
                    amount: 8,
                    fee: 2,
                    ..
                }),
                Some(Device::FieldsDisplay)
            ))
        ));
        for n in 0..raw.len() {
            assert!(decode("move_funds", &raw[..n]).is_err());
        }
        for n in 0..body.len() {
            assert!(envelope(&body[..n]).is_err());
        }
        assert!(decode("move_funds", &[&raw[..], &[1]].concat()).is_err());
        #[derive(wire::upstream::Wire)]
        #[wire(crate = "::cdk_rsx::wire::upstream")]
        struct FutureMove(
            Fixed<u64>,
            Fixed<u8>,
            Fixed<u64>,
            Fixed<u64>,
            Fixed<u64>,
            #[wire(id = 6)] Option<u8>,
        );
        let future = encode_payload(
            &FutureMove(
                transfer.0,
                transfer.1,
                transfer.2,
                transfer.3,
                transfer.4,
                Some(12),
            ),
            LIMIT,
        )
        .unwrap();
        assert!(decode_payload::<Move>(&future, LIMIT).is_ok());
        assert!(decode("move_funds", &future).is_err());
        assert!(decode("approve_release", &raw).is_err());
    }

    #[test]
    fn exact_q96_price_uses_all_three_words() {
        assert_eq!(
            initial_price([0, 1 << 32, 0]),
            ("79228162514264337593543950336".into(), "1".into())
        );
        assert_eq!(initial_price([0, 3 << 31, 0]).1, "2.25");
        assert_eq!(initial_price([0, 0, 1]).1, "18446744073709551616");
        let (raw, price) = initial_price([1, 1 << 32, 0]);
        assert_eq!(raw, "79228162514264337593543950337");
        assert!(price.starts_with("1.000000000000000000000000000025"));
        assert_eq!(price.len(), 194);
        let (_, low) = initial_price([4295128739, 0, 0]);
        assert!(low.starts_with("0.000000000000000000000000000000000000002"));
        assert_eq!(low.len(), 194);
    }
}
