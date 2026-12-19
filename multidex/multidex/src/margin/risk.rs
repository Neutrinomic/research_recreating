//! Mark-triggered risk sweep for two-token pools. All calculations here use
//! the same accepted mark. No calls to another actor can split a transfer.
use super::*;

const WITH_PENALTY: u64 = 105_000_000;

pub(super) fn trigger(p: &Pool) -> (u8, u64) {
    let held = floor(p.sol, LTV);
    let owed = ceil(p.debt[1], MAINTENANCE);
    let maintenance = ceil(p.debt[0], MAINTENANCE);
    if held > owed && maintenance > p.cash {
        (1, div(maintenance - p.cash, UNIT, held - owed, true))
    } else if held < owed {
        (
            2,
            div(p.cash.saturating_sub(maintenance), UNIT, owed - held, false),
        )
    } else {
        (0, 0)
    }
}

struct Leg {
    debt: u8,
    collateral: u8,
    seized: u64,
    kept: u64,
    repaid: u64,
    penalty: u64,
}
fn plan(p: &Pool, mark: u64) -> Option<Leg> {
    let debt = u8::from(ceil(p.debt[1], mark) > p.debt[0]);
    let target = ceil(p.debts(mark), INITIAL);
    let deficit = target.saturating_sub(p.collateral(mark));
    let price = |asset| if asset == 0 { UNIT } else { mark };
    // Prefer same-token collateral. Dust must not hide a second leg.
    for collateral in [debt, 1 - debt] {
        let weight = if collateral == 0 { UNIT } else { LTV };
        let denominator = div(INITIAL, UNIT, WITH_PENALTY, false) - weight;
        let seize_value = div(deficit, UNIT, denominator, true);
        let seized = div(seize_value, UNIT, price(collateral), true).min(p.holding(collateral));
        let gross = if collateral == debt {
            seized
        } else {
            div(floor(seized, price(collateral)), UNIT, price(debt), false)
        };
        let repaid = div(gross, UNIT, WITH_PENALTY, false).min(p.debt[debt as usize]);
        if repaid == 0 {
            continue;
        }
        let penalty = floor(repaid, WITH_PENALTY - UNIT);
        let kept = if collateral == debt {
            repaid + penalty
        } else {
            div(
                ceil(repaid + penalty, price(debt)),
                UNIT,
                price(collateral),
                true,
            )
            .min(seized)
        };
        return Some(Leg {
            debt,
            collateral,
            seized,
            kept,
            repaid,
            penalty,
        });
    }
    None
}

// Repay the two compatible loans at mid, crediting both actual tokens to
// the lender. The matched portion incurs no penalty or exchange fee.
fn net(s: &mut State, seller: usize, buyer: usize, mark: u64, now: u64) -> Result<(), u8> {
    let mut a = s.pools[seller];
    let mut b = s.pools[buyer];
    if a.health(mark) >= MAINTENANCE || b.health(mark) >= MAINTENANCE {
        return Ok(());
    }
    let (Some(sell), Some(buy)) = (plan(&a, mark), plan(&b, mark)) else {
        return Ok(());
    };
    if (sell.debt, sell.collateral, buy.debt, buy.collateral) != (0, 1, 1, 0) {
        return Ok(());
    }
    let qty = sell
        .seized
        .min(div(buy.seized.min(a.debt[0]), UNIT, mark, false))
        .min(b.debt[1]);
    let cash = floor(qty, mark);
    if cash == 0 || qty == 0 {
        return Ok(());
    }
    let (long, short) = (a.size(), b.size());
    a.sol -= qty;
    a.debt[0] -= cash;
    a.accrued[0] = now;
    b.cash -= cash;
    b.debt[1] -= qty;
    b.accrued[1] = now;
    a.recovered += cash;
    b.recovered += cash;
    a.account_fill(long, mark)?;
    b.account_fill(short, mark)?;
    s.lender_sol += qty;
    s.lender_cash += cash;
    s.pools[seller] = a;
    s.pools[buyer] = b;
    Ok(())
}

fn absorb(d: &mut Data, i: usize, mark: u64, now: u64) -> Result<(), u8> {
    let p = &mut d.margin.pools[i];
    let residual = p.debts(mark);
    p.written_off = residual;
    p.debt = [0; 2];
    p.accrued = [now; 2];
    crate::insurance::margin_absorb(d, residual)?;
    Ok(())
}

