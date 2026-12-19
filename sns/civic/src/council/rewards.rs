//! One reward event snapshots the CIV supply and all sealed, unpaid polls.
//! Counting reads at most one frozen roll page. Crediting visits at most
//! PAGE permanent neuron IDs. Cursors, credits and quota move together.
use super::{
    Command, Data, Network, PAGE, Proposal, RewardParameters, Tx, ballot, commit, maturity, pack,
    parameters, rate_math, select, unpack,
};
use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize)]
struct State {
    genesis: u64,
    initial_supply: u64,
    revision: u64,
    // Voters may not be added to a batch once its supply has been frozen.
    through: u64,
    queued: u64,
    reserved: i32,
    round: u64,
    carried: u64,
    total_distributed: u64,
    last_budget: u64,
    last_distributed: u64,
    last_proposals: u64,
    supply: u64,
    event: Option<Event>,
}

#[derive(Default, Serialize, Deserialize)]
struct Event {
    target: u64,
    proposals: u64,
    remaining: u64,
    // A positive remaining count means we are counting the first queued
    // proposal. At zero, cursor addresses the final pass over neuron IDs.
    cursor: u64,
    high: u64,
    poll_power: u128,
    total_power: u128,
    available: u64,
    credited: u64,
    reserved: i32,
}

impl Event {
    fn last_page(&self) -> bool {
        self.remaining == 0 && self.cursor + PAGE >= self.high
    }

    fn release(&self) -> i32 {
        if self.last_page() { self.reserved } else { 1 }
    }
}

fn read(d: &Data) -> State {
    if d.reward_state.is_empty() {
        State::default()
    } else {
        unpack(&d.reward_state)
    }
}

#[derive(Serialize)]
pub(crate) enum Change {
    Open {
        revision: u64,
        at: u64,
        supply: u64,
        has_polls: bool,
    },
    Page {
        revision: u64,
        at: u64,
        release: i32,
    },
}

#[derive(Default)]
pub(super) struct Plan {
    state: Option<State>,
    enroll: Option<[u64; 2]>,
    dequeue: Option<[u64; 2]>,
    shares: Vec<(u64, Option<u128>)>,
}

pub(super) fn activate(tx: &mut Tx<'_>, at: u64, c: &Network) {
    if parameters(tx.data).enabled() && tx.data.reward_state.is_empty() {
        tx.plan.reward.state = Some(State {
            genesis: at,
            initial_supply: c.pool + c.reserve,
            ..State::default()
        });
    }
}

// Free, staked and pending maturity, plus all past mints, cannot together
// exceed the amount distributed. This conservative ceiling permits staking
// minted tokens even if a distribution is still being paged through.
pub(super) fn max_supply(d: &Data, c: &Network) -> u64 {
    c.pool + c.reserve + read(d).total_distributed
}

// One Start, one pass counting, one pass crediting. Combining proposals
// always reduces or preserves this bound. Empty events use ordinary space.
pub(super) fn slots(high: u64) -> i32 {
    1 + 2 * high.div_ceil(PAGE) as i32
}

// The ballot reducer has already removed either the active vote or its
// final reward window. Only one of these actions can enqueue a given poll.
pub(super) fn closed(tx: &mut Tx<'_>, p: &Proposal) {
    let mut s = read(tx.data);
    assert!(p.deadline > s.through && p.cursor == p.high && p.status != "Cancelled");
    s.queued += 1;
    s.reserved += slots(p.high);
    tx.plan.reward.enroll = Some([p.deadline, p.id]);
    tx.plan.reward.state = Some(s);
}

pub(super) fn audit(change: &Change) -> (u8, u64, i32) {
    match *change {
        Change::Open {
            revision,
            has_polls,
            ..
        } => (50, revision, -i32::from(has_polls)),
        Change::Page {
            revision, release, ..
        } => (51, revision, release.saturating_neg()),
    }
}

pub(super) fn apply(data: &mut Data, plan: Plan) {
    if let Some(s) = plan.state {
        data.reward_state = pack(&s);
    }
    if let Some(key) = plan.enroll {
        assert!(data.reward_polls.insert(key, 1).is_none());
    }
    if let Some(key) = plan.dequeue {
        assert!(data.reward_polls.remove(&key).is_some());
    }
    for (id, value) in plan.shares {
        if let Some(power) = value {
            data.reward_shares.insert(id, pack(&power));
        } else {
            assert!(data.reward_shares.remove(&id).is_some());
        }
    }
}

