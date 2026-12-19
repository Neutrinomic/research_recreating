// Drive the real recorded Council owner, including the quota child. Every edge
// starts with a new Store and replays its prefix. Frozen stake value 9 = 11.25
// CIV. The title is an independent, public tag of the second lock at filing.
use super::*;
use ballot::Change as Poll;
use membership::{Change as Member, Edit};

#[allow(dead_code, unused_imports)]
mod graph {
    include!(env!("CDK_RSX_GRAPH_HELPER"));
}

const T: u64 = 10;
const NET: u64 = 2 * UNIT - 20_000;

fn owner(i: u64) -> Principal {
    Principal::from_slice(&[i as u8, 2])
}

fn fresh() -> Network {
    let id = |n| Principal::from_slice(&[0, 0, 0, 0, 0, 0, 0, n, 1, 1]);
    let c = Config {
        governance: id(1),
        swap: id(2),
        root: id(3),
        icp: id(4),
        token: id(5),
        apps: vec![],
        opens: 1,
        closes: 100,
        pool: 2 * (MIN_STAKE + 10_000),
        reserve: 100 * UNIT,
        min_raise: UNIT,
        min_buyers: 2,
        min_bid: UNIT,
        max_bid: UNIT,
        cap: 2 * UNIT,
        icp_fee: 10_000,
        token_fee: 10_000,
    };
    let c = Network::fresh(c, Some(id(6))).unwrap();
    root::reset_for_graph(c.clone());
    c
}

fn scale(n: u64, unit: u64) -> u64 {
    assert_eq!(n % unit, 0);
    n / unit
}

fn longer() -> bool {
    select(|d| neuron_of(d, 2)).is_some_and(|n| n.delay == 2 * YEAR)
}

fn project(_: &Network) -> Vec<i32> {
    let s = stats();
    let (written, due) = crate::audit::council_counters();
    let mut row = [
        s.neurons,
        s.live as u64,
        longer() as u64,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        scale(s.fee, UNIT),
        s.revision,
        0,
        0,
        written,
        due,
    ];
    if let Some(p) = proposal(1) {
        row[3] = match p.status.as_str() {
            "Building" => 1,
            "Open" => 2,
            "Adopted" => 3,
            "Rejected" => 4,
            "Executed" => 5,
            _ => panic!("unexpected status"),
        };
        row[4] = p.title.parse().unwrap();
        let seats = select(|d| {
            (1..=p.cursor)
                .filter_map(|id| slot_of(d, 1, id))
                .collect::<Vec<_>>()
        });
        let unit = UNIT * 5 / 4;
        if row[3] >= 2 {
            assert_eq!(seats.len(), 2);
            assert_eq!(
                (seats[0].owner, seats[0].power, seats[0].vote),
                (owner(1), 9 * unit, 1)
            );
            assert_eq!((seats[1].owner, seats[1].power), (owner(2), row[4] * unit));
            row[5] = seats[1].vote.into();
        } else {
            assert!(seats.is_empty());
        }
        row[6] = scale(p.total, unit);
        row[7] = scale(p.yes, unit);
        row[8] = scale(p.no, unit);
        row[9] = p.supporters;
        let proposer = select(|d| neuron_of(d, 1)).unwrap();
        row[12] = scale(proposer.held, UNIT);
        row[13] = scale(proposer.fees, UNIT);
    }
    row.map(|n| i32::try_from(n).unwrap()).to_vec()
}

fn step(c: &mut Network, op: &i32) -> (graph::Outcome, Vec<i32>) {
    let member = |m| commit(Command::Member(m)).map(|_| ());
    let result = match *op {
        1 => member(Member::Register {
            config: c.clone(),
            actor: c.swap,
            owner: owner(stats().neurons + 1),
            amount: MIN_STAKE,
            balance: MIN_STAKE,
            at: T,
        }),
        2 => member(Member::Activate {
            config: c.clone(),
            actor: c.swap,
            count: 2,
            net: NET,
            icp: NET,
            civ: c.reserve,
            at: T,
        }),
        3 => ballot::dispatch(Poll::Submit {
            id: 1,
            owner: owner(1),
            at: T,
            title: (9 + u64::from(longer())).to_string(),
            action: Action::ChangeFee {
                revision: 0,
                fee: 2 * UNIT,
            },
            config: c.clone(),
        }),
        4 => member(Member::Edit {
            owner: owner(2),
            edit: Edit::Extend(2 * YEAR),
            at: T,
        }),
        5 | 12 => ballot::dispatch(Poll::Scan {
            id: 1,
            cursor: u64::from(*op == 12),
            at: T,
        }),
        6..=8 => ballot::dispatch(Poll::Vote {
            id: 1,
            owner: owner(if *op == 8 { 3 } else { 2 }),
            yes: *op != 7,
            at: T,
        }),
        9 => ballot::dispatch(Poll::Close {
            id: 1,
            at: T + 5 * DAY,
        }),
        10 | 11 => commit(Command::Policy(policy::Change::Fee {
            id: 1,
            at: T + (if *op == 10 { 5 } else { 6 }) * DAY,
            transfer_fee: c.token_fee,
        }))
        .map(|_| ()),
        _ => unreachable!(),
    };
    if result.is_ok() {
        (graph::Outcome::Commit, vec![1])
    } else {
        (graph::Outcome::Refusal, vec![0])
    }
}

#[test]
fn civic_council_graph() {
    graph::explore(
        fresh,
        &(1..=12).collect::<Vec<_>>(),
        |op| vec![*op],
        project,
        step,
    );
}
