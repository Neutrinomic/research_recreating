//! Bounded views of accepted player commands and settled spot trades.
//! Rechain records commands in global commit order, not one row per fill.
//! A market tick belongs to the operator. Never return it as a player's action.
//! Only summaries leave this module, never raw Rechain payloads or principals.
use crate::{
    Action,
    engine::{self, OPEN, RANKED, UNIT},
    history::{self, VenueLog},
    root, runtime,
    venue::memory::v1::{Data, TAPE},
};
use cdk_rsx::{Principal, api};
use cdk_rsx_rechain::{Chain, GetBlocksResult, ReadContext, Stats, TransactionRange, block};

const MAX_SCAN: u8 = 64;
const UNAVAILABLE: u8 = 251;

#[cdk_rsx::dto]
pub struct ActivityRow {
    pub seq: u64,
    pub time_ns: u64,
    pub method: String,
    pub op: u8,
    pub mode: u8,
    pub round: u64,
    pub key: u64,
    pub side: u8,
    pub amount: u64,
    pub price: u64,
    pub extra: u64,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct ActivityPage {
    pub code: u8,
    pub newest: u64,
    pub oldest: u64,
    pub next_before: u64,
    pub truncated: bool,
    pub rows: Vec<ActivityRow>,
}

#[cdk_rsx::dto]
pub struct PublicTrade {
    pub id: u64,
    pub quantity: u64,
    pub price: u64,
    pub gross: u64,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct TradePage {
    pub code: u8,
    pub newest: u64,
    pub oldest: u64,
    pub next_before: u64,
    pub truncated: bool,
    pub rows: Vec<PublicTrade>,
}

#[cdk_rsx::dto]
pub struct FeeLevel {
    pub level: u8,
    pub maker_bps10: u16,
    pub taker_bps10: u16,
    pub threshold: u64,
}

#[derive(Default)]
#[cdk_rsx::dto]
pub struct VenueHealth {
    pub code: u8,
    pub mode: u8,
    pub round: u64,
    pub observed_ns: u64,
    pub applied_ns: u64,
    pub mark: u64,
    pub spot_fills: u64,
    pub spot_fees: u64,
    pub treasury_cash: u64,
    pub vault_cash: u64,
    pub volume: u64,
    pub log_records: u64,
    pub log_limit: u64,
    pub log_bytes: u64,
    pub log_byte_limit: u64,
    pub recording: bool,
    pub levels: Vec<FeeLevel>,
}

// All external sequences are one-based. Zero starts a new traversal, and a
// zero next_before ends it. The exclusive cursor is an absolute sequence,
// so new commits never shift earlier pages. first and end are zero-based.
struct Window {
    start: u64,
    end: u64,
    oldest: u64,
    next_before: u64,
}

fn window(first: u64, next: u64, before: u64, limit: u8) -> Result<Window, u8> {
    if !(1..=MAX_SCAN).contains(&limit) {
        return Err(5);
    }
    if first > next {
        return Err(UNAVAILABLE);
    }
    let end = if before == 0 { next } else { before - 1 };
    if end > next || end < first {
        return Err(2);
    }
    let start = end.saturating_sub(u64::from(limit)).max(first);
    Ok(Window {
        start,
        end,
        oldest: if next > first { first + 1 } else { 0 },
        next_before: if start > first { start + 1 } else { 0 },
    })
}

// Exclude controller instructions even if a controller later becomes a user.
// An unknown action schema must never be treated as a player event.
fn player_method(a: &Action) -> Option<&'static str> {
    Some(match a.op {
        engine::GRANT => "claim_open",
        engine::DEPOSIT => "deposit",
        engine::WITHDRAW => "withdraw",
        engine::JOIN => "join_round",
        engine::PLACE if a.extra != 0 => "place_until",
        engine::PLACE => "place",
        engine::CANCEL => "cancel",
        engine::MARKET | engine::FOK => "place_immediate",
        engine::POST => "place_post_only",
        30 => "deposit_lp",
        31 => "withdraw_lp",
        32 => "cancel_lp",
        40 => "stake_insurance",
        41 if a.side == 1 => "unstake_insurance_waive_arrears",
        41 => "unstake_insurance",
        50 => "margin_create",
        51 => "margin_fund",
        52 => "margin_withdraw",
        53 => "margin_repay",
        54 | 55 => "margin_open",
        56 => "margin_close",
        57 => "margin_cancel",
        70 => "request_verification",
        72 => "simulate_deposit",
        73 => "confirm_deposits",
        74 => "claim_deposit",
        75 => "cancel_verification",
        76 => "withdraw_asset",
        80 => "prepare_swap",
        81 => "confirm_swap",
        82 => "cancel_swap",
        _ => return None,
    })
}

fn project(
    who: Principal,
    stats: &Stats,
    span: Window,
    records: GetBlocksResult,
) -> Result<ActivityPage, u8> {
    if !stats.recorded
        || stats.chain != VenueLog::ID
        || records.chain != VenueLog::ID
        || records.log_length != stats.next_index
        || records.blocks.len() as u64 != span.end - span.start
    {
        return Err(UNAVAILABLE);
    }
    let mut rows = vec![];
    for (offset, record) in records.blocks.into_iter().enumerate().rev() {
        let index = span.start + offset as u64;
        let context = &record.block.header.context;
        if record.id != index
            || context.index != index
            || context.chain != VenueLog::ID
            || context.contract != VenueLog::CONTRACT
        {
            return Err(UNAVAILABLE);
        }
        let time_ns = context.committed_at_ns;
        let original = record.block.into_original().map_err(|_| UNAVAILABLE)?;
        let a: Action = block::decode(&original.payload).map_err(|_| UNAVAILABLE)?;
        if a.who != who {
            continue;
        }
        let Some(method) = player_method(&a) else {
            continue;
        };
        rows.push(ActivityRow {
            seq: index + 1,
            time_ns,
            method: method.into(),
            op: a.op,
            mode: a.mode,
            round: a.round,
            key: a.key,
            side: a.side,
            amount: a.amount,
            price: a.price,
            extra: a.extra,
        });
    }
    Ok(ActivityPage {
        code: 0,
        newest: stats.next_index,
        oldest: span.oldest,
        next_before: span.next_before,
        truncated: stats.first_index != 0,
        rows,
    })
}

/// Reads at most limit consecutive venue records and returns only the caller's
/// accepted commands. Follow next_before even if no row matched this window.
#[cdk_rsx::query]
fn my_activity(before: u64, limit: u8) -> ActivityPage {
    let context = ReadContext::from_system();
    let fail = |code| ActivityPage {
        code,
        ..Default::default()
    };
    if context.caller == Principal::anonymous() {
        return fail(1);
    }
    if api::is_controller(&context.caller) {
        return fail(14);
    }
    root::read(|app| {
        let history = app.history();
        let Some(stats) = history.stats(VenueLog::ID)? else {
            return Ok(fail(UNAVAILABLE));
        };
        let span = match window(stats.first_index, stats.next_index, before, limit) {
            Ok(span) => span,
            Err(code) => return Ok(fail(code)),
        };
        let request = TransactionRange {
            start: span.start,
            length: span.end - span.start,
        };
        let Ok(records) = history.get_blocks(VenueLog::ID, &[request], &context)? else {
            return Ok(fail(UNAVAILABLE));
        };
        Ok(project(context.caller, &stats, span, records).unwrap_or_else(fail))
    })
}

fn public_trades(d: &Data, mode: u8, round: u64, before: u64, limit: u8) -> Result<TradePage, u8> {
    let market = d
        .markets
        .get(mode as usize)
        .filter(|m| m.round == round)
        .ok_or(2u8)?;
    let first = market.fills.saturating_sub(TAPE as u64);
    let span = window(first, market.fills, before, limit)?;
    let mut rows = vec![];
    for i in (span.start..span.end).rev() {
        let fill = market.trades[(i % TAPE as u64) as usize];
        if fill.id != i + 1 {
            return Err(UNAVAILABLE);
        }
        let gross = (u128::from(fill.quantity) * u128::from(fill.price)) / u128::from(UNIT);
        rows.push(PublicTrade {
            id: fill.id,
            quantity: fill.quantity,
            price: fill.price,
            gross: gross.try_into().map_err(|_| UNAVAILABLE)?,
        });
    }
    Ok(TradePage {
        code: 0,
        newest: market.fills,
        oldest: span.oldest,
        next_before: span.next_before,
        truncated: first != 0,
        rows,
    })
}

#[cdk_rsx::query]
fn spot_trades(mode: u8, round: u64, before: u64, limit: u8) -> TradePage {
    runtime::inspect(|d| {
        public_trades(d, mode, round, before, limit).unwrap_or_else(|code| TradePage {
            code,
            ..Default::default()
        })
    })
}

fn health(d: &Data, mode: u8, stats: &Stats) -> VenueHealth {
    let m = &d.markets[mode as usize];
    let limits = history::config(Principal::anonymous())[0].limits;
    // Use the last published volume buckets and the exact rates from the
    // settlement path. L4 additionally requires the uptime gate in engine.
    let volume = m.volume[0] + m.volume[1];
    let scale = (u128::from(volume) * 10_000 / (100_000_000 * u128::from(UNIT))).clamp(100, 10_000);
    let bars = [0u64, 20_000, 200_000, 2_000_000, 10_000_000];
    let count = if mode == OPEN { bars.len() } else { 1 };
    let levels = bars[..count]
        .iter()
        .enumerate()
        .map(|(i, bar)| FeeLevel {
            level: i as u8,
            maker_bps10: engine::rate(i as u8, true),
            taker_bps10: engine::rate(i as u8, false),
            threshold: (u128::from(*bar) * u128::from(UNIT) * scale).div_ceil(10_000) as u64,
        })
        .collect();
    VenueHealth {
        code: 0,
        mode,
        round: m.round,
        observed_ns: if mode == OPEN {
            crate::oracle::observed(d)
        } else {
            m.last_tick_ns
        },
        applied_ns: m.last_tick_ns,
        mark: m.mark,
        spot_fills: m.fills,
        spot_fees: m.orders[..m.tickets as usize].iter().map(|t| t.fee).sum(),
        treasury_cash: m.treasury,
        vault_cash: m.vault,
        volume,
        log_records: stats.local_records,
        log_limit: limits.max_local_records,
        log_bytes: stats.local_bytes,
        log_byte_limit: limits.max_local_bytes,
        recording: stats.recorded,
        levels,
    }
}

/// Spot fees are cumulative over the current book. Treasury and vault are
/// current cash balances, not cumulative receipts. Log capacity is shared.
#[cdk_rsx::query]
fn venue_health(mode: u8) -> VenueHealth {
    let fail = |code| VenueHealth {
        code,
        mode,
        ..Default::default()
    };
    if mode > RANKED {
        return fail(2);
    }
    root::read(|app| {
        let Some(stats) = app.history().stats(VenueLog::ID)? else {
            return Ok(fail(UNAVAILABLE));
        };
        Ok(app.venue().inspect(|d| health(d, mode, &stats))?)
    })
}

#[cfg(test)]
mod tests;