/// Refuse an enabled launch that cannot fund even the earliest motion
/// window at the advertised supply. The per-event guard still applies.
pub(crate) fn validate_launch(p: &RewardParameters, supply: u64) -> Result<(), &'static str> {
    p.validate()?;
    if p.enabled() {
        let rounds = ballot::MOTION_WINDOW.div_ceil(p.round_duration_seconds);
        let budget = rate_math::budget(p, 0, rounds, supply, 0)
            .map_err(|_| "invalid opening reward budget")?;
        if supply.saturating_add(budget.available()) > u64::MAX / 3 {
            return Err("insufficient issuance headroom for first voting window");
        }
    }
    Ok(())
}

fn elapsed(s: &State, p: &RewardParameters, at: u64) -> u64 {
    at.saturating_sub(s.genesis) / p.round_duration_seconds
}

fn start(
    d: &Data,
    s: &mut State,
    p: &RewardParameters,
    at: u64,
    supply: u64,
    has_polls: bool,
) -> Result<(), String> {
    if s.event.is_some() || has_polls != (s.queued != 0) || at < s.through {
        return Err("stale reward event".into());
    }
    if ballot::unsealed(d, at) {
        return Err("finish due voting windows before settling".into());
    }
    if supply > s.initial_supply + s.total_distributed {
        return Err("CIV supply exceeds all authorized issuance".into());
    }
    let target = elapsed(s, p, at);
    let available = rate_math::budget(p, s.round, target, supply, s.carried)?.available();
    // Bound lifetime principal plus all awards before crediting any page.
    // Even the largest delay and age multipliers together are below 3.
    if available > u64::MAX / 3 - s.initial_supply - s.total_distributed {
        return Err("voting reward limit reached".into());
    }
    s.through = at;
    s.supply = supply;
    if has_polls {
        s.event = Some(Event {
            target,
            available,
            proposals: s.queued,
            remaining: s.queued,
            reserved: s.reserved - 1,
            ..Event::default()
        });
        s.reserved = 0;
        s.queued = 0;
    } else {
        s.last_proposals = 0;
        s.last_budget = available;
        s.last_distributed = 0;
        s.carried = available;
        s.round = target;
    }
    Ok(())
}

fn count(tx: &mut Tx<'_>, event: &mut Event, through: u64) -> Result<(), String> {
    let (&key, _) = tx
        .data
        .reward_polls
        .first_key_value()
        .ok_or("missing reward poll")?;
    let [deadline, id] = key;
    let p = tx.proposal(id)?;
    if deadline > through || deadline != p.deadline || event.cursor >= p.high || p.cursor != p.high
    {
        return Err("invalid reward poll cursor".into());
    }
    let end = (event.cursor + PAGE).min(p.high);
    if let Some(rows) = tx.data.pages.get(&[id, event.cursor / PAGE]) {
        for (index, slot) in rows.cells.iter().enumerate() {
            if !slot.saved || !matches!(slot.vote, 1 | 2) {
                continue;
            }
            let seat = event.cursor + 1 + index as u64;
            let prior: u128 = tx
                .data
                .reward_shares
                .get(&seat)
                .map_or(0, |row| unpack(row));
            let power = u128::from(slot.power);
            // The retained ballot cap bounds aggregate power to 5M * u64::MAX.
            event.poll_power += power;
            tx.plan.reward.shares.push((seat, Some(prior + power)));
        }
    }
    if end == p.high {
        if event.poll_power == 0 || event.poll_power != u128::from(p.yes) + u128::from(p.no) {
            return Err("frozen ballots disagree with proposal tally".into());
        }
        event.total_power += event.poll_power;
        event.poll_power = 0;
        event.high = event.high.max(p.high);
        event.remaining -= 1;
        event.cursor = 0;
        tx.plan.reward.dequeue = Some(key);
    } else {
        event.cursor = end;
    }
    Ok(())
}

fn credit(
    tx: &mut Tx<'_>,
    s: &mut State,
    p: &RewardParameters,
    event: &mut Event,
    at: u64,
) -> Result<(), String> {
    // Do not round the budget before calculating individual shares.
    let budget = rate_math::budget(p, s.round, event.target, s.supply, s.carried)?;
    let end = (event.cursor + PAGE).min(event.high);
    let data = tx.data;
    for (&id, bytes) in data.reward_shares.range(event.cursor + 1..=end) {
        let amount = budget.share(unpack(bytes), event.total_power)?;
        if amount > event.available - event.credited {
            return Err("reward allocation exceeds budget".into());
        }
        if amount > 0 {
            maturity::award(tx, id, amount, at)?;
            event.credited += amount;
            s.total_distributed += amount;
        }
        tx.plan.reward.shares.push((id, None));
    }
    event.cursor = end;
    Ok(())
}

