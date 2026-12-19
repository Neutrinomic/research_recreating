//! A local, play-money SOL/ICPUSD exchange. Authority and IC time enter here.
//! The private recorded reducer never reads the ambient caller or the clock.
#![cfg_attr(not(target_family = "wasm"), allow(dead_code, unused_imports))]
#![feature(arbitrary_self_types_pointers)]
mod engine;
mod activity;
mod margin;

mod funding;
mod insurance;
mod oracle;
mod swap;
mod vault;

mod history;
mod root;
mod runtime;
mod venue;
mod workflows;

use cdk_rsx::{Principal, api};
use engine::*;

#[derive(Clone, Copy, cdk_rsx::WireType, serde::Serialize, serde::Deserialize)]
pub(crate) struct Action {
    who: Principal,
    op: u8,
    mode: u8,
    round: u64,
    key: u64,
    side: u8,
    amount: u64,
    price: u64,
    extra: u64,
    now: u64,
}

impl Action {
    fn grant(who: Principal) -> Self {
        Self {
            who,
            op: GRANT,
            mode: OPEN,
            round: 0,
            key: 0,
            side: 0,
            amount: 0,
            price: 0,
            extra: 0,
            now: 0,
        }
    }
}

#[cdk_rsx::dto]
pub struct Snapshot {
    pub mode: u8,
    pub round: u64,
    pub phase: u8,
    pub now: u64,
    pub end: u64,
    pub mark: u64,
    pub member: bool,
    pub player: u32,
    pub cash: u64,
    pub sol: u64,
    pub held_cash: u64,
    pub held_sol: u64,
    pub retired: u64,
    pub allowance: u64,
    pub maker_bps10: u16,
    pub taker_bps10: u16,
    pub level: u8,
    pub score: i64,
    pub orders: Vec<Order>,
    pub book: Vec<Quote>,
    pub standings: Vec<Row>,
    pub trades: Vec<Fill>,
}
#[cdk_rsx::dto]
pub struct Order {
    pub kind: u8,
    pub id: u64,
    pub key: u64,
    pub side: u8,
    pub quantity: u64,
    pub price: u64,
    pub filled: u64,
    pub remaining: u64,
    pub fee: u64,
    pub status: u8,
    pub created: u64,
    pub deadline_ns: u64,
}
#[cdk_rsx::dto]
pub struct Quote {
    pub side: u8,
    pub quantity: u64,
    pub price: u64,
}
#[cdk_rsx::dto]
pub struct Row {
    pub player: u32,
    pub rank: u32,
    pub score: i64,
}
#[cdk_rsx::dto]
pub struct Fill {
    pub id: u64,
    pub quantity: u64,
    pub price: u64,
    pub buyer: u32,
    pub seller: u32,
}

fn request(op: u8, mode: u8, round: u64, key: u64, side: u8, amount: u64, price: u64) -> u8 {
    extended_request(op, mode, round, key, side, amount, price, 0)
}

fn extended_request(
    op: u8,
    mode: u8,
    round: u64,
    key: u64,
    side: u8,
    amount: u64,
    price: u64,
    extra: u64,
) -> u8 {
    let who = api::msg_caller();
    if who == Principal::anonymous() {
        return 1;
    }
    // Operator actions have their own controller guards. They must never
    // double as an entrant's trading and enrolment path.
    if matches!(op, START | TICK | FINALIZE | NEXT | 71 | 83 | 90..=94) != api::is_controller(&who)
    {
        return 14;
    }
    let a = Action {
        who,
        op,
        mode,
        round,
        key,
        side,
        amount,
        price,
        extra,
        now: api::time(),
    };
    match runtime::submit(&a) {
        REPLAY => 0,
        code => code,
    }
}

#[cdk_rsx::query]
fn state(mode: u8) -> Snapshot {
    if mode > RANKED {
        panic!("unknown mode");
    }
    let who = api::msg_caller();
    let now = api::time();
    runtime::inspect(|d| snapshot(d, mode, who, now))
}

#[cdk_rsx::query]
fn previous_standings() -> Vec<Row> {
    runtime::inspect(|d| {
        d.previous
            .iter()
            .filter(|r| r.player != 0)
            .map(|r| Row {
                player: r.player,
                rank: r.rank,
                score: r.score,
            })
            .collect()
    })
}

#[cdk_rsx::update]
fn deposit(asset: u8, amount: u64, key: u64) -> u8 {
    request(DEPOSIT, OPEN, 0, key, asset, amount, 0)
}
#[cdk_rsx::update]
fn withdraw(mode: u8, round: u64, asset: u8, amount: u64, key: u64) -> u8 {
    request(WITHDRAW, mode, round, key, asset, amount, 0)
}
#[cdk_rsx::update]
fn join_round(round: u64) -> u8 {
    request(JOIN, RANKED, round, 0, 0, 0, 0)
}
#[cdk_rsx::update]
fn place(mode: u8, round: u64, key: u64, side: u8, quantity: u64, price: u64) -> u8 {
    request(PLACE, mode, round, key, side, quantity, price)
}
#[cdk_rsx::update]
fn cancel(mode: u8, round: u64, id: u64) -> u8 {
    request(CANCEL, mode, round, id, 0, 0, 0)
}
#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn start_round(round: u64, duration: u32) -> u8 {
    request(START, RANKED, round, 0, 0, duration.into(), 0)
}
#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn tick_market(mode: u8, round: u64, mark: u64) -> u8 {
    request(TICK, mode, round, 0, 0, 0, mark)
}
#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn finalize(round: u64, mark: u64) -> u8 {
    request(FINALIZE, RANKED, round, 0, 0, 0, mark)
}
#[cdk_rsx::update(guard = cdk_rsx::guards::controller)]
fn next_round(round: u64) -> u8 {
    request(NEXT, RANKED, round, 0, 0, 0, 0)
}

#[cdk_rsx::update]
fn place_until(
    mode: u8,
    round: u64,
    key: u64,
    side: u8,
    quantity: u64,
    price: u64,
    deadline_ns: u64,
) -> u8 {
    if deadline_ns == 0 {
        return 5;
    }
    extended_request(PLACE, mode, round, key, side, quantity, price, deadline_ns)
}
#[cdk_rsx::update]
fn place_immediate(
    mode: u8,
    round: u64,
    key: u64,
    side: u8,
    quantity: u64,
    price: u64,
    deadline_ns: u64,
    fok: bool,
) -> u8 {
    extended_request(
        if fok { FOK } else { MARKET },
        mode,
        round,
        key,
        side,
        quantity,
        price,
        deadline_ns,
    )
}

#[cdk_rsx::update]
fn place_post_only(
    mode: u8,
    round: u64,
    key: u64,
    side: u8,
    quantity: u64,
    price: u64,
    deadline_ns: u64,
) -> u8 {
    extended_request(POST, mode, round, key, side, quantity, price, deadline_ns)
}
