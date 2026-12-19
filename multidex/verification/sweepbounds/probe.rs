// Compiled after the original Ticket, Books, execute, sweep and packed definitions.
const START: u128 = 100_000_000_000;
const LOT: u128 = 100_000_000; // one test ckBTC

#[derive(Clone, Copy, PartialEq)]
struct Wallet {
    free: [u128; ASSETS],
    held: [u128; ASSETS],
    locked: [u128; ASSETS],
}

#[derive(Clone, Copy, Default)]
struct Data {
    users: [Wallet; 2],
    books: Books,
    vault: [u128; ASSETS],
    treasury: [u128; ASSETS],
}

impl Default for Wallet {
    fn default() -> Self {
        Self {
            free: [START; ASSETS],
            held: [0; ASSETS],
            locked: [0; ASSETS],
        }
    }
}

impl Data {
    fn user(&self, owner: u8) -> &Wallet {
        &self.users[usize::from(owner) - 1]
    }
    fn user_mut(&mut self, owner: u8) -> &mut Wallet {
        &mut self.users[usize::from(owner) - 1]
    }

    fn place(&mut self, owner: u8, side: u8, qty: u128, price: u128, end: u64, kind: u8) {
        let t = Ticket {
            owner,
            side,
            kind,
            asset: 1,
            amount: qty,
            price: price * PRICE,
            held: units::admit(1, side, qty, price * PRICE).unwrap(),
            status: RESTING,
            created_ns: if side == BUY { 2 } else { 1 },
            key: u64::from(self.books.count) + 1,
            deadline_ns: end,
            ..Default::default()
        };
        execute(self, t).unwrap();
    }
}

fn full_book(skip: usize) -> usize {
    let mut d = Data::default();
    // Cheap asks appear first. Even slots expire exactly at the sweep. Odd
    // slots belong to the buyer. Remaining asks alternate between 101 and 100.
    for i in 0..127 {
        if i < skip {
            let mine = i % 2 == 1;
            d.place(
                if mine { 1 } else { 2 },
                SELL,
                LOT,
                99,
                if mine { 0 } else { 2 },
                LIMIT,
            );
        } else {
            d.place(2, SELL, LOT, if i % 2 == 0 { 101 } else { 100 }, 0, LIMIT);
        }
    }
    sweep(&mut d, 1).unwrap();
    assert!(
        d.books
            .orders()
            .iter()
            .all(|t| t.status == RESTING && t.held == LOT)
    );
    sweep(&mut d, 2).unwrap();
    d.place(1, BUY, 128 * LOT, 101, 3, LIMIT);
    let b = &d.books;
    let n = 127 - skip;
    assert_eq!((b.count, b.fills as usize), (128, n));
    for (i, t) in b.orders()[..skip].iter().enumerate() {
        let status = if i % 2 == 0 { EXPIRED } else { CANCELLED };
        assert_eq!((t.status, t.held, t.filled), (status, 0, 0));
    }
    let mut gross = 0;
    let mut fills = b.trades[..n].iter();
    for parity in [1, 0] {
        let quote = if parity == 1 {
            100_000_000
        } else {
            101_000_000
        };
        for i in (skip..127).filter(|i| i % 2 == parity) {
            let f = fills.next().unwrap();
            assert_eq!(
                (f.maker as usize, f.taker, f.amount, f.gross),
                (i, 127, LOT, quote)
            );
            assert_eq!(f.at_ns, 2);
            let maker = b.orders[i];
            assert_eq!((maker.status, maker.held, maker.filled), (FILLED, 0, LOT));
            gross += quote;
        }
    }
    assert!(fills.next().is_none());
    let bought = n as u128 * LOT;
    let keep = (128 - n as u128) * 101_101_000;
    let bid = b.orders[127];
    assert_eq!((bid.status, bid.filled, bid.held), (RESTING, bought, keep));
    let after = START - gross - gross / 1000;
    let buyer = d.user(1);
    let seller = d.user(2);
    assert_eq!(
        (buyer.free[0], buyer.free[1]),
        (after - keep, START + bought)
    );
    assert_eq!((buyer.held[0], buyer.held[1]), (keep, 0));
    assert_eq!(
        (seller.free[0], seller.free[1]),
        (START + gross - gross / 2000, START - bought)
    );
    assert_eq!(seller.held, [0; ASSETS]);
    assert_eq!(d.vault[0] + d.treasury[0], gross / 1000 + gross / 2000);
    let mut p = d.packed();
    assert_eq!((p.books.count, p.books.fills), (1, 0));
    assert_eq!((p.books.orders[0].key, p.books.orders[0].held), (128, keep));
    assert!(p.users == d.users);
    sweep(&mut p, 3).unwrap();
    sweep(&mut p, 4).unwrap();
    assert_eq!(p.books.orders[0].status, EXPIRED);
    assert_eq!((p.user(1).held[0], p.user(1).free[0]), (0, after));
    n
}

