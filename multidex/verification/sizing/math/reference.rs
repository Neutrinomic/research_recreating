//! Standalone two-leg sizing fixture. No custody or canister bindings.
use std::io::{self, BufRead, Write};

const CAP: u128 = 10u128.pow(28);

fn add_reduced(x: u128, y: u128, d: u128) -> (u128, u128) {
    if x >= d - y {
        (x - (d - y), 1)
    } else {
        (x + y, 0)
    }
}

// Exact Euclidean quotient and remainder, even for a full-width divisor.
fn scaled(a: u128, b: u128, d: u128) -> Option<(u128, u128)> {
    if d == 0 {
        return None;
    }
    if let Some(n) = a.checked_mul(b) {
        return Some((n / d, n % d));
    }
    let (unit, fraction) = (a / d, a % d);
    let (mut q, mut r) = (0u128, 0u128);
    for i in (0..b.ilog2() + 1).rev() {
        let bit = (b >> i) & 1;
        let (twice, c1) = add_reduced(r, r, d);
        let (next, c2) = add_reduced(twice, bit * fraction, d);
        q = q
            .checked_mul(2)?
            .checked_add(bit * unit)?
            .checked_add(c1 + c2)?;
        r = next;
    }
    Some((q, r))
}

fn round_up(a: u128, b: u128, d: u128) -> Option<u128> {
    let (q, r) = scaled(a, b, d)?;
    q.checked_add(u128::from(r != 0))
}

fn buy_limit(budget: u128, price: u128, scale: u128) -> Option<u128> {
    let g = budget - budget.checked_add(1)? / 1001;
    round_up(g.checked_add(1)?, scale, price)?.checked_sub(1)
}

fn sell_limit(need: u128, price: u128, scale: u128) -> Option<u128> {
    if need == 0 {
        return Some(0);
    }
    let g = need.checked_add((need - 1) / 999)?;
    round_up(g, scale, price)
}

#[derive(Clone, Copy)]
struct Maker {
    id: u128,
    price: u128,
    size: u128,
    previous: u128,
}

impl Maker {
    fn gross(self, amount: u128, scale: u128) -> Option<u128> {
        let (value, _) = scaled(amount, self.price, scale)?;
        (value <= CAP).then_some(value)
    }
}

fn net(g: u128) -> u128 {
    g - g / 1000
}
fn cost(g: u128) -> u128 {
    g + g / 1000
}

#[derive(Default)]
struct Leg {
    size: u128,
    cash: u128,
    fills: Vec<String>,
}

impl Leg {
    fn append(&mut self, maker: Maker, n: u128, scale: u128, sell: bool) -> Option<()> {
        let g = maker.gross(n, scale)?;
        if g == 0 {
            return None;
        }
        let tail = maker.size.checked_sub(maker.previous)?.checked_sub(n)?;
        let dust = if maker.gross(tail, scale)? == 0 {
            tail
        } else {
            0
        };
        self.size = self.size.checked_add(n)?;
        self.cash = self.cash.checked_add(if sell { net(g) } else { cost(g) })?;
        self.fills
            .push(format!("{}:{n}:{g}:{}:{dust}", maker.id, g / 1000));
        Some(())
    }
}

fn size(line: &str) -> Option<String> {
    let mut xs = line
        .split_ascii_whitespace()
        .map(|x| x.parse::<u128>().unwrap());
    let (ds, dt, authorized, floor, ceiling) =
        (xs.next()?, xs.next()?, xs.next()?, xs.next()?, xs.next()?);
    let (bids, asks, own) = (xs.next()?, xs.next()?, xs.next()?);
    if !(1..=CAP).contains(&authorized) || bids.checked_add(asks)? > 128 {
        return None;
    }
    let mut read = |count: u128| -> Option<Vec<Maker>> {
        (0..count)
            .map(|_| {
                let m = Maker {
                    id: xs.next()?,
                    price: xs.next()?,
                    size: xs.next()?,
                    previous: xs.next()?,
                };
                (m.price > 0 && m.size <= CAP && m.previous <= m.size).then_some(m)
            })
            .collect()
    };
    let (mut bids, mut asks) = (read(bids)?, read(asks)?);
    assert!(xs.next().is_none());
    bids.sort_unstable_by_key(|m| (u128::MAX - m.price, m.id));
    asks.sort_unstable_by_key(|m| (m.price, m.id));

    // The full source prefix determines the available budget. Record no
    // financial movement while finding the preferred terminal quantities.
    let mut prefix = Vec::new();
    let mut left = authorized;
    let mut budget = 0u128;
    for m in bids {
        if m.price < floor || left == 0 {
            break;
        }
        let n = (m.size - m.previous).min(left);
        if n == 0 {
            continue;
        }
        if m.id == own {
            break;
        }
        let g = m.gross(n, ds)?;
        if g == 0 {
            break;
        }
        prefix.push((m, n, net(g)));
        budget = budget.checked_add(net(g))?;
        left -= n;
    }
    let mut buy = Leg::default();
    for m in asks {
        if m.price > ceiling || buy.cash == budget || buy.size == CAP {
            break;
        }
        let available = (m.size - m.previous).min(CAP - buy.size);
        if available == 0 {
            continue;
        }
        if m.id == own {
            break;
        }
        let cash = budget.checked_sub(buy.cash)?;
        let full = m.gross(available, dt)?;
        let n = if cost(full) <= cash {
            available
        } else {
            buy_limit(cash, m.price, dt)?
        };
        if n == 0 || m.gross(n, dt)? == 0 {
            break;
        }
        buy.append(m, n, dt, false)?;
        if buy.size > CAP || buy.cash > budget {
            return None;
        }
        if n < available {
            break;
        }
    }
    let mut sell = Leg::default();
    for (m, available, funds) in prefix {
        if sell.cash >= buy.cash {
            break;
        }
        let need = buy.cash - sell.cash;
        // Even equality can oversell. Gross 999 and 1000 both yield 999.
        let n = if funds < need {
            available
        } else {
            sell_limit(need, m.price, ds)?
        };
        if n > available {
            return None;
        }
        sell.append(m, n, ds, true)?;
    }
    let residual = sell.cash.checked_sub(buy.cash)?;
    Some(format!(
        "{} {} {} {} {} {} [{}] [{}]",
        budget,
        buy.size,
        sell.size,
        buy.cash,
        sell.cash,
        residual,
        sell.fills.join(","),
        buy.fills.join(",")
    ))
}

fn main() -> io::Result<()> {
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        writeln!(out, "{}", size(&line?).unwrap_or_else(|| "range".into()))?;
    }
    out.flush()
}
