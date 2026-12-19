//! Disposable, local-only Candid ledger peer for RangeSwap PocketIC scenarios.
mod history;
mod state;

use candid::{CandidType, Nat, Principal};
use history::Receipt;
use ic_cdk::{api, call::Call, init, query, update};
use icrc_ledger_types::{
    icrc::generic_metadata_value::MetadataValue,
    icrc1::{
        account::Account,
        transfer::{Memo, TransferArg, TransferError},
    },
    icrc2::{
        allowance::{Allowance, AllowanceArgs},
        approve::{ApproveArgs, ApproveError},
        transfer_from::{TransferFromArgs, TransferFromError},
    },
    icrc3::blocks::{GetBlocksRequest, GetBlocksResult},
};
use state::{Fault, Ledger, Refusal, Tx};
use std::{cell::RefCell, marker::PhantomData};

thread_local! {
    static LEDGER: RefCell<Ledger> = RefCell::default();
}

#[init]
fn init(fee: u64) {
    LEDGER.with_borrow_mut(|ledger| ledger.fee = fee.into());
}

fn controller() -> Result<(), String> {
    api::is_controller(&api::msg_caller())
        .then_some(())
        .ok_or("controller required".into())
}

fn signed() -> Result<(), String> {
    (api::msg_caller() != Principal::anonymous())
        .then_some(())
        .ok_or("authenticated caller required".into())
}

#[update(guard = "controller")]
fn mint(to: Account, amount: Nat) {
    LEDGER.with_borrow_mut(|ledger| ledger.mint(to, amount));
}

#[update(guard = "controller")]
fn set_fee(fee: u64) {
    LEDGER.with_borrow_mut(|ledger| ledger.fee = fee.into());
}

#[update(guard = "controller")]
fn set_fault(mode: u8) {
    let fault = match mode {
        0 => Fault::None,
        1 => Fault::Refuse,
        2 => Fault::LoseReply,
        _ => ic_cdk::trap("unknown fault"),
    };
    LEDGER.with_borrow_mut(|ledger| ledger.next_fault = fault);
}

#[update(guard = "controller")]
fn set_delay(calls: u8) {
    LEDGER.with_borrow_mut(|ledger| ledger.next_delay = calls);
}

#[query]
fn icrc1_fee() -> Nat {
    LEDGER.with_borrow(|ledger| ledger.fee.clone())
}

#[query]
fn icrc1_total_supply() -> Nat {
    LEDGER.with_borrow(|ledger| ledger.supply.clone())
}

#[query]
fn icrc1_balance_of(account: Account) -> Nat {
    LEDGER.with_borrow(|ledger| ledger.balance(account))
}

#[query]
fn icrc1_name() -> String {
    "RangeSwap test token".into()
}

#[query]
fn icrc1_symbol() -> String {
    "TEST".into()
}

#[query]
fn icrc1_decimals() -> u8 {
    8
}

#[query]
fn icrc1_metadata() -> Vec<(String, MetadataValue)> {
    vec![
        ("icrc1:name".into(), icrc1_name().into()),
        ("icrc1:symbol".into(), icrc1_symbol().into()),
        ("icrc1:decimals".into(), (icrc1_decimals() as u64).into()),
        ("icrc1:fee".into(), icrc1_fee().into()),
    ]
}

#[query]
fn icrc1_minting_account() -> Option<Account> {
    None
}

#[derive(CandidType)]
struct Standard {
    name: String,
    url: String,
}

#[query]
fn icrc1_supported_standards() -> Vec<Standard> {
    ["ICRC-1", "ICRC-2"]
        .into_iter()
        .map(|name| Standard {
            name: name.into(),
            url: format!("https://github.com/dfinity/ICRC-1/blob/main/standards/{name}/README.md"),
        })
        .collect()
}

#[query]
fn icrc2_allowance(args: AllowanceArgs) -> Allowance {
    LEDGER.with_borrow(|ledger| ledger.allowance(args.account, args.spender, api::time()))
}

#[update(guard = "signed")]
fn icrc2_approve(args: ApproveArgs) -> Result<Nat, ApproveError> {
    let tx = Tx::approve(api::msg_caller(), args);
    LEDGER
        .with_borrow_mut(|ledger| ledger.apply(tx, api::time()))
        .map(|commit| commit.block)
        .map_err(Into::into)
}

#[update(guard = "signed", manual_reply = true)]
async fn icrc1_transfer(args: TransferArg) -> PhantomData<Result<Nat, TransferError>> {
    send(Tx::transfer(api::msg_caller(), args)).await
}

#[update(guard = "signed", manual_reply = true)]
async fn icrc2_transfer_from(
    args: TransferFromArgs,
) -> PhantomData<Result<Nat, TransferFromError>> {
    send(Tx::pull(api::msg_caller(), args)).await
}

async fn send<E: CandidType + From<Refusal>>(tx: Tx) -> PhantomData<Result<Nat, E>> {
    let applied = LEDGER.with_borrow_mut(|ledger| ledger.apply(tx, api::time()));
    let result: Result<Nat, E> = match applied {
        Err(err) => Err(err.into()),
        Ok(commit) => {
            // Self-calls yield after the effect. The saved reply is independent of
            // any later fault configuration or transfer processed during the wait.
            for _ in 0..commit.delay {
                Call::bounded_wait(api::canister_self(), "icrc1_fee")
                    .await
                    .unwrap();
            }
            if commit.lose_reply {
                // A trap here could roll back the debit. Send undecodable bytes.
                api::msg_reply(b"missing");
                return PhantomData;
            }
            Ok(commit.block)
        }
    };
    api::msg_reply(candid::encode_one(result).unwrap());
    PhantomData
}

#[query(guard = "signed")]
fn lookup_transfer(memo: Memo) -> Option<Receipt> {
    LEDGER.with_borrow(|ledger| ledger.history.lookup(api::msg_caller(), memo))
}

#[query]
fn icrc3_get_blocks(args: Vec<GetBlocksRequest>) -> GetBlocksResult {
    LEDGER.with_borrow(|ledger| ledger.history.page(args))
}

ic_cdk::export_candid!();

#[cfg(test)]
mod tests;
