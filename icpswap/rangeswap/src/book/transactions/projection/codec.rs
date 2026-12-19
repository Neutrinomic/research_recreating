//! Wire envelopes identical to the Rust wrappers emitted for typed methods.
use super::super::{ACK_REQUEST, LIMIT, Page, State, Transaction};
use super::*;
use cdk_rsx::wire::{
    self,
    evolve::{self, Fixed},
};

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Export(Fixed<Page>);

#[derive(wire::upstream::Wire)]
#[wire(crate = "::cdk_rsx::wire::upstream")]
struct Echo(Fixed<Principal>, Fixed<u64>, Fixed<Vec<Transaction>>);

fn widest(owner: Principal) -> Transaction {
    // Include every optional payload simultaneously and use the widest
    // integer encodings, even where an actual operation cannot do so.
    let n = u64::MAX;
    let tick = i32::MIN;
    let leg = TransferLeg {
        asset: u8::MAX,
        state: u8::MAX,
        gross: n,
        fee: n,
        net: n,
        kept: n,
        block: Some(n),
        sent_at: n,
        memo: vec![255; 24],
        fee_refusals: u8::MAX,
    };
    let pair = TokenPair::from([n, n]);
    let commit = LpCommit {
        owner,
        lower: tick,
        upper: tick,
        before: vec![n; 2],
        after: vec![n; 2],
        approval_version: n,
        limit: tick,
        upper_order: true,
        placed: n,
        protocol0: n,
        protocol1: n,
        principal0: n,
        principal1: n,
        income0: n,
        income1: n,
        order_input: Some(pair.clone()),
        value_before: Some(pair),
    };
    let liquidity = LpDetail {
        op: u8::MAX,
        position: n,
        order: n,
        order_state: u8::MAX,
        automatic: true,
        lower: tick,
        upper: tick,
        desired0: n,
        desired1: n,
        minimum0: n,
        minimum1: n,
        liquidity: vec![n; 2],
        other: owner,
        limit: tick,
        order_arg: n,
        commit: Some(commit),
    };
    let record = Detail {
        owner,
        created: n,
        id: n,
        route: u8::MAX,
        zero_for_one: true,
        requested: n,
        minimum: n,
        partial: true,
        expires: n,
        fee0: n,
        fee1: n,
        subaccount: vec![255; 32],
        decision: u8::MAX,
        used: n,
        gross: n,
        fee: n,
        residual: n,
        tick,
        funding: leg.clone(),
        output: leg.clone(),
        refund: leg,
        market: Some(CommitMarket {
            tick,
            sqrt: vec![n; 3],
            active: vec![n; 2],
            tier: u32::MAX,
            spacing: tick,
        }),
        liquidity: Some(liquidity),
    };
    Transaction {
        sequence: u32::MAX,
        transaction: u32::MAX,
        record,
    }
}

#[test]
fn largest_page_and_exact_acknowledgement_fit_wire_limits() {
    let pool = Principal::from_slice(&[255; 29]);
    let creation = u64::MAX;
    let m = u32::MAX;
    let state = State {
        pool,
        creation,
        ledger0: pool,
        ledger1: pool,
        legacy_end: m,
        legacy_total: m,
        scanned: m,
        visible: m,
        completed: m,
        pending: m,
        acknowledged: m,
        paused: true,
    };
    assert_eq!(LIMIT, 100);
    let rows = vec![widest(pool); LIMIT as usize];
    let reply = Export(Fixed(Page {
        state,
        rows: rows.clone(),
    }));
    let bytes = evolve::with_encoded_payload(reply, wire::DEFAULT_LIMITS, <[u8]>::to_vec).unwrap();
    assert_eq!(bytes.len(), 87_938);
    let Export(Fixed(page)) = evolve::decode_payload(&bytes, wire::DEFAULT_LIMITS).unwrap();
    assert_eq!(page.state.pool, pool);
    assert_eq!(page.state.creation, creation);
    assert_eq!(page.rows, rows);
    let ack = Echo(Fixed(pool), Fixed(creation), Fixed(page.rows));
    let echo = evolve::encode_payload(&ack, ACK_REQUEST).unwrap();
    assert_eq!(echo.len(), 87_842);
    let Echo(Fixed(p), Fixed(c), Fixed(received)) =
        evolve::decode_payload(&echo, ACK_REQUEST).unwrap();
    assert_eq!((p, c, received), (pool, creation, rows));
    // At 101 the reducer must enforce the count limit. A maximum-width
    // 112-row request is already outside the 96 KiB Wire admission cap.
    let oversized = |n| Echo(Fixed(pool), Fixed(creation), Fixed(vec![widest(pool); n]));
    let extra = evolve::encode_payload(&oversized(101), ACK_REQUEST).unwrap();
    assert_eq!(extra.len(), 88_720);
    let Echo(_, _, Fixed(records)) = evolve::decode_payload(&extra, ACK_REQUEST).unwrap();
    assert!(records.len() > LIMIT as usize);
    let over_budget = evolve::encode_payload(&oversized(112), wire::DEFAULT_LIMITS).unwrap();
    assert_eq!(over_budget.len(), 98_378);
    assert!(matches!(
        evolve::decode_payload::<Echo>(&over_budget, ACK_REQUEST),
        Err(wire::Error::Limit(wire::LimitKind::Bytes))
    ));
}
