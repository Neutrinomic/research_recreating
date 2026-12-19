use crate::{
    book::{self, Action, Terms},
    positions as pos, root,
};
use cdk_rsx::{Principal, api};

pub fn limbs(v: u128) -> Vec<u64> {
    vec![v as u64, (v >> 64) as u64]
}

#[cdk_rsx::dto]
pub struct Instruction {
    pub id: u64,
    pub op: u8,
    pub position: u64,
    pub lower: i32,
    pub upper: i32,
    pub desired0: u64,
    pub desired1: u64,
    pub liquidity: Vec<u64>,
    pub minimum0: u64,
    pub minimum1: u64,
    pub other: Principal,
    pub limit: i32,
    pub order: u64,
    pub fee0: u64,
    pub fee1: u64,
    pub expires: u64,
    pub subaccount: Vec<u8>,
}
#[cdk_rsx::update]
pub(crate) fn liquidity(i: Instruction) -> u8 {
    if !(pos::MINT..=pos::CANCEL).contains(&i.op) || i.liquidity.len() > 2 {
        return book::INVALID;
    }
    let custom = !i.subaccount.is_empty();
    let sub = if custom {
        let Ok(sub) = i.subaccount.try_into() else {
            return book::INVALID;
        };
        sub
    } else {
        [0; 32]
    };
    let terms = Terms {
        route: book::LIQUIDITY,
        id: i.id,
        expires: i.expires,
        custom,
        sub,
        fees: [i.fee0, i.fee1],
        ..Default::default()
    };
    let command = pos::Command {
        op: i.op,
        id: i.position,
        lower: i.lower,
        upper: i.upper,
        desired: [i.desired0, i.desired1],
        minimum: [i.minimum0, i.minimum1],
        other: i.other,
        limit: i.limit,
        order: i.order,
        liquidity: i
            .liquidity
            .into_iter()
            .rev()
            .fold(0u128, |v, n| (v << 64) | u128::from(n)),
    };
    let now = api::time();
    root::position_change(
        Action::Liquidity {
            owner: api::msg_caller(),
            terms,
            command,
            now,
        },
        now,
    )
}

#[cdk_rsx::update]
fn begin_order() -> u64 {
    root::with(|app| {
        if app.book().policy()?.activation.creation != 0 {
            return Ok(0);
        }
        if app
            .book()
            .record(app.history(), Action::Begin { now: api::time() })?
            != book::OK
        {
            return Ok(0);
        }
        Ok(app.book().ticket()?.generation)
    })
}

#[cdk_rsx::update]
fn execute_order(generation: u64) -> bool {
    let ticket = root::read(|app| {
        if app.book().policy()?.activation.creation != 0 {
            return Ok(pos::Ticket::default());
        }
        app.book().ticket()
    });
    if generation == 0 || ticket.generation != generation {
        return false;
    }
    let now = api::time();
    root::position_change(Action::Execute { ticket, now }, now) == book::OK
}

#[cdk_rsx::update]
fn collect_protocol() -> bool {
    root::with(|app| {
        let receiver = app.book().policy()?.receiver;
        Ok(app.book().record(
            app.history(),
            Action::Collect {
                receiver,
                now: api::time(),
            },
        )? == book::OK)
    })
}
#[cdk_rsx::dto]
pub struct PositionDetail {
    pub id: u64,
    pub owner: Principal,
    pub approved: Principal,
    pub approval_version: u64,
    pub lower: i32,
    pub upper: i32,
    pub liquidity: Vec<u64>,
    pub principal0: u64,
    pub principal1: u64,
    pub income0: u64,
    pub income1: u64,
    pub order: u64,
    pub state: u8,
    pub limit: i32,
    pub upper_order: bool,
    pub placed: u64,
}

