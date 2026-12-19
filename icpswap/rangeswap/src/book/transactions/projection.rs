//! Private transaction detail. Keep only facts the immutable operation row
//! cannot answer. Read neither live positions nor the current pool price when
//! exporting, including on an acknowledgement replay after a later trade.
use crate::{
    amm,
    book::{self, Row},
    liquidity::limbs,
    positions,
};
use cdk_rsx::Principal;
use cdk_rsx_collections::nyxus::Map;
use cdk_rsx_engine_nyxus::NyxusData;

#[cfg(test)]
mod codec;

#[repr(C)]
#[derive(Default, NyxusData)]
pub(super) struct Snapshots {
    markets: Map<u32, MarketAtCommit>,
    positions: Map<u32, PositionAtCommit>,
}

#[repr(C)]
#[derive(NyxusData)]
struct MarketAtCommit {
    active: u128,
    sqrt: amm::Price,
    tick: i32,
    tier: u32,
    spacing: i32,
}

#[repr(C)]
#[derive(NyxusData)]
struct PositionAtCommit {
    before: u128,
    after: u128,
    protocol: [u64; 2],
    approval_version: u64,
    placed: u64,
    lower: i32,
    upper: i32,
    limit: i32,
    owner: Principal,
    upper_order: bool,
    was_locked: bool,
}

