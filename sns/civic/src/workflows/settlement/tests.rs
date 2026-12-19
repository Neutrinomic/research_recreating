//! Exercise the generated Takt interpreter and actual Store reducers. A native
//! test supplies the IC sender on holds and injects peer replies at the tickets.
//! The installed archive scenario separately checks ledger calls and proofs.
use super::*;
use crate::{
    funds::{Flow, Intent},
    ledger,
    types::{Network, UNIT},
};
use cdk_rsx_takt::{HandlerTicket, Reply, Run};

const NOW: u64 = 20_000_000_000;

fn pump() -> Option<HandlerTicket> {
    root::with(|app| {
        let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
        for _ in 0..24 {
            match app.settlements().run_one(&workflow, NOW)? {
                Run::Progress => {}
                Run::Idle => return Ok(None),
                Run::Handler(ticket) => return Ok(Some(ticket)),
                Run::Call(_) => panic!("unexpected direct call"),
            }
        }
        panic!("no remote stage or pause within bounded work");
    })
}

fn reply(ticket: HandlerTicket, value: Reply<Progress, Error>) {
    root::with(|app| {
        assert!(app.settlements().handler_reply(&ticket, value, NOW)?);
        assert!(app.settlements().handler_exit(&ticket)?);
        Ok(())
    });
}

fn hold(cfg: &Network, execution: u64, id: u64, intent: Intent) {
    let hold = funds::Command::Hold {
        id,
        flow: Flow::Settlement(execution),
        sender: cfg.swap,
        cfg: cfg.clone(),
        intent,
        paired: false,
        now_ns: NOW,
    };
    root::with(|app| app.funds().dispatch(app.audit(), &hold)).unwrap();
}

fn record(execution: u64, id: u64, block: u64) {
    root::with(|app| {
        app.funds()
            .finish(app.audit(), id, Flow::Settlement(execution), Some(block))
    })
    .unwrap();
    apply_proof(execution, id, block, NOW);
}

#[test]
fn ambiguous_settlement_resumes_only_the_matching_stage_once() {
    let p = |n| Principal::from_slice(&[n, 1]);
    let c = Network::from(crate::types::Config {
        governance: p(1),
        swap: p(2),
        root: p(3),
        token: p(4),
        icp: p(5),
        apps: vec![],
        opens: 10,
        closes: 20,
        pool: 1000 * UNIT,
        reserve: 200 * UNIT,
        min_raise: 2 * UNIT,
        min_buyers: 2,
        min_bid: UNIT,
        max_bid: 2 * UNIT,
        cap: 4 * UNIT,
        token_fee: 10_000,
        icp_fee: 10_000,
    });
    root::reset_for_role(c.clone(), c.swap);
    let owner = p(9);
    let dispatch = |cmd| root::with(|app| app.swap().dispatch(app.audit(), &cmd)).unwrap();
    dispatch(Command::Open {
        terms: (&c).into(),
        now: c.opens,
    });
    for owner in [owner, p(10)] {
        dispatch(Command::Bid {
            owner,
            epoch: 1,
            now: 12,
            balance: UNIT,
        });
    }
    assert!(begin(owner).is_err());
    dispatch(Command::Close {
        terms: (&c).into(),
        epoch: 1,
        now: c.closes,
        buyers: 2,
        commit: true,
    });
    let id = root::with(|app| {
        let workflow = generated::Workflow::new(Operations::new(app.services(), app.scope()));
        app.settlements()
            .send(&workflow, Progress::Bid(Bid { owner }), NOW, 0)
    })
    .unwrap();
    dispatch(Command::Admit {
        owner,
        execution: id,
    });
    hold(
        &c,
        id,
        1,
        operations::funding_intent(&c, owner, UNIT, 2 * UNIT),
    );
    assert_eq!(begin(owner), Ok(id));
    assert_eq!(inspect(id).unwrap().status, "Pending");
    let fund = pump().unwrap();
    reply(fund, Reply::Unknown);
    assert!(pump().is_none());
    let first = inspect(id).unwrap();
    assert_eq!(first.status, "Blocked");
    assert_eq!(first.stage, "Fund");
    assert_eq!(first.operation_id, Some(1));
    assert_eq!(
        root::with(|app| app.settlements().retry_execution(id, NOW)),
        Err(Problem::UnsafeRetry)
    );
    // A caller-supplied block without a stored matching receipt is insufficient.
    apply_proof(id, 1, 7, NOW);
    assert!(pump().is_none());
    record(id, 1, 7);
    let register = pump().unwrap();
    let stake = c.pool / 2 - c.token_fee;
    assert_eq!(root::read(|app| app.swap().buyer(owner)).stake, stake);
    reply(register, Reply::Unknown);
    assert!(pump().is_none());
    assert_eq!(inspect(id).unwrap().stage, "Register");
    root::with(|app| app.settlements().retry_execution(id, NOW)).unwrap();
    let retry = pump().unwrap();
    assert_eq!(retry.context.attempt, 2);
    reply(
        retry,
        Reply::Ok(Progress::Registered(Registered {
            stake: Stake { owner, stake },
            neuron: 1,
        })),
    );
    // Simulate an existing, exactly matching reservation. AuthorizeSweep
    // must use that hold without creating a third debit.
    hold(
        &c,
        id,
        2,
        Intent {
            key: funds::Route::Sweep(owner),
            ledger: c.icp,
            from: ledger::escrow(owner),
            to: c.governance,
            sub: vec![],
            gross: UNIT,
            fee: c.icp_fee,
            deadline: u64::MAX,
        },
    );
    let collect = pump().unwrap();
    reply(collect, Reply::Unknown);
    assert!(pump().is_none());
    apply_proof(id, 1, 7, NOW);
    assert!(pump().is_none());
    assert_eq!(inspect(id).unwrap().stage, "Collect");
    assert_eq!(inspect(id).unwrap().operation_id, Some(2));
    assert_eq!(root::read(|app| app.swap().sale()).settled, 0);
    record(id, 2, 9);
    assert!(pump().is_none());
    assert_eq!(inspect(id).unwrap().status, "Settled");
    assert_eq!(root::read(|app| app.swap().sale()).settled, 1);
    root::with(|app| app.settlements().forget_execution(id)).unwrap();
    assert_eq!(inspect(id).unwrap().neuron, 1);
    assert_eq!(begin(owner), Ok(id));
    assert_eq!(
        root::read(|app| Ok(app.history().stats(2)?.unwrap().next_index)),
        8
    );
    assert_eq!(
        root::read(|app| Ok(app.history().stats(3)?.unwrap().next_index)),
        4
    );
}