pub(super) fn decide(tx: &mut Tx<'_>, c: &Change) -> Result<(), String> {
    let p = parameters(tx.data);
    if !tx.plan.stats.live || !p.enabled() || tx.data.reward_state.is_empty() {
        return Err("voting rewards disabled".into());
    }
    let mut s = read(tx.data);
    if audit(c).1 != s.revision {
        return Err("stale rewards cursor".into());
    }
    match *c {
        Change::Open {
            at,
            supply,
            has_polls,
            ..
        } => start(tx.data, &mut s, &p, at, supply, has_polls)?,
        Change::Page { at, release, .. } => {
            let mut e = s.event.take().ok_or("no reward event")?;
            if at < s.through || release <= 0 || release != e.release() || release > e.reserved {
                return Err("invalid reward page".into());
            }
            e.reserved -= release;
            let last = e.last_page();
            if e.remaining > 0 {
                count(tx, &mut e, s.through)?;
            } else {
                credit(tx, &mut s, &p, &mut e, at)?;
            }
            if last {
                s.round = e.target;
                s.last_budget = e.available;
                s.last_distributed = e.credited;
                s.last_proposals = e.proposals;
                s.carried = 0;
            } else {
                s.event = Some(e);
            }
        }
    }
    s.revision = s
        .revision
        .checked_add(1)
        .ok_or("reward revision exhausted")?;
    tx.plan.reward.state = Some(s);
    Ok(())
}

#[cdk_rsx::dto]
#[derive(Clone, Debug)]
pub struct RewardStatus {
    pub enabled: bool,
    pub genesis: u64,
    pub round: u64,
    pub phase: String,
    pub target_round: u64,
    // Sealed polls waiting for the next event, excluding the current batch.
    pub queued: u64,
    pub next_round_at: u64,
    pub revision: u64,
    pub remaining_proposals: u64,
    pub cursor: u64,
    pub active_budget: u64,
    pub active_distributed: u64,
    pub last_budget: u64,
    pub last_distributed: u64,
    pub last_proposals: u64,
    pub carried: u64,
    pub total_distributed: u64,
    pub supply: u64,
}

fn status(d: &Data) -> RewardStatus {
    let p = parameters(d);
    let enabled = p.enabled();
    let s = read(d);
    let phase = match &s.event {
        Some(e) if e.remaining > 0 => "Counting",
        Some(_) => "Crediting",
        None if !enabled => "Disabled",
        None if d.reward_state.is_empty() => "Pending",
        None => "Idle",
    };
    let e = s.event.unwrap_or_default();
    let target_round = s.round.max(e.target);
    let next_round_at = if !enabled || d.reward_state.is_empty() {
        0
    } else {
        s.genesis.saturating_add(
            target_round
                .saturating_add(1)
                .saturating_mul(p.round_duration_seconds),
        )
    };
    RewardStatus {
        enabled,
        genesis: s.genesis,
        round: s.round,
        phase: phase.into(),
        target_round,
        next_round_at,
        revision: s.revision,
        remaining_proposals: e.remaining,
        cursor: e.cursor,
        active_budget: e.available,
        active_distributed: e.credited,
        queued: s.queued,
        last_budget: s.last_budget,
        last_distributed: s.last_distributed,
        last_proposals: s.last_proposals,
        carried: s.carried,
        total_distributed: s.total_distributed,
        supply: s.supply,
    }
}

#[cdk_rsx::query]
fn reward_status() -> RewardStatus {
    select(status)
}

async fn step(c: &Network) -> Result<(), String> {
    let at = crate::now();
    let (p, s) = select(|d| (parameters(d), read(d)));
    if !p.enabled() {
        return Err("voting rewards disabled".into());
    }
    let revision = s.revision;
    let action = if let Some(e) = s.event {
        Change::Page {
            revision,
            at,
            release: e.release(),
        }
    } else {
        if elapsed(&s, &p, at) <= s.round || ballot::seal_due(at)? {
            return Ok(());
        }
        // Capture the cursor before waiting. A competing start, expired
        // motion or newly sealed poll must be rechecked by the reducer.
        let supply = crate::ledger::reward_supply(c).await?;
        let at = crate::now();
        let latest = select(read);
        if latest.revision != revision || select(|d| ballot::unsealed(d, at)) {
            // A timer or helper advanced the same cursor. The caller can
            // resume from the returned status without replaying the read.
            return Ok(());
        }
        Change::Open {
            revision,
            at,
            supply,
            has_polls: latest.queued != 0,
        }
    };
    commit(Command::Reward(action)).map(|_| ())
}

#[cdk_rsx::update]
async fn settle_rewards() -> Result<RewardStatus, String> {
    let c = crate::live()?;
    step(&c).await?;
    Ok(reward_status())
}

pub(crate) async fn advance() {
    if select(|d| !d.reward_state.is_empty()) {
        // A failed observation leaves all rounds unpaid and retryable.
        let _ = step(&crate::config()).await;
    }
}

#[cfg(test)]
#[path = "rewards_tests.rs"]
mod tests;
