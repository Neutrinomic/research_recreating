//! Check the exact pinned funding source before allocating a finite wallet
//! slot. These reads cannot credit a wallet. Only the transfer result or
//! matched ICRC-3 evidence may do that.
use crate::{book::*, ledger, record, root};
use candid::{CandidType, DecoderConfig, Nat, encode_one};
use cdk_rsx::{Principal, api, call::Call, wire};
use serde::Deserialize;

#[derive(CandidType, Copy, Clone)]
struct AccountArg {
    owner: Principal,
    subaccount: Option<[u8; 32]>,
}
#[derive(CandidType)]
struct AllowanceArgs {
    account: AccountArg,
    spender: AccountArg,
}
#[derive(CandidType, Deserialize)]
struct Allowance {
    allowance: Nat,
    expires_at: Option<u64>,
}

async fn read<T: CandidType + serde::de::DeserializeOwned>(
    bank: Principal,
    name: &'static str,
    arg: impl CandidType,
) -> Verdict<T> {
    let encoded = encode_one(arg).map_err(|_| INVALID)?;
    let result = Call::bounded_wait(bank, name)
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 2048,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(encoded)
        .await
        .map_err(|_| DISABLED)?;
    let mut limits = DecoderConfig::new();
    limits
        .set_decoding_quota(32768)
        .set_max_header_len(1024)
        .set_max_type_len(64)
        .set_skipping_quota(0)
        .set_full_error_message(false);
    candid::utils::decode_one_with_config(&result.into_bytes(), &limits).map_err(|_| DISABLED)
}

pub(crate) async fn inspect(owner: Principal, req: Request) -> Verdict<Funding> {
    let (bank, high) = root::read(|a| a.book().funding_start(owner, req, api::time()))?;
    if cdk_rsx::dispatch::is_paused() {
        return Err(BUSY);
    }
    let (balance, allowance, expires, fee) = if req.kind == STAGE {
        let (balance, fee) = ledger::staged_balance(bank, owner).await.ok_or(DISABLED)?;
        (balance, 0, None, fee)
    } else {
        let account = AccountArg {
            owner,
            subaccount: None,
        };
        let balance: Nat = read(bank, "icrc1_balance_of", account).await?;
        // Balance or allowance above the u64 domain is enough for any
        // supported transfer. No credits are derived from these bounds.
        let balance = balance.0.try_into().unwrap_or(u64::MAX);
        if balance < req.amount.checked_add(req.fee).ok_or(INVALID)? {
            return Err(INSUFFICIENT);
        }
        let spender = AccountArg {
            owner: api::canister_self(),
            subaccount: None,
        };
        let granted: Allowance =
            read(bank, "icrc2_allowance", AllowanceArgs { account, spender }).await?;
        let amount = granted.allowance.0.try_into().unwrap_or(u64::MAX);
        let fee = ledger::current_fee(bank).await.ok_or(DISABLED)?;
        (balance, amount, granted.expires_at, fee)
    };
    Ok(Funding {
        ledger: bank,
        owner,
        route: req.kind,
        high,
        fee,
        balance,
        allowance,
        expires,
    })
}

#[cdk_rsx::update]
async fn refresh_manager_fee() -> u8 {
    let caller = api::msg_caller();
    let before = root::read(|a| a.book().metadata());
    if !valid(caller) || (caller != before.governance && !api::is_controller(&caller)) {
        return UNAUTHORIZED;
    }
    if cdk_rsx::dispatch::is_paused() {
        return BUSY;
    }
    let Some(fee) = ledger::current_fee(before.ledger).await else {
        return DISABLED;
    };
    record(Action::Govern(
        Authority {
            caller,
            controller: api::is_controller(&caller),
        },
        Admin::Fee {
            ledger: before.ledger,
            revision: before.changes,
            fee,
        },
    ))
}