fn packed_priority() {
    let mut d = Data::default();
    for i in 0..128 {
        let end = if [3, 73, 100].contains(&i) { 0 } else { 2 };
        d.place(2, SELL, LOT, if i == 100 { 99 } else { 100 }, end, LIMIT);
    }
    sweep(&mut d, 2).unwrap();
    let mut p = d.packed();
    assert_eq!(
        p.books.orders().iter().map(|t| t.key).collect::<Vec<_>>(),
        [4, 74, 101]
    );
    p.place(1, BUY, LOT + LOT / 2, 101, 0, LIMIT);
    let b = &p.books;
    assert_eq!((b.fills, b.trades[0].maker, b.trades[1].maker), (2, 2, 0));
    assert_eq!((b.orders[0].held, b.orders[1].held), (LOT / 2, LOT));
    assert_eq!((b.orders[2].status, b.orders[3].status), (FILLED, FILLED));
    assert_eq!(p.user(2).held[1], LOT + LOT / 2);
    assert_eq!(
        (p.user(1).free[0], p.user(1).held[0]),
        (START - 149_149_000, 0)
    );
}

fn skipped_prefix(tail: usize) {
    let mut d = Data::default();
    for _ in 0..127 - tail {
        d.place(1, SELL, LOT, 99, 0, LIMIT);
    }
    if tail == 1 {
        d.place(2, SELL, LOT, 100, 0, LIMIT);
    }
    d.place(1, BUY, LOT, 100, 3, LIMIT);
    assert_eq!(d.books.fills as usize, tail);
    assert!(
        d.books.orders()[..127 - tail]
            .iter()
            .all(|t| t.status == CANCELLED && t.held == 0 && t.filled == 0)
    );
    if tail == 1 {
        assert_eq!(d.books.trades[0].maker, 126);
        assert_eq!(d.books.orders[127].status, FILLED);
    } else {
        assert_eq!(d.books.orders[127].held, 100_100_000);
    }
    sweep(&mut d, 3).unwrap();
    assert!(d.users.iter().all(|w| w.held == [0; ASSETS]));
    let filled = tail as u128;
    assert_eq!(
        d.user(1).free[..2],
        [START - filled * 100_100_000, START + filled * LOT]
    );
    assert_eq!(
        d.user(2).free[..2],
        [START + filled * 99_950_000, START - filled * LOT]
    );
}

fn main() {
    assert_eq!(ORDERS, 128);
    let counts: Vec<_> = (0..128).map(full_book).collect();
    packed_priority();
    skipped_prefix(0);
    skipped_prefix(1);

    // At price 1, one quote atom buys 100 base atoms. The last 50
    // base atoms cannot stand as either a maker or taker remainder.
    for (sale, buy, tail) in [(150, 100, 0), (100, 150, 1)] {
        let mut d = Data::default();
        d.place(2, SELL, sale, 1, 0, LIMIT);
        d.place(1, BUY, buy, 1, 0, LIMIT);
        assert_eq!(d.books.fills, 1);
        assert_eq!(d.books.orders[tail].status, CANCELLED);
        assert_eq!(d.books.orders[1 - tail].status, FILLED);
        assert_eq!(d.user(1).free[..2], [START - 1, START + 100]);
        assert_eq!(d.user(2).free[..2], [START + 1, START - 100]);
        assert!(d.users.iter().all(|w| w.held == [0; ASSETS]));
    }

    let mut d = Data::default();
    d.place(1, SELL, LOT, 99, 0, LIMIT);
    d.place(2, SELL, LOT, 100, 0, LIMIT);
    let before = d.users;
    d.place(1, BUY, 2 * LOT, 101, 0, FOK);
    assert!(d.users == before);
    assert!(
        d.books.orders()[..2]
            .iter()
            .all(|t| t.status == RESTING && t.held == LOT)
    );
    assert_eq!((d.books.fills, d.books.orders[2].status), (0, KILLED));

    println!(
        r#"{{"fullBooks":{},"makerFills":{},"peakFills":{},"packedPriority":1,"selfBands":2,"dust":2,"killedFok":1}}"#,
        counts.len(),
        counts.iter().sum::<usize>(),
        counts.iter().max().unwrap()
    );
}
