//! Candid is the wallet boundary. A preview decodes the exact Wire request,
//! never invokes an update, and cannot grant authority. ICRC-28 excludes
//! canisters managing tradable assets, so no delegation origins are exposed.
//! https://github.com/dfinity/wg-identity-authentication/blob/main/topics/icrc_28_trusted_origins.md
//! https://github.com/dfinity/wg-identity-authentication/blob/main/topics/ICRC-21/ICRC-21.did
mod recovery;
mod renewals;

use crate::{Intent, book, liquidity::Instruction, positions as pos, root};
use candid::{CandidType, DecoderConfig, encode_one};
use cdk_rsx::{Principal, api, wire};
use serde::Deserialize;
use std::fmt::Write as _;
use wire::evolve::{Fixed, decode_payload, encode_payload};

// Exactly the wrappers used by cdk_rsx::update for a single fixed DTO.
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Submit(Fixed<Intent>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Guarded(Fixed<book::GuardedWithdrawal>);
#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Liquidity(Fixed<Instruction>);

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
struct Request {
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

// Only text fields are emitted. The pool stores atoms and ledger principals,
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
    fn replay(&mut self) {
        self.intent = format!("Replay recorded request • {}", self.intent);
        self.add(
            "Exact replay",
            "These terms are already recorded for your account. The call cannot repeat the action. Earlier payments may still be pending.",
        );
    }

    fn payment_outcome(&mut self) {
        self.add(
            "Settlement",
            "A payout may stay reserved after expiry if its fee changes or delivery is uncertain. A confirmed release restores the gross amount to your pool balance.",
        );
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

struct Context {
    caller: Principal,
    pool: Principal,
    ledgers: [Principal; 2],
    fees: [u64; 2],
    tier: u32,
    spacing: i32,
    tick: i32,
    now: u64,
    lookup: fn(Principal, u64) -> Option<book::Row>,
}

fn subaccount(sub: &[u8]) -> Result<[u8; 32], Error> {
    if sub.is_empty() {
        Ok([0; 32])
    } else {
        sub.try_into()
            .map_err(|_| invalid("Expected a 32-byte subaccount"))
    }
}

fn subaccount_hex(sub: &[u8]) -> String {
    let mut s = "0x".to_owned();
    for byte in sub {
        write!(s, "{byte:02x}").unwrap();
    }
    s
}

fn destination(sub: &[u8]) -> Result<String, Error> {
    match sub.len() {
        0 => Ok("Signing wallet, default account".into()),
        32 => Ok(format!(
            "Signing wallet, subaccount {}",
            subaccount_hex(sub)
        )),
        _ => Err(invalid("Expected a 32-byte subaccount")),
    }
}

impl Context {
    fn account(&self, f: &mut Fields, id: u64) {
        f.add("Request", id);
        f.add("Pool", self.pool);
        if self.caller == Principal::anonymous() {
            f.add("Account", "Signing account (anonymous preview)");
        } else {
            f.add("Account", self.caller);
        }
    }

    fn owner_request(&self, id: u64) -> Option<book::Row> {
        if self.caller == Principal::anonymous() {
            return None;
        }
        (self.lookup)(self.caller, id)
    }

    fn bind(
        &self,
        f: &mut Fields,
        terms: book::Terms,
        command: Option<pos::Command>,
    ) -> Result<(), Error> {
        if self.ledgers.contains(&Principal::anonymous()) {
            return Err(Error::ConsentMessageUnavailable(ErrorInfo {
                description: "Pool is not configured".into(),
            }));
        }
        if terms.id == 0 {
            return Err(invalid("Invalid request number"));
        }
        self.account(f, terms.id);
        // Replay precedence and equality mirror book::admit and book::lp.
        // Fee refreshes must not change the fee shown for a retained request.
        if let Some(row) = self.owner_request(terms.id) {
            if row.terms != terms || command.is_some_and(|c| row.command != c) {
                return Err(invalid(
                    "Request number already recorded with different terms",
                ));
            }
            f.replay();
        } else if terms.expires <= self.now
            || terms.expires - self.now > 3_600_000_000_000
            || terms.fees != self.fees
        {
            return Err(invalid("Invalid expiry or ledger fees"));
        }
        for i in [0, 1] {
            f.add(
                &format!("Token {i}"),
                format!("{} (transfer fee {} atoms)", self.ledgers[i], terms.fees[i]),
            );
        }
        f.add("Expires at (Unix nanoseconds)", terms.expires);
        f.add("Execution", "The pool may refuse this request. A replay can return a prior result without repeating the action.");
        Ok(())
    }

    fn submit(&self, i: Intent) -> Result<Fields, Error> {
        let input = usize::from(!i.zero_for_one);
        let output = 1 - input;
        let fees = [i.fee0, i.fee1];
        let fee = fees[input];
        if i.amount == 0
            || (i.route != book::WITHDRAW && i.amount > 1_000_000_000_000)
            || (i.route != book::DIRECT && i.amount <= fee)
            || (i.route >= book::DEPOSIT && (i.minimum != 0 || i.partial))
            || (i.route != book::WITHDRAW && !i.subaccount.is_empty())
        {
            return Err(invalid("Invalid amount, route or destination"));
        }
        let title = match i.route {
            book::DIRECT => "Swap available pool funds",
            book::STAGED => "Swap staged funds",
            book::PULL => "Swap using a wallet allowance",
            book::DEPOSIT => "Deposit staged funds",
            book::DEPOSIT_FROM => "Deposit using a wallet allowance",
            book::WITHDRAW => "Withdraw available pool funds",
            _ => return Err(invalid("Unsupported route")),
        };
        let mut f = Fields::new(title);
        self.bind(
            &mut f,
            book::Terms {
                id: i.id,
                route: i.route,
                zero_for_one: i.zero_for_one,
                amount: i.amount,
                minimum: i.minimum,
                partial: i.partial,
                fees,
                expires: i.expires,
                custom: !i.subaccount.is_empty(),
                sub: subaccount(&i.subaccount)?,
            },
            None,
        )?;
        let amount = i.amount;
        f.add(
            "Requested amount",
            format!("{amount} atoms of token {input}"),
        );
        if matches!(i.route, book::PULL | book::DEPOSIT_FROM) {
            f.add("Source", "Signing wallet, default account");
            f.add("ICRC-2 spender", self.pool);
            f.add(
                "Wallet debit including fee",
                format!("{} atoms of token {input}", amount + fee),
            );
        } else if matches!(i.route, book::STAGED | book::DEPOSIT) {
            if self.caller == Principal::anonymous() {
                f.add(
                    "Source",
                    "Pool staging subaccount derived from the signing principal",
                );
            } else {
                f.add(
                    "Pool staging subaccount",
                    subaccount_hex(&crate::ledger::staged(self.caller)),
                );
            }
            let debit = if i.route == book::STAGED {
                amount + fee
            } else {
                amount
            };
            f.add(
                "Staged debit including fee",
                format!("{debit} atoms of token {input}"),
            );
        }
        match i.route {
            book::WITHDRAW => {
                f.add("Recipient", destination(&i.subaccount)?);
                f.add(
                    "Net receipt if delivered",
                    format!("{} atoms of token {input}", amount - fee),
                );
            }
            book::DEPOSIT | book::DEPOSIT_FROM => {
                let net = if i.route == book::DEPOSIT {
                    amount - fee
                } else {
                    amount
                };
                f.add("Funding", "A transfer sent before expiry may still settle later. A failed transfer gives no credit.");
                f.add(
                    "Pool credit if funded",
                    format!("{net} atoms of token {input}"),
                );
            }
            _ => {
                f.add("Swap fee included in input", format!("{} ppm", self.tier));
                f.add(
                    "Fill policy",
                    if i.partial {
                        "Partial fill allowed"
                    } else {
                        "Full input only"
                    },
                );
                f.add(
                    "Minimum gross output",
                    format!("{} atoms of token {output}", i.minimum),
                );
                if i.minimum == 0 {
                    f.add("Zero minimum", "There is no minimum price protection. Even a very small output can fill this swap.");
                }
                if i.route == book::DIRECT {
                    f.add(
                        "Minimum available pool credit on fill",
                        format!("{} atoms of token {output}", i.minimum),
                    );
                    f.add(
                        "Destination",
                        "Available pool balance, including any unused input",
                    );
                } else {
                    f.add(
                        "Minimum wallet receipt on delivery",
                        format!(
                            "{} atoms of token {output}",
                            i.minimum.saturating_sub(fees[output])
                        ),
                    );
                    if fees[output] > 0 && i.minimum <= fees[output] {
                        f.add("Dust warning", "The entire output could remain in your available pool balance. Your wallet could receive zero.");
                    }
                    f.add(
                        "No fill after funding",
                        "If the swap expires or cannot fill, the pool refunds the input. The funding and refund fees still apply.",
                    );
                    f.add(
                        "Output and any refund",
                        "Signing wallet, default account. Each payment deducts its token transfer fee. Amounts at or below that fee remain in the pool.",
                    );
                }
            }
        }
        if matches!(i.route, book::STAGED | book::PULL | book::WITHDRAW) {
            f.payment_outcome();
        }
        Ok(f)
    }

    fn liquidity(&self, i: Instruction) -> Result<Fields, Error> {
        if i.liquidity.len() > 2
            || (!i.subaccount.is_empty() && !matches!(i.op, pos::CLAIM | pos::REDUCE | pos::CANCEL))
        {
            return Err(invalid("Invalid liquidity or destination"));
        }
        let count = i
            .liquidity
            .into_iter()
            .rev()
            .fold(0u128, |v, n| (v << 64) | u128::from(n));
        let c = pos::Command {
            op: i.op,
            id: i.position,
            lower: i.lower,
            upper: i.upper,
            desired: [i.desired0, i.desired1],
            liquidity: count,
            minimum: [i.minimum0, i.minimum1],
            other: i.other,
            limit: i.limit,
            order: i.order,
        };
        c.validate()
            .map_err(|_| invalid("Invalid position terms"))?;
        let title = match i.op {
            pos::MINT => "Open a liquidity position",
            pos::INCREASE => "Increase liquidity",
            pos::CLAIM => "Claim position income",
            pos::REDUCE => "Remove liquidity and claim income",
            pos::APPROVE if i.other == Principal::anonymous() => "Revoke transfer approval",
            pos::APPROVE => "Authorize a position transfer",
            pos::TRANSFER => "Transfer the entire position and all unclaimed income",
            pos::PLACE => "Place a range order",
            pos::CANCEL => "Cancel the order and withdraw all liquidity",
            _ => return Err(invalid("Unsupported position method")),
        };
        let mut f = Fields::new(title);
        self.bind(
            &mut f,
            book::Terms {
                id: i.id,
                route: book::LIQUIDITY,
                fees: [i.fee0, i.fee1],
                expires: i.expires,
                custom: !i.subaccount.is_empty(),
                sub: subaccount(&i.subaccount)?,
                ..Default::default()
            },
            Some(c),
        )?;
        if i.op != pos::MINT {
            f.add("Position", i.position);
        }
        match i.op {
            pos::MINT | pos::INCREASE => {
                if i.op == pos::MINT || (i.lower, i.upper) != (0, 0) {
                    if self.spacing <= 0
                        || i.lower >= i.upper
                        || i.lower < -887272
                        || i.upper > 887272
                        || i.lower % self.spacing != 0
                        || i.upper % self.spacing != 0
                    {
                        return Err(invalid("Invalid tick range"));
                    }
                    f.add("Lower tick (inclusive)", i.lower);
                    f.add("Upper tick (exclusive)", i.upper);
                }
                f.add(
                    "Maximum pool debit",
                    format!(
                        "{} atoms of token 0 and {} atoms of token 1",
                        i.desired0, i.desired1
                    ),
                );
                f.add("Minimum new liquidity", count);
                f.add("Excess","Refund to signing wallet after transfer fees. Dust remains available in the pool.");
            }
            pos::REDUCE | pos::CLAIM | pos::CANCEL => {
                if i.op == pos::CANCEL {
                    f.add("Order", i.order);
                }
                if i.op == pos::REDUCE {
                    f.add("Liquidity removed", count);
                }
                f.add(
                    "Minimum gross receipts",
                    format!(
                        "{} atoms of token 0 and {} atoms of token 1",
                        i.minimum0, i.minimum1
                    ),
                );
                f.add("Recipient", destination(&i.subaccount)?);
                f.add("Payouts","Each payment deducts its token transfer fee. Dust remains available in the pool.");
            }
            pos::PLACE => {
                if !(-887272..=887272).contains(&i.limit) {
                    return Err(invalid("Invalid limit tick"));
                }
                self.order(&mut f, i.position, i.limit)?;
            }
            pos::TRANSFER | pos::APPROVE => {
                if i.other.as_slice().is_empty()
                    || (i.op == pos::TRANSFER && i.other == Principal::anonymous())
                {
                    return Err(invalid("Invalid transfer principal"));
                }
                if i.op == pos::TRANSFER {
                    f.add("New owner", i.other);
                    if i.order != 0 {
                        f.add("Approval version", i.order);
                    }
                    f.add("Effect","All position rights move to the recipient. The current approval is cleared.");
                } else if i.other != Principal::anonymous() {
                    f.add("Transfer spender", i.other);
                    f.add("Effect","This principal can transfer the entire position, including unclaimed income.");
                }
            }
            _ => unreachable!(),
        }
        if matches!(
            i.op,
            pos::MINT | pos::INCREASE | pos::REDUCE | pos::CLAIM | pos::CANCEL
        ) {
            f.payment_outcome();
        }
        Ok(f)
    }

    fn order(&self, f: &mut Fields, position: u64, limit: i32) -> Result<(), Error> {
        f.add("Limit tick", limit);
        // The signed argument omits the range. Only show facts belonging
        // to the sender. A cold signer cannot be bound to a private owner.
        let owned = if self.caller == Principal::anonymous() {
            None
        } else {
            root::read(|app| {
                Ok(app
                    .book()
                    .position(position)?
                    .map(|(p, _)| p)
                    .filter(|p| p.owner == self.caller))
            })
        };
        if let Some(p) = owned {
            if !(p.lower..=p.upper).contains(&limit) {
                return Err(invalid("Limit tick outside the position range"));
            }
            f.add("Lower tick (inclusive)", p.lower);
            f.add("Upper tick (exclusive)", p.upper);
            f.add("Current tick", self.tick);
            let side = if self.tick < p.lower && limit > p.lower {
                "Upper order"
            } else if self.tick > p.upper && limit < p.upper {
                "Lower order"
            } else {
                "Ineligible at the current tick"
            };
            f.add("Side if placed now", side);
            // The market can cross the entire range between signing and
            // execution. An interior limit permits placement from either side.
            if limit > p.lower {
                f.add("Upper order", format!(
                    "If placed below the range, token 0 converts to token 1. Closure requires a tick at or above {}.", p.upper));
            }
            if limit < p.upper {
                f.add("Lower order", format!(
                    "If placed above the range, token 1 converts to token 0. Closure requires a tick strictly below {}.", p.lower));
            }
        } else {
            f.add(
                "Position range",
                "Unavailable for this signer. Check both endpoints of the position before signing.",
            );
            f.add("Trigger", "An upper order requires a tick at or above the upper endpoint. A lower order requires a tick strictly below the lower endpoint.");
        }
        f.add("Order execution", "An interior limit alone cannot trigger a fill. The worker rechecks the far boundary before closing the entire position. Cancellation also removes all liquidity.");
        Ok(())
    }

    fn preview(&self, bytes: &[u8]) -> Result<Info, Error> {
        let mut config = DecoderConfig::new();
        config
            .set_decoding_quota(128 * 1024)
            .set_skipping_quota(0)
            .set_max_header_len(2048)
            .set_max_type_len(64)
            .set_full_error_message(false);
        let req: Request = candid::utils::decode_one_with_config(bytes, &config)
            .map_err(|_| invalid("Invalid ICRC-21 request"))?;
        let fields = match req.method.as_str() {
            "submit" | "submit_detailed" => {
                let Submit(Fixed(i)) = exact(&req.arg)?;
                self.submit(i)?
            }
            "withdraw_guarded" => {
                let Guarded(Fixed(g)) = exact(&req.arg)?;
                if !g.valid_preview() || g.ledger != self.ledgers[g.terms().input()] {
                    return Err(invalid("Invalid withdrawal guards or ledger"));
                }
                let mut f = self.submit(g.intent())?;
                f.add("Policy epoch", g.epoch);
                f.add("Available credit", format!("{} atoms", g.available));
                f.add("Separate reserved balance", format!("{} atoms", g.reserved));
                f.add("Pending funding operations", g.pending);
                f.add("Protected attempts remaining before withdrawal", g.attempts);
                f.add("Required admission", match g.storage_mode {
                    0 => "Ordinary prefix. Uses no protected attempt.",
                    1 => "Extended ordinary. Uses no protected attempt.",
                    _ => "Full available credit. Uses one protected attempt even if the transfer is refused. No delivery guarantee.",
                });
                if g.attempts == 1 {
                    f.add(
                        "Last protected attempt",
                        "A refusal could leave credit with no further withdrawal attempts.",
                    );
                }
                f.add("Guard", "Changed preconditions prevent a new admission. A recorded withdrawal keeps its original result.");
                f
            }
            "liquidity" | "liquidity_detailed" => {
                let Liquidity(Fixed(i)) = exact(&req.arg)?;
                self.liquidity(i)?
            }
            "return_staged" | "withdraw_mistransfer" => {
                self.recover(&req.arg, req.method == "return_staged")?
            }
            "return_refused" => self.release(&req.arg)?,
            "renew_withdrawal" => self.renew(&req.arg)?,
            "resume_renewal" | "verify_renewal_receipt" | "reconcile_renewal_at" => {
                self.renewal_action(&req.method, &req.arg)?
            }
            _ => return Err(invalid("Unsupported method")),
        };
        Ok(Info {
            metadata: Metadata {
                language: "en".into(),
                utc_offset_minutes: None,
            },
            consent_message: fields.render(req.user_preferences.device_spec),
        })
    }
}

// Anonymous callers need a preview for cold signing. Previewing a request
// never changes the authenticated account, the user's funds or a workflow.
#[cdk_rsx::update(raw, max_arg_bytes = 4096)]
fn icrc21_canister_call_consent_message(bytes: Vec<u8>) -> Vec<u8> {
    let ctx = root::read(|a| {
        let (ledgers, fees, _, _) = a.book().config()?;
        let market = a.book().market()?;
        Ok(Context {
            caller: api::msg_caller(),
            pool: api::canister_self(),
            ledgers,
            fees,
            now: api::time(),
            tier: market.fee_ppm,
            spacing: market.spacing,
            tick: market.tick,
            lookup: |owner, id| {
                root::read(|app| {
                    let book = app.book();
                    book.lookup(owner, id)?
                        .map(|slot| book.row(slot))
                        .transpose()
                })
            },
        })
    });
    encode_one(ctx.preview(&bytes)).expect("bounded response")
}
#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn context() -> Context {
        Context {
            pool: Principal::from_slice(&[11]),
            caller: Principal::from_slice(&[8]),
            ledgers: [Principal::from_slice(&[1]), Principal::from_slice(&[2])],
            fees: [2, 3],
            tier: 3000,
            spacing: 60,
            tick: 0,
            lookup: |_, _| None,
            now: 100,
        }
    }

    fn request(arg: Vec<u8>) -> Vec<u8> {
        encode_one(Request {
            method: "submit".into(),
            arg,
            user_preferences: Preferences {
                device_spec: None,
                metadata: Metadata {
                    language: "en".into(),
                    utc_offset_minutes: None,
                },
            },
        })
        .unwrap()
    }
    fn withdrawal() -> Submit {
        Submit(Fixed(Intent {
            id: 1,
            route: book::WITHDRAW,
            zero_for_one: true,
            amount: 42,
            minimum: 0,
            partial: false,
            fee0: 2,
            fee1: 3,
            expires: 1000,
            subaccount: vec![0xab; 32],
        }))
    }

    #[test]
    fn guarded_withdrawal_renders_bounds_and_rejects_altered_frames() {
        let ctx = context();
        let mut g = Guarded(Fixed(book::GuardedWithdrawal {
            id: 1,
            zero_for_one: true,
            ledger: ctx.ledgers[0],
            amount: 42,
            fee0: 2,
            fee1: 3,
            expires: 1000,
            storage_mode: 2,
            attempts: 1,
            available: 42,
            reserved: 0,
            pending: 0,
            epoch: 5,
        }));
        let preview = |arg| {
            let mut r: Request = candid::decode_one(&request(arg)).unwrap();
            r.method = "withdraw_guarded".into();
            ctx.preview(&encode_one(r).unwrap())
        };
        let body = encode_payload(&g, LIMIT).unwrap();
        let Ok(Info {
            consent_message: Message::GenericDisplayMessage(text),
            ..
        }) = preview(body.clone())
        else {
            panic!("guarded withdrawal preview")
        };
        for part in [
            "Last protected attempt",
            "default account",
            "40 atoms",
            "Policy epoch",
            "even if the transfer is refused",
        ] {
            assert!(text.contains(part));
        }
        for n in 0..body.len() {
            assert!(preview(body[..n].to_vec()).is_err());
        }
        assert!(preview([body.as_slice(), &[1]].concat()).is_err());
        g.0.0.reserved = 8;
        assert!(preview(encode_payload(&g, LIMIT).unwrap()).is_err());
        g.0.0.reserved = 0;
        g.0.0.ledger = ctx.ledgers[1];
        assert!(preview(encode_payload(&g, LIMIT).unwrap()).is_err());
    }

    #[test]
    fn exact_call_and_all_truncated_prefixes() {
        let ctx = context();
        let body = encode_payload(&withdrawal(), LIMIT).unwrap();
        let frame = request(body.clone());
        let Ok(Info {
            consent_message: Message::GenericDisplayMessage(text),
            ..
        }) = ctx.preview(&frame)
        else {
            panic!("missing withdrawal preview")
        };
        assert!(text.contains("40 atoms of token 0"));
        assert!(text.contains(&ctx.caller.to_text()));
        assert!(text.contains(&"ab".repeat(32)));
        for n in 0..body.len() {
            assert!(ctx.preview(&request(body[..n].to_vec())).is_err());
        }
        for n in 0..frame.len() {
            assert!(ctx.preview(&frame[..n]).is_err());
        }
        assert!(
            ctx.preview(&request([body.as_slice(), &[1]].concat()))
                .is_err()
        );
    }
    #[test]
    fn decline_unknown_optional_transaction_fields() {
        #[derive(wire::upstream::Wire)]
        #[wire(crate = "::cdk_rsx::wire::upstream")]
        struct FutureSubmit(Fixed<Intent>, #[wire(id = 2)] Option<u8>);
        let future = encode_payload(&FutureSubmit(withdrawal().0, Some(1)), LIMIT).unwrap();
        assert!(decode_payload::<Submit>(&future, LIMIT).is_ok());
        assert!(context().preview(&request(future)).is_err());
    }

    #[test]
    fn refuse_stale_fee_expiry_and_unauthorized_destination() {
        let mut ctx = context();
        let Submit(Fixed(i)) = withdrawal();
        ctx.fees = [3, 3];
        assert!(ctx.submit(i).is_err());
        let Submit(Fixed(mut i)) = withdrawal();
        i.expires = ctx.now;
        ctx.fees = [2, 3];
        assert!(ctx.submit(i).is_err());
        let Submit(Fixed(mut i)) = withdrawal();
        i.route = book::PULL;
        assert!(ctx.submit(i).is_err());
    }
    #[test]
    fn exact_replay_uses_the_retained_fee_and_all_signed_terms() {
        let mut ctx = context();
        ctx.now = 2000;
        ctx.fees = [99, 3];
        ctx.lookup = |owner, id| {
            (owner == Principal::from_slice(&[8]) && id == 1).then_some(book::Row {
                terms: book::Terms {
                    id,
                    route: book::WITHDRAW,
                    amount: 42,
                    fees: [2, 3],
                    expires: 1000,
                    zero_for_one: true,
                    custom: true,
                    sub: [0xab; 32],
                    ..Default::default()
                },
                ..Default::default()
            })
        };
        let Submit(Fixed(i)) = withdrawal();
        let Ok(Message::GenericDisplayMessage(text)) = ctx.submit(i).map(|f| f.render(None)) else {
            panic!("missing replay")
        };
        assert!(text.contains("Exact replay") && text.contains("40 atoms of token 0"));
        let Submit(Fixed(mut changed)) = withdrawal();
        changed.amount += 1;
        assert!(ctx.submit(changed).is_err());
        let Submit(Fixed(mut changed)) = withdrawal();
        changed.subaccount[0] = 0;
        assert!(ctx.submit(changed).is_err());
        ctx.caller = Principal::anonymous();
        let Submit(Fixed(i)) = withdrawal();
        assert!(ctx.submit(i).is_err());
    }
}
