//! Read the pinned source before spending an admission slot. No evidence
//! from these reads can credit a balance or mark a ledger transfer as paid.
use crate::{Terms, book, ledger, root};
use candid::{CandidType, DecoderConfig, Nat, encode_one};
use cdk_rsx::{Principal, api, call::Call, dispatch, wire};
use serde::Deserialize;

#[derive(Clone, Copy, CandidType)]
struct Account {
    owner: Principal,
    subaccount: Option<[u8; 32]>,
}
#[derive(CandidType)]
struct AllowanceArgs {
    account: Account,
    spender: Account,
}
#[derive(CandidType, Deserialize)]
struct Grant {
    allowance: Nat,
    expires_at: Option<u64>,
}

async fn read<T: CandidType + serde::de::DeserializeOwned>(
    id: Principal,
    method: &str,
    arg: impl CandidType,
) -> Option<T> {
    let reply = Call::bounded_wait(id, method)
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 2048,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(encode_one(arg).ok()?)
        .await
        .ok()?;
    let mut limits = DecoderConfig::new();
    limits
        .set_decoding_quota(32768)
        .set_max_header_len(1024)
        .set_max_type_len(64)
        .set_skipping_quota(0)
        .set_full_error_message(false);
    candid::utils::decode_one_with_config(&reply.into_bytes(), &limits).ok()
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Source {
    ledger: Principal,
    epoch: u64,
    high: u64,
    staged: bool,
}

fn source(owner: Principal, t: Terms) -> Result<Source, u8> {
    root::read(|app| {
        let b = app.book();
        // An identical accepted request returns OK even if the ledger
        // is offline or the balance and allowance are now zero.
        if let Err(code) = b.check(
            owner,
            t,
            api::time(),
            app.history().stats(0)?.expect("history").next_index,
        )? {
            return Ok(Err(code));
        }
        if dispatch::is_paused() {
            return Ok(Err(book::POLICY));
        }
        let ledger = b.config()?.0[t.input()];
        let staged = matches!(t.route, book::STAGED | book::DEPOSIT);
        if staged && app.recovery().pending_return(owner, ledger, t.input())? {
            return Ok(Err(book::BUSY));
        }
        Ok(Ok(Source {
            ledger,
            epoch: b.epoch()?,
            high: b.balances(owner)?.high,
            staged,
        }))
    })
}

async fn covers(source: Source, owner: Principal, t: Terms) -> Option<bool> {
    let vault = Account {
        owner: root::source(),
        subaccount: None,
    };
    let account = if source.staged {
        Account {
            subaccount: Some(ledger::staged(owner)),
            ..vault
        }
    } else {
        Account {
            owner,
            subaccount: None,
        }
    };
    let gross = Nat::from(if t.route == book::DEPOSIT {
        t.amount
    } else {
        t.amount.checked_add(t.fees[t.input()])?
    });
    let balance: Nat = read(source.ledger, "icrc1_balance_of", account).await?;
    if balance < gross {
        return Some(false);
    }
    if source.staged {
        return Some(true);
    }
    let grant: Grant = read(
        source.ledger,
        "icrc2_allowance",
        AllowanceArgs {
            account,
            spender: vault,
        },
    )
    .await?;
    Some(grant.allowance >= gross && grant.expires_at.is_none_or(|at| at > api::time()))
}

pub(crate) async fn admit(owner: Principal, t: Terms) -> u8 {
    if t.funded() {
        let before = match source(owner, t) {
            Ok(binding) => binding,
            Err(code) => return code,
        };
        let observed = covers(before, owner, t).await;
        // A concurrent replay takes precedence over a stale negative read.
        match source(owner, t) {
            Err(code) => return code,
            Ok(current) if before != current => return book::BUSY,
            _ => {}
        }
        match observed {
            None => return book::BUSY,
            Some(false) => return book::INSUFFICIENT,
            Some(true) => {}
        }
    }
    // No await from the last eligibility check through reservation.
    root::submit(owner, t, api::time())
}