const _: () = assert!(size_of::<MarketAtCommit>() <= 64 && size_of::<PositionAtCommit>() <= 112);

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Detail {
    pub owner: Principal,
    pub created: u64,
    pub id: u64,
    pub route: u8,
    pub zero_for_one: bool,
    pub requested: u64,
    pub minimum: u64,
    pub partial: bool,
    pub expires: u64,
    pub fee0: u64,
    pub fee1: u64,
    pub subaccount: Vec<u8>,
    pub decision: u8,
    pub used: u64,
    pub gross: u64,
    pub fee: u64,
    pub residual: u64,
    /// Original row tick, which can still be the admission tick on a refund.
    pub tick: i32,
    pub funding: TransferLeg,
    pub output: TransferLeg,
    pub refund: TransferLeg,
    pub market: Option<CommitMarket>,
    pub liquidity: Option<LpDetail>,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TransferLeg {
    pub asset: u8,
    pub state: u8,
    pub gross: u64,
    /// Signed fee for an existing leg. It is charged only on payment.
    pub fee: u64,
    pub net: u64,
    pub kept: u64,
    pub block: Option<u64>,
    pub sent_at: u64,
    pub memo: Vec<u8>,
    pub fee_refusals: u8,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CommitMarket {
    pub tick: i32,
    pub sqrt: Vec<u64>,
    pub active: Vec<u64>,
    pub tier: u32,
    pub spacing: i32,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LpDetail {
    pub op: u8,
    pub position: u64,
    pub order: u64,
    pub order_state: u8,
    pub automatic: bool,
    pub lower: i32,
    pub upper: i32,
    pub desired0: u64,
    pub desired1: u64,
    pub minimum0: u64,
    pub minimum1: u64,
    pub liquidity: Vec<u64>,
    pub other: Principal,
    pub limit: i32,
    pub order_arg: u64,
    pub commit: Option<LpCommit>,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LpCommit {
    /// Prior owner, or the first owner at mint. May differ from the
    /// transaction actor on a delegated transfer.
    pub owner: Principal,
    pub lower: i32,
    pub upper: i32,
    pub before: Vec<u64>,
    pub after: Vec<u64>,
    pub approval_version: u64,
    pub limit: i32,
    pub upper_order: bool,
    pub placed: u64,
    pub protocol0: u64,
    pub protocol1: u64,
    pub principal0: u64,
    pub principal1: u64,
    pub income0: u64,
    pub income1: u64,
    pub order_input: Option<TokenPair>,
    pub value_before: Option<TokenPair>,
}

#[cdk_rsx::dto]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TokenPair {
    pub amount0: u64,
    pub amount1: u64,
}

impl From<[u64; 2]> for TokenPair {
    fn from([amount0, amount1]: [u64; 2]) -> Self {
        Self { amount0, amount1 }
    }
}

impl Snapshots {
    pub(super) fn capture_lp(
        &mut self,
        slot: u32,
        before: Option<positions::Position>,
        after: Option<positions::Position>,
        old_protocol: [u64; 2],
        new_protocol: [u64; 2],
    ) {
        // A mint has only an after image. A full burn has only a before
        // image. Neither the approver nor the worker becomes the owner.
        let p = after.or(before).expect("committed position");
        let snapshot = PositionAtCommit {
            before: before.map_or(0, |p| p.liquidity),
            after: after.map_or(0, |p| p.liquidity),
            protocol: std::array::from_fn(|i| {
                new_protocol[i]
                    .checked_sub(old_protocol[i])
                    .expect("LP protocol accrual")
            }),
            approval_version: p.approval_version,
            placed: p.placed,
            lower: p.lower,
            upper: p.upper,
            limit: p.limit,
            owner: before.unwrap_or(p).owner,
            upper_order: p.upper_order,
            was_locked: before.is_some_and(|p| p.locked()),
        };
        assert!(self.positions.insert(slot, snapshot).is_none());
    }

    pub(super) fn capture(&mut self, slot: u32, row: &Row, market: &amm::Indexed) {
        assert!(row.decision > book::PENDING);
        assert_eq!(
            row.terms.route == book::LIQUIDITY,
            self.positions.contains_key(&slot)
        );
        let snapshot = MarketAtCommit {
            active: market.active,
            sqrt: market.sqrt,
            tick: market.tick,
            tier: market.fee_ppm,
            spacing: market.spacing,
        };
        assert!(self.markets.insert(slot, snapshot).is_none());
    }

    pub(super) fn detail(&self, slot: u32, row: &Row, owner: Principal) -> Detail {
        assert!(row.settled());
        let t = row.terms;
        let market = self.markets.get(&slot);
        let liquidity = (t.route == book::LIQUIDITY).then(|| {
            let cmd = row.command;
            LpDetail {
                op: cmd.op,
                position: row.position,
                order: row.order,
                order_state: row.order_state,
                automatic: cmd.op == positions::EXECUTE,
                lower: cmd.lower,
                upper: cmd.upper,
                desired0: cmd.desired[0],
                desired1: cmd.desired[1],
                minimum0: cmd.minimum[0],
                minimum1: cmd.minimum[1],
                liquidity: limbs(cmd.liquidity),
                other: cmd.other,
                limit: cmd.limit,
                order_arg: cmd.order,
                commit: market
                    .zip(self.positions.get(&slot))
                    .map(|(m, p)| p.detail(row, m)),
            }
        });
        Detail {
            owner,
            created: row.created,
            id: t.id,
            route: t.route,
            zero_for_one: t.zero_for_one,
            requested: t.amount,
            minimum: t.minimum,
            partial: t.partial,
            expires: t.expires,
            fee0: t.fees[0],
            fee1: t.fees[1],
            subaccount: if t.custom { t.sub.to_vec() } else { Vec::new() },
            decision: row.decision,
            used: row.used,
            gross: row.gross,
            fee: row.fee,
            residual: if matches!(row.decision, book::FILLED | book::REFUNDED) {
                t.amount
                    .checked_sub(row.used)
                    .expect("swap input conservation")
            } else {
                0
            },
            tick: row.tick,
            funding: leg(slot, row, 0),
            output: leg(slot, row, 1),
            refund: leg(slot, row, 2),
            market: market.map(|m| CommitMarket {
                tick: m.tick,
                sqrt: m.sqrt.to_vec(),
                active: limbs(m.active),
                tier: m.tier,
                spacing: m.spacing,
            }),
            liquidity,
        }
    }
}

fn leg(slot: u32, row: &Row, i: usize) -> TransferLeg {
    let p = row.legs[i];
    let paid = p.state == book::PAID;
    let kept = i != 0 && matches!(p.state, book::DUST | book::RELEASED);
    TransferLeg {
        asset: row.asset(i) as u8,
        state: p.state,
        gross: p.gross,
        fee: p.fee,
        net: if paid {
            p.gross.checked_sub(p.fee).expect("paid fee")
        } else {
            0
        },
        kept: if kept { p.gross } else { 0 },
        block: paid.then_some(p.block),
        sent_at: p.sent_at,
        memo: if paid {
            book::payment_memo(slot, row.terms.id, i as u8, row.terms.route, p.fee_refusals)
                .to_vec()
        } else {
            Vec::new()
        },
        fee_refusals: p.fee_refusals,
    }
}

impl PositionAtCommit {
    fn detail(&self, row: &Row, market: &MarketAtCommit) -> LpCommit {
        // amounts() needs just the price and the grid. LP operations do not
        // change either, so this is also the position's pre-command value.
        let mut m = amm::Market::default();
        m.sqrt = market.sqrt;
        m.spacing = market.spacing;
        m.fee_ppm = market.tier;
        let value =
            |m: &amm::Market, amount| amm::amounts(m, self.lower, self.upper, amount, false);
        let before = if self.before == 0 {
            None
        } else {
            value(&m, self.before)
        };
        let payouts = [row.legs[1].gross, row.legs[2].gross];
        let difference = |a: [u64; 2], b: [u64; 2]| {
            std::array::from_fn(|i| a[i].checked_sub(b[i]).expect("LP gross decomposition"))
        };
        let cmd = row.command;
        let (principal, income) = match cmd.op {
            positions::MINT | positions::INCREASE => (difference(cmd.desired, payouts), [0; 2]),
            positions::CLAIM => ([0; 2], payouts),
            positions::REDUCE | positions::CANCEL | positions::EXECUTE => {
                let burn = self
                    .before
                    .checked_sub(self.after)
                    .expect("burned liquidity");
                let amount = if burn == self.before {
                    before
                } else {
                    value(&m, burn)
                }
                .expect("committed burn");
                (amount, difference(payouts, amount))
            }
            _ => ([0; 2], [0; 2]),
        };
        // A locked order was entirely on its input side at placement.
        // Clamping to that boundary reproduces the original floor after
        // crossings. A disabled or failed order can be resized before a
        // manual cancellation, so it cannot produce a reliable input here.
        let order_input = match cmd.op {
            positions::PLACE => before,
            positions::EXECUTE | positions::CANCEL if self.was_locked => {
                let tick = if self.upper_order {
                    self.lower
                } else {
                    self.upper
                };
                amm::price_at(tick).and_then(|price| {
                    m.sqrt = price;
                    value(&m, self.before)
                })
            }
            _ => None,
        };
        LpCommit {
            owner: self.owner,
            lower: self.lower,
            upper: self.upper,
            before: limbs(self.before),
            after: limbs(self.after),
            approval_version: self.approval_version,
            limit: self.limit,
            upper_order: self.upper_order,
            placed: self.placed,
            protocol0: self.protocol[0],
            protocol1: self.protocol[1],
            principal0: principal[0],
            principal1: principal[1],
            income0: income[0],
            income1: income[1],
            order_input: order_input.map(TokenPair::from),
            value_before: before.map(TokenPair::from),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use book::{Account, Action, Control, Data, Payment, Terms};
    use positions::Command;

    fn principal(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }

    fn run(d: &mut Data, event: Action) {
        let change = book::decide(d, &event).unwrap();
        book::apply(d, change);
    }

    #[test]
    fn order_input_requires_an_uninterrupted_lock_through_cancellation() {
        for resized in [false, true] {
            for upper_order in [false, true] {
                let mut d = Data::empty();
                let owner = principal(1);
                // Force the entire exit to stay as immediately settled dust.
                let fees = [10_000; 2];
                run(
                    &mut d,
                    Action::Configure {
                        ledgers: [principal(2), principal(3)],
                        fees,
                    },
                );
                let mut a = Account::empty(owner);
                a.available = [6000; 2];
                d.save_account(a);
                let request = |id, command| Action::Liquidity {
                    owner,
                    command,
                    terms: Terms {
                        id,
                        route: book::LIQUIDITY,
                        expires: 100,
                        fees,
                        ..Default::default()
                    },
                    now: id,
                };
                let (lower, upper, limit, desired) = if upper_order {
                    (60, 180, 120, [3000, 0])
                } else {
                    (-180, -60, -120, [0, 3000])
                };
                run(
                    &mut d,
                    request(
                        1,
                        Command {
                            op: positions::MINT,
                            lower,
                            upper,
                            desired,
                            ..Default::default()
                        },
                    ),
                );
                run(
                    &mut d,
                    request(
                        2,
                        Command {
                            op: positions::PLACE,
                            id: 1,
                            limit,
                            ..Default::default()
                        },
                    ),
                );
                let placement = d.export_record(2).unwrap();
                let placed = placement
                    .record
                    .liquidity
                    .as_ref()
                    .unwrap()
                    .commit
                    .as_ref()
                    .unwrap();
                assert_eq!(placed.order_input, placed.value_before);
                assert_eq!(placed.upper_order, upper_order);
                assert!(placed.order_input.is_some());
                if resized {
                    run(
                        &mut d,
                        Action::Govern {
                            actor: principal(3),
                            change: Control::Orders(false),
                        },
                    );
                    run(
                        &mut d,
                        request(
                            3,
                            Command {
                                op: positions::INCREASE,
                                id: 1,
                                desired,
                                ..Default::default()
                            },
                        ),
                    );
                }
                run(
                    &mut d,
                    request(
                        4,
                        Command {
                            op: positions::CANCEL,
                            id: 1,
                            order: 1,
                            ..Default::default()
                        },
                    ),
                );
                assert!(d.portfolio.get(1).is_none());
                let exit = d.export_record(d.count).unwrap().record;
                let c = exit.liquidity.unwrap().commit.unwrap();
                assert_eq!(c.after, [0, 0]);
                assert_eq!(c.value_before, Some([c.principal0, c.principal1].into()));
                assert_eq!(
                    (exit.output.kept, exit.refund.kept),
                    (c.principal0, c.principal1)
                );
                assert_eq!((c.income0, c.income1), (0, 0));
                if resized {
                    assert_ne!(c.value_before, placed.order_input);
                    assert!(c.order_input.is_none());
                } else {
                    assert_eq!(c.order_input, placed.order_input);
                }
                assert_eq!(d.export_record(2).unwrap(), placement);
                let old = Snapshots::default().detail(1, &d.rows[&1], owner);
                assert!(old.market.is_none());
                assert!(old.liquidity.unwrap().commit.is_none());
            }
        }
    }

    #[test]
    fn successful_receipt_uses_high_slot_bits_and_never_credits_failed_funding() {
        let slot = 65_538;
        let row = Row {
            terms: Terms {
                route: book::PULL,
                id: 17,
                zero_for_one: true,
                amount: 80,
                partial: true,
                fees: [2, 3],
                ..Default::default()
            },
            decision: book::FILLED,
            used: 70,
            gross: 62,
            legs: [
                Payment {
                    state: book::PAID,
                    gross: 82,
                    fee: 2,
                    block: 1,
                    sent_at: 20,
                    ..Default::default()
                },
                Payment {
                    state: book::PAID,
                    gross: 62,
                    fee: 3,
                    block: 0,
                    sent_at: 60,
                    fee_refusals: 1,
                    ..Default::default()
                },
                Payment {
                    state: book::RELEASED,
                    gross: 10,
                    fee: 2,
                    sent_at: 30,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let details = Snapshots::default().detail(slot, &row, principal(1));
        assert_eq!(details.requested, details.funding.net);
        assert_eq!(details.requested, details.used + details.residual);
        assert_eq!(details.output.block, Some(0));
        assert_eq!(details.output.net, 59);
        assert_eq!(
            &details.output.memo[16..],
            &[0, 2, 1, book::PULL, 1, 0, 1, 0]
        );
        assert_eq!(details.refund.kept, details.residual);
        assert_eq!(details.refund.net, 0);
        assert_eq!(details.refund.block, None);
        assert!(details.refund.memo.is_empty());
        let mut denied = row;
        denied.decision = book::DENIED;
        denied.used = 0;
        denied.gross = 0;
        denied.legs[0].state = book::RELEASED;
        denied.legs[1..].fill(Payment::default());
        let refused = Snapshots::default().detail(slot, &denied, principal(1));
        assert_eq!(
            (refused.residual, refused.funding.net, refused.funding.kept),
            (0, 0, 0)
        );
        assert_eq!(refused.funding.block, None);
    }
}