#[cdk_rsx::query]
fn position(id: u64) -> PositionDetail {
    let (p, v) = root::read(|a| a.book().position(id)).unwrap_or_else(|| {
        (
            pos::Position::default(),
            pos::Preview {
                principal: [0; 2],
                income: [0; 2],
            },
        )
    });
    PositionDetail {
        id: p.id,
        owner: p.owner,
        approved: p.approved,
        approval_version: p.approval_version,
        lower: p.lower,
        upper: p.upper,
        liquidity: limbs(p.liquidity),
        principal0: v.principal[0],
        principal1: v.principal[1],
        income0: v.income[0],
        income1: v.income[1],
        order: p.order,
        state: p.state,
        limit: p.limit,
        upper_order: p.upper_order,
        placed: p.placed,
    }
}

#[cdk_rsx::query]
fn positions(owner: Principal, after: u64, limit: u8) -> Vec<u64> {
    root::read(|a| {
        a.book().page(
            (owner != Principal::anonymous()).then_some(owner),
            after,
            limit,
        )
    })
}
#[cdk_rsx::dto]
#[derive(Default)]
pub struct LiquidityReceipt {
    pub position: u64,
    pub order: u64,
    pub state: u8,
    pub paid0: u64,
    pub paid1: u64,
}
#[cdk_rsx::query]
fn liquidity_receipt(id: u64) -> LiquidityReceipt {
    root::read(|a| {
        let Some(slot) = a.book().lookup(api::msg_caller(), id)? else {
            return Ok(LiquidityReceipt::default());
        };
        let r = a.book().row(slot)?;
        if r.terms.route != book::LIQUIDITY {
            return Ok(LiquidityReceipt::default());
        }
        Ok(LiquidityReceipt {
            position: r.position,
            order: r.order,
            state: r.order_state,
            paid0: r.legs[1].gross,
            paid1: r.legs[2].gross,
        })
    })
}

#[cdk_rsx::dto]
#[derive(Default)]
pub struct OrderResult {
    pub request: u64,
    pub position: u64,
    pub state: u8,
}

#[cdk_rsx::query]
fn order_result(order: u64) -> OrderResult {
    root::read(|a| {
        Ok(a.book()
            .order_result(api::msg_caller(), order)?
            .map(|r| OrderResult {
                request: r.terms.id,
                position: r.position,
                state: r.order_state,
            })
            .unwrap_or_default())
    })
}

#[cdk_rsx::dto]
pub struct TickInfo {
    pub id: i32,
    pub gross: Vec<u64>,
    pub negative: bool,
    pub net: Vec<u64>,
}
#[cdk_rsx::query]
fn ticks(after: i32, limit: u8) -> Vec<TickInfo> {
    root::read(|a| {
        Ok(a.book()
            .tick_page(after, limit)?
            .iter()
            .map(|t| TickInfo {
                id: t.id,
                gross: limbs(t.gross),
                negative: t.net < 0,
                net: limbs(t.net.unsigned_abs()),
            })
            .collect())
    })
}

#[cdk_rsx::query]
fn active_worker() -> u64 {
    root::read(|a| Ok(a.book().ticket()?.generation))
}
#[cdk_rsx::dto]
pub struct Income {
    pub id: u64,
    pub amount0: u64,
    pub amount1: u64,
}
#[cdk_rsx::dto]
pub struct Earnings {
    pub code: u8,
    pub total0: u64,
    pub total1: u64,
    pub rows: Vec<Income>,
}

#[cdk_rsx::query]
fn batch_income(ids: Vec<u64>) -> Earnings {
    match root::read(|a| a.book().income(&ids)) {
        Ok(income) => Earnings {
            code: 0,
            total0: income.totals[0],
            total1: income.totals[1],
            rows: income
                .rows
                .into_iter()
                .map(|(id, [amount0, amount1])| Income {
                    id,
                    amount0,
                    amount1,
                })
                .collect(),
        },
        Err(code) => Earnings {
            code,
            total0: 0,
            total1: 0,
            rows: vec![],
        },
    }
}