fn seize(d: &mut Data, i: usize, mark: u64, now: u64, budget: usize) -> Result<(), u8> {
    if d.margin.pools[i].health(mark) >= MAINTENANCE {
        return Ok(());
    }
    let prior = d.margin.pools[i].size();
    for _ in 0..budget {
        let p = &mut d.margin.pools[i];
        if p.health(mark) >= INITIAL {
            break;
        }
        let Some(leg) = plan(p, mark) else {
            // Exhaustion is distinct from hitting the bounded sweep budget.
            absorb(d, i, mark, now)?;
            break;
        };
        let idx = leg.debt as usize;
        let debt_price = if leg.debt == 0 { UNIT } else { mark };
        if leg.collateral == 0 {
            p.cash -= leg.kept;
            d.margin.lender_cash += leg.kept;
        } else {
            p.sol -= leg.kept;
            d.margin.lender_sol += leg.kept;
        }
        p.debt[idx] -= leg.repaid;
        p.accrued[idx] = now;
        p.recovered += floor(leg.repaid, debt_price);
        let penalty = floor(leg.penalty, debt_price);
        p.penalty += penalty;
        // Never charge an isolated lending loss against LP vault assets.
        crate::insurance::margin_penalty(d, penalty)?;
    }
    let p = &mut d.margin.pools[i];
    let estimate = if prior > 0 {
        floor(mark, 95_000_000)
    } else {
        floor(mark, WITH_PENALTY)
    };
    p.account_fill(prior, estimate)
}

pub(super) fn sweep(d: &mut Data, now: u64) -> Result<(), u8> {
    let mark = d.markets[0].mark;
    let mut affected = Vec::new();
    for (i, p) in d.margin.pools.iter_mut().enumerate() {
        if p.owner == 0 || p.health(mark) >= MAINTENANCE {
            continue;
        }
        p.liquidated = now;
        p.recovered = 0;
        p.penalty = 0;
        p.written_off = 0;
        for o in &mut p.orders {
            if o.active() {
                o.finish(5, 6)
            }
        }
        affected.push(i);
    }
    for &seller in &affected {
        if d.margin.pools[seller].debt[0] == 0 {
            continue;
        }
        for &buyer in &affected {
            if seller != buyer && d.margin.pools[buyer].debt[1] > 0 {
                net(&mut d.margin, seller, buyer, mark, now)?;
            }
        }
    }
    for i in affected {
        seize(d, i, mark, now, 8)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_boundary_refunds_and_priority() {
        let mut d = Box::new(Data::default());
        let mark = d.markets[0].mark;
        let p = &mut d.margin.pools[0];
        p.owner = 1;
        p.cash = 115;
        p.debt[0] = 100;
        assert_eq!(p.health(mark), MAINTENANCE);
        sweep(&mut d, SECOND).unwrap();
        assert_eq!(d.margin.pools[0].liquidated, 0);
        let p = &mut d.margin.pools[0];
        for (atoms, paid, penalty) in [(20, 19, 0), (21, 20, 1)] {
            p.cash = atoms;
            let l = plan(p, mark).unwrap();
            assert_eq!(
                (l.seized, l.kept, l.repaid, l.penalty),
                (atoms, paid + penalty, paid, penalty)
            );
        }
        p.cash = 1;
        p.sol = 1;
        p.debt[0] = 300;
        assert_eq!(plan(p, mark).unwrap().collateral, 1);
        seize(&mut d, 0, mark, SECOND, 1).unwrap();
        assert_eq!(d.margin.pools[0].written_off, 0);
        assert!(d.margin.pools[0].debt[0] > 0);
        seize(&mut d, 0, mark, SECOND, 8).unwrap();
        assert!(d.margin.pools[0].written_off > 0);
        assert_eq!(d.margin.pools[0].debt[0], 0);
    }
    #[test]
    fn offsetting_legs_do_not_pay_penalties_or_move_wallets() {
        let mut d = Box::new(Data::default());
        d.margin.pools[0] = Pool {
            owner: 1,
            sol: UNIT,
            debt: [100 * UNIT, 0],
            ..Default::default()
        };
        d.margin.pools[1] = Pool {
            owner: 2,
            cash: 100 * UNIT,
            debt: [0, UNIT],
            ..Default::default()
        };
        let before = (d.margin.lender_sol, d.margin.lender_cash);
        sweep(&mut d, SECOND).unwrap();
        for p in &d.margin.pools[..2] {
            assert_eq!(
                (p.debt, p.penalty, p.written_off, p.recovered),
                ([0; 2], 0, 0, 100 * UNIT)
            );
            assert_eq!(p.size(), 0);
        }
        assert_eq!(
            (d.margin.lender_sol, d.margin.lender_cash),
            (before.0 + UNIT, before.1 + 100 * UNIT)
        );
    }
}
