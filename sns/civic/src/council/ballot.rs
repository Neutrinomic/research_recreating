//! One builder, immutable eligibility, and one-hop votes. All arithmetic
//! compares integer cross-products, including the strict cast threshold.
use super::permissions::{self, Authority};
use super::*;
use membership::{motion_weight, weight};

// Internal only. Every saved preimage and page uses the rule selected at
// submission, even when a KEEP upgrade interrupts an older motion.
const NEW_MOTION: &str = "BuildingMotion";

pub(super) fn public(mut p: Proposal) -> Proposal {
    if p.status == NEW_MOTION {
        p.status = "Building".into();
    }
    p
}

pub(super) const MAX_OPEN: u64 = 16;
const OWNER_OPEN: usize = 2;
pub(super) const MOTION_WINDOW: u64 = 4 * DAY;
pub(super) const SEAT_LIMIT: u64 = 5_000_000;

#[cdk_rsx::dto]
pub struct BallotCapacity {
    pub limit: u64,
    pub submitted: u64,
    pub remaining: u64,
}

#[cdk_rsx::query]
fn ballot_capacity() -> BallotCapacity {
    select(|d| BallotCapacity {
        limit: SEAT_LIMIT,
        submitted: d.submitted_seats,
        remaining: SEAT_LIMIT - d.submitted_seats,
    })
}

// One record per remaining page, at most high - 1 direct votes and a
// finalization. The proposer's Yes shares the final page. The high-water
// mark is bounded by MAX_NEURONS, including ineligible and exited seats.
fn reservation(data: &Data, high: u64, action: &Action) -> i32 {
    (high + high.div_ceil(PAGE)) as i32
        + i32::from(policy::slots(action))
        + reward_slots(data, high)
}

// Only a fresh enabled launch can create reward obligations. In particular
// a pre-upgrade active proposal still has its original reservation.
fn reward_slots(data: &Data, high: u64) -> i32 {
    if parameters(data).enabled() {
        rewards::slots(high)
    } else {
        0
    }
}

fn consume(tx: &mut Tx<'_>, p: &Proposal) -> Result<i32, String> {
    let active = tx
        .plan
        .active
        .iter_mut()
        .find(|a| a.id == p.id)
        .ok_or("missing proposal reservation")?;
    if active.reserved <= 1 + i32::from(policy::slots(&p.action)) + reward_slots(tx.data, p.high) {
        return Err("no voting slots remain".into());
    }
    active.reserved -= 1;
    Ok(-1)
}

#[derive(serde::Serialize)]
pub(crate) enum Change {
    Submit {
        id: u64,
        owner: Principal,
        at: u64,
        title: String,
        action: Action,
        config: Network,
    },
    Scan {
        id: u64,
        cursor: u64,
        at: u64,
    },
    Vote {
        id: u64,
        owner: Principal,
        yes: bool,
        at: u64,
    },
    Close {
        id: u64,
        at: u64,
    },
    KeyVote {
        id: u64,
        neuron_id: u64,
        signer: Principal,
        revision: u64,
        yes: bool,
        at: u64,
    },
    // Keep the five original variants in order for retained action bytes.
    SubmitNeuron {
        id: u64,
        owner: Principal,
        neuron_id: u64,
        at: u64,
        title: String,
        action: Action,
        config: Network,
    },
    VoteNeuron {
        id: u64,
        owner: Principal,
        neuron_id: u64,
        yes: bool,
        at: u64,
    },
    Seal {
        id: u64,
        at: u64,
    },
    // Append only. The original submit variants reproduce the old rule.
    Motion {
        id: u64,
        owner: Principal,
        neuron_id: Option<u64>,
        at: u64,
        title: String,
        config: Network,
    },
    Metadata {
        id: u64,
        owner: Principal,
        neuron_id: u64,
        at: u64,
        title: String,
        patch: metadata::Metadata,
        config: Network,
    },
    MetadataVote {
        id: u64,
        owner: Principal,
        neuron_id: u64,
        at: u64,
        digest: Vec<u8>,
        yes: bool,
    },
}

pub(super) fn audit(change: &Change, delta: i32) -> (u8, u64, i32) {
    let (kind, id) = match *change {
        Change::Submit { id, .. } => (20, id),
        Change::Scan { id, .. } => (21, id),
        Change::Vote { id, .. } => (22, id),
        Change::Close { id, .. } => (23, id),
        Change::KeyVote { id, .. } => (24, id),
        Change::SubmitNeuron { id, .. } => (25, id),
        Change::VoteNeuron { id, .. } => (26, id),
        Change::Seal { id, .. } => (27, id),
        Change::Motion { id, .. } => (28, id),
        Change::Metadata { id, .. } => (29, id),
        Change::MetadataVote { id, .. } => (38, id),
    };
    (kind, id, delta)
}

pub(super) fn freeze(data: &Data, p: &Proposal, n: Neuron) -> Ballot {
    let motion = matches!(p.action, Action::Motion);
    Ballot {
        id: n.id,
        owner: n.owner,
        power: if motion && p.status == NEW_MOTION {
            motion_weight(data, &n, p.created)
        } else {
            weight(data, &n, p.created)
        },
        follow: if motion { n.follow } else { 0 },
        followers: if motion { n.followers } else { Vec::new() },
        vote: 0,
        copied: false,
    }
}

impl Proposal {
    fn critical(&self) -> bool {
        !matches!(self.action, Action::Motion)
    }
    fn window(&self) -> (u64, u64) {
        if self.critical() {
            (5 * DAY, 5 * DAY / 2)
        } else {
            (MOTION_WINDOW, DAY)
        }
    }
    fn extend(&mut self, at: u64) {
        let (period, quiet) = self.window();
        let left = (quiet + period / 2).saturating_sub(at.saturating_sub(self.opened) / 2);
        self.deadline = self
            .deadline
            .max(at.saturating_add(left))
            .min(self.opened.saturating_add(period + 2 * quiet));
    }
    pub(super) fn leads(&self) -> bool {
        let threshold = if self.critical() { 67 } else { 50 };
        100 * u128::from(self.yes) > threshold * (u128::from(self.yes) + u128::from(self.no))
    }
    pub(super) fn passes(&self) -> bool {
        let floor = if self.critical() { 20 } else { 3 };
        self.leads()
            && 100 * u128::from(self.yes) >= floor * u128::from(self.total)
            && (!self.critical() || self.supporters >= 2)
    }
    fn irreversible(&self) -> bool {
        !self.critical() && (self.yes > self.total / 2 || self.no >= self.total.div_ceil(2))
    }
}
// The live cap applies across primary and child positions. Also count
// early decisions among the most recent 16 submissions until their vote
// deadline. A majority cannot submit and immediately pass wave after
// wave alone. The extra scan is bounded even for migrated reward windows.
fn admission(tx: &Tx<'_>, owner: Principal, at: u64) -> Result<(), String> {
    let mut owned = 0;
    let mut count = |p: &Proposal| -> Result<(), String> {
        if tx.neuron(p.proposer).ok_or("proposer missing")?.owner == owner {
            owned += 1;
            if owned >= OWNER_OPEN {
                return Err(
                    "owner already has two open proposals or recent early decisions".into(),
                );
            }
        }
        Ok(())
    };
    for row in &tx.plan.active {
        count(&tx.proposal(row.id)?)?;
    }
    let high = tx.plan.stats.proposals;
    for id in high.saturating_sub(MAX_OPEN)..high {
        let p = tx.proposal(id + 1)?;
        if p.decided != 0 && p.deadline > at && matches!(p.action, Action::Motion) {
            count(&p)?;
        }
    }
    Ok(())
}

fn submit(
    tx: &mut Tx<'_>,
    id: u64,
    mut proposer: Neuron,
    at: u64,
    title: &str,
    action: &Action,
    c: &Network,
    new_motion: bool,
) -> Result<i32, String> {
    if new_motion && !matches!(action, Action::Motion) {
        return Err("invalid motion".into());
    }
    let power = if new_motion { motion_weight } else { weight };
    if title.len() > 256 || title.trim().is_empty() || title.chars().any(char::is_control) {
        return Err("invalid title".into());
    }
    let s = &tx.plan.stats;
    if s.open >= MAX_OPEN {
        return Err("proposal limit reached".into());
    }
    if s.builder != 0 {
        return Err("roll already building".into());
    }
    if s.proposals.checked_add(1) != Some(id) {
        return Err("stale proposal id".into());
    }
    // A compact digest alone is never sufficient to submit an edit.
    if !matches!(action, Action::ManageSnsMetadata { .. }) || !tx.plan.metadata.staged(id) {
        policy::validate(c, s, action)?;
    }
    if proposer.held != 0
        || power(tx.data, &proposer, at) == 0
        || proposer
            .stake
            .saturating_sub(proposer.fees)
            .saturating_sub(s.fee)
            <= c.token_fee
    {
        return Err("ineligible neuron or rejection fee in progress".into());
    }
    admission(tx, proposer.owner, at)?;
    let high = s.neurons;
    let fee = s.fee;
    // Closed and cancelled rolls can still own historical cells. Charge
    // the frozen high-water mark once, independently of voter turnout.
    let submitted = tx
        .data
        .submitted_seats
        .checked_add(high)
        .filter(|&n| n <= SEAT_LIMIT)
        .ok_or("retained ballot capacity reached")?;
    tx.plan.submitted_seats = Some(submitted);
    let p = Proposal {
        id,
        proposer: proposer.id,
        title: title.to_owned(),
        action: action.clone(),
        created: at,
        high,
        fee,
        status: if new_motion { NEW_MOTION } else { "Building" }.into(),
        cursor: 0,
        total: 0,
        yes: 0,
        no: 0,
        opened: 0,
        decided: 0,
        deadline: 0,
        supporters: 0,
    };
    tx.plan.stats.proposals = id;
    tx.plan.stats.builder = id;
    tx.plan.stats.open += 1;
    let reserved = reservation(tx.data, high, action);
    tx.plan.active.push(Active { id, reserved });
    tx.plan.proposals.insert(id, p);
    if let Some(actor) = tx.plan.signer {
        tx.plan.rights.submitter = Some((id, actor));
    }
    proposer.held = fee;
    tx.save(proposer);
    Ok(reserved)
}

fn close(tx: &mut Tx<'_>, p: &mut Proposal, at: u64, cancelled: bool) -> Result<i32, String> {
    let mut proposer = tx.neuron(p.proposer).ok_or("proposer missing")?;
    if proposer.held != p.fee {
        return Err("proposal hold mismatch".into());
    }
    proposer.held = 0;
    p.decided = at;
    p.status = if cancelled {
        "Cancelled"
    } else if p.passes() {
        "Adopted"
    } else {
        proposer.fees += p.fee;
        "Rejected"
    }
    .into();
    if tx.plan.stats.builder == p.id {
        tx.plan.stats.builder = 0;
    }
    // An adopted critical decision keeps only its first attempt. Returning
    // the voting slot never requires new capacity, even on cancellation.
    let index = tx
        .plan
        .active
        .iter()
        .position(|a| a.id == p.id)
        .ok_or("missing proposal reservation")?;
    let reserved = tx.plan.active.remove(index).reserved;
    let keep = if p.status == "Adopted" {
        policy::slots(&p.action)
    } else {
        0
    };
    let rewards_due = if cancelled {
        0
    } else {
        reward_slots(tx.data, p.high)
    };
    let retained = i32::from(keep) + rewards_due;
    if reserved <= retained {
        return Err("missing finalization slot".into());
    }
    if keep != 0 {
        tx.plan.mandate = Some(([at, p.id], Some(keep)));
    }
    tx.plan.stats.open -= 1;
    tx.save(proposer);
    if !cancelled && parameters(tx.data).enabled() {
        if !p.critical() && at < p.deadline {
            // The final scan or decisive vote consumes one record. Keep the
            // rest (including one seal) separate from the open proposal list.
            if reserved <= 1 + rewards_due {
                return Err("missing motion sealing slot".into());
            }
            tx.plan.window = Some(([p.deadline, p.id], Some(reserved - 1)));
            return Ok(-1);
        }
        rewards::closed(tx, p);
    }
    Ok(retained - reserved)
}

// A decided motion can still earn participation rewards. Its fee, result
// and deadline are already final. Only this record can transfer its reserve
// into the rewards queue, so replay cannot enroll the same motion twice.
fn seal(tx: &mut Tx<'_>, p: &Proposal, at: u64) -> Result<i32, String> {
    let key = [p.deadline, p.id];
    if at < p.deadline || p.critical() || !parameters(tx.data).enabled() {
        return Err("not a due rewards window".into());
    }
    let reserved = *tx.data.windows.get(&key).ok_or("no rewards window")?;
    let keep = rewards::slots(p.high);
    if reserved <= keep {
        return Err("missing motion sealing slot".into());
    }
    tx.plan.window = Some((key, None));
    rewards::closed(tx, p);
    Ok(keep - reserved)
}

fn count(tx: &mut Tx<'_>, p: &mut Proposal, mut b: Ballot, yes: bool, copied: bool) {
    b.copied = copied;
    b.vote = if yes { 1 } else { 2 };
    if yes {
        p.yes += b.power;
        // A direct critical vote contributes its own frozen power. Splitting
        // cannot give its owner more than one of the two required signatures.
        // Each action contains at most one direct ballot.
        if !copied && !p.critical() {
            p.supporters += 1;
        } else if !copied {
            permissions::support(tx, p, b.owner);
        }
    } else {
        p.no += b.power;
    }
    tx.plan.ballots.insert([p.id, b.id], b);
}

fn cast(tx: &mut Tx<'_>, p: &mut Proposal, id: u64, yes: bool, at: u64) -> Result<i32, String> {
    if at >= p.deadline || at < p.opened {
        return Err("not open or past deadline".into());
    }
    let window = if p.status == "Open" {
        None
    } else {
        let key = [p.deadline, p.id];
        let reserved = *tx
            .data
            .windows
            .get(&key)
            .ok_or("not open or past deadline")?;
        if p.critical() || at < p.decided || reserved <= 1 + reward_slots(tx.data, p.high) {
            return Err("no rewards ballot reserved".into());
        }
        Some((key, reserved - 1))
    };
    let direct = tx
        .ballot(p.id, id)
        .filter(|b| b.power > 0)
        .ok_or("ineligible voter")?;
    if direct.vote != 0 {
        return Err("already voted".into());
    }
    let before = p.leads();
    let passing = p.passes();
    if !p.critical() {
        for child in &direct.followers {
            if let Some(b) = tx.ballot(p.id, *child)
                && b.follow == id
                && b.vote == 0
                && b.power > 0
            {
                count(tx, p, b, yes, true);
            }
        }
    }
    count(tx, p, direct, yes, false);
    if let Some((key, remaining)) = window {
        tx.plan.window = Some((key, Some(remaining)));
        return Ok(-1);
    }
    if p.irreversible() {
        return close(tx, p, at, false);
    }
    if before != p.leads() || passing != p.passes() {
        p.extend(at);
    }
    // Copies share this record. Their unused slots stay held until close.
    consume(tx, p)
}
fn scan(tx: &mut Tx<'_>, p: &mut Proposal, cursor: u64, at: u64) -> Result<i32, String> {
    if !(p.status == "Building" || (p.status == NEW_MOTION && !p.critical()))
        || tx.plan.stats.builder != p.id
        || p.cursor != cursor
    {
        return Err("stale roll or cursor".into());
    }
    if at.saturating_sub(p.created) >= DAY {
        return close(tx, p, at, true);
    }
    let end = (cursor + PAGE).min(p.high);
    // Each cursor names one page. A saved cell takes precedence even
    // when it has zero power. Refuse a gap before publishing this page.
    let mut neurons = tx.data.neurons.range(cursor + 1..=end);
    let frozen = tx.data.pages.get(&[p.id, cursor / PAGE]);
    for (offset, id) in (cursor + 1..=end).enumerate() {
        let (_, row) = neurons
            .next()
            .filter(|(key, _)| **key == id)
            .ok_or("missing neuron")?;
        let power = if let Some(saved) = frozen.and_then(|rows| rows.saved(offset)) {
            saved.power
        } else {
            let b = freeze(tx.data, p, row.snapshot(id));
            let weight = b.power;
            if weight > 0 {
                tx.plan.ballots.insert([p.id, id], b);
            }
            weight
        };
        p.total = p.total.checked_add(power).ok_or("voting power overflow")?;
    }
    p.cursor = end;
    if end < p.high {
        return consume(tx, p);
    }
    tx.plan.stats.builder = 0;
    p.status = "Open".into();
    p.opened = at;
    p.deadline = at.checked_add(p.window().0).ok_or("deadline overflow")?;
    tx.plan.signer = tx.data.submitters.get(&p.id).copied();
    cast(tx, p, p.proposer, true, at)
}

pub(super) fn decide(tx: &mut Tx<'_>, change: &Change) -> Result<i32, String> {
    if !tx.plan.stats.live {
        return Err("governance inactive".into());
    }
    let (p, delta) = match change {
        Change::Metadata {
            id,
            owner,
            neuron_id,
            at,
            title,
            patch,
            config,
        } => {
            let n = tx.owned(*owner, *neuron_id)?;
            let action = metadata::stage(tx, *id, patch)?;
            return submit(tx, *id, n, *at, title, &action, config, false);
        }
        Change::MetadataVote {
            id,
            owner,
            neuron_id,
            at,
            yes,
            digest,
        } => {
            tx.owned(*owner, *neuron_id)?;
            let mut p = tx.proposal(*id)?;
            metadata::reviewed(&p, digest)?;
            let delta = cast(tx, &mut p, *neuron_id, *yes, *at)?;
            (p, delta)
        }
        Change::Submit {
            id,
            owner,
            at,
            title,
            action,
            config,
        } => {
            let n = tx.member(*owner).ok_or("no neuron")?;
            return submit(tx, *id, n, *at, title, action, config, false);
        }
        Change::SubmitNeuron {
            id,
            owner,
            neuron_id,
            at,
            title,
            action,
            config,
        } => {
            let n = tx.owned(*owner, *neuron_id)?;
            return submit(tx, *id, n, *at, title, action, config, false);
        }
        Change::Motion {
            id,
            owner,
            neuron_id,
            at,
            title,
            config,
        } => {
            let n = match neuron_id {
                Some(selected) => tx.owned(*owner, *selected)?,
                None => tx.member(*owner).ok_or("no neuron")?,
            };
            return submit(tx, *id, n, *at, title, &Action::Motion, config, true);
        }
        Change::Scan { id, cursor, at } => {
            let mut p = tx.proposal(*id)?;
            let delta = scan(tx, &mut p, *cursor, *at)?;
            (p, delta)
        }
        Change::Vote { id, owner, yes, at } => {
            let mut p = tx.proposal(*id)?;
            if matches!(p.action, Action::ManageSnsMetadata { .. }) {
                return Err("review the exact profile digest".into());
            }
            // Owner slots are permanent, including after disbursement.
            let voter = *tx.data.owners.get(owner).ok_or("ineligible neuron")?;
            let delta = cast(tx, &mut p, voter, *yes, *at)?;
            (p, delta)
        }
        Change::VoteNeuron {
            id,
            owner,
            neuron_id,
            yes,
            at,
        } => {
            tx.owned(*owner, *neuron_id)?;
            let mut p = tx.proposal(*id)?;
            if matches!(p.action, Action::ManageSnsMetadata { .. }) {
                return Err("review the exact profile digest".into());
            }
            let delta = cast(tx, &mut p, *neuron_id, *yes, *at)?;
            (p, delta)
        }
        Change::KeyVote {
            id,
            neuron_id,
            signer,
            revision,
            yes,
            at,
        } => {
            let mut p = tx.proposal(*id)?;
            motion_key::authorize(tx.data, &p, *neuron_id, *signer, *revision)?;
            let delta = cast(tx, &mut p, *neuron_id, *yes, *at)?;
            (p, delta)
        }
        Change::Close { id, at } => {
            let mut p = tx.proposal(*id)?;
            if p.status != "Open" || *at < p.deadline {
                return Err("not open or deadline not reached".into());
            }
            let delta = close(tx, &mut p, *at, false)?;
            (p, delta)
        }
        Change::Seal { id, at } => {
            let p = tx.proposal(*id)?;
            return seal(tx, &p, *at);
        }
    };
    tx.plan.proposals.insert(p.id, p);
    Ok(delta)
}

// Predict the delta for history admission. The reducer must reproduce it.
// Nonterminal pages can skip a second traversal of the ballot indexes.
pub(super) fn dispatch(change: Change) -> Result<(), String> {
    send(change, None)
}
pub(super) fn send(change: Change, auth: Option<Authority>) -> Result<(), String> {
    let delta = select(|d| match &change {
        Change::Motion { .. } => Ok(reservation(d, standings(d).neurons, &Action::Motion)),
        Change::Metadata { .. } => Ok(reservation(
            d,
            standings(d).neurons,
            &Action::ManageSnsMetadata { digest: Vec::new() },
        )),
        Change::Submit { action, .. } | Change::SubmitNeuron { action, .. } => {
            Ok(reservation(d, standings(d).neurons, action))
        }
        Change::Scan { id, cursor, at } => {
            let p = proposal_of(d, *id).ok_or("unknown proposal")?;
            if *cursor != p.cursor {
                return Err("stale cursor".into());
            }
            if at.saturating_sub(p.created) < DAY && (*cursor + PAGE < p.high || p.critical()) {
                Ok(-1)
            } else {
                decide(&mut Tx::new(d), &change)
            }
        }
        Change::Vote { .. }
        | Change::MetadataVote { .. }
        | Change::VoteNeuron { .. }
        | Change::KeyVote { .. }
        | Change::Close { .. }
        | Change::Seal { .. } => {
            let mut tx = Tx::new(d);
            tx.plan.signer = auth.map(|a| a.actor);
            decide(&mut tx, &change)
        }
    })?;
    commit(permissions::checked(Command::Poll(change, delta), auth, 0)).map(|_| ())
}

pub(super) const PROPOSAL_LIMITS: cdk_rsx::wire::Limits = cdk_rsx::wire::Limits {
    bytes: 2048,
    ..cdk_rsx::wire::DEFAULT_LIMITS
};
#[cdk_rsx::update(request_limits=PROPOSAL_LIMITS)]
fn propose(title: String, action: metadata::ClassicAction) -> Result<u64, String> {
    propose_for(None, title, action.into())
}

#[cdk_rsx::update(request_limits=PROPOSAL_LIMITS)]
fn propose_neuron(
    neuron_id: u64,
    title: String,
    action: metadata::ClassicAction,
) -> Result<u64, String> {
    propose_for(Some(neuron_id), title, action.into())
}

fn propose_for(selected: Option<u64>, title: String, action: Action) -> Result<u64, String> {
    submit_as(selected, title, action, None)
}
fn submit_as(
    selected: Option<u64>,
    title: String,
    action: Action,
    auth: Option<Authority>,
) -> Result<u64, String> {
    let config = crate::live()?;
    let id = stats()
        .proposals
        .checked_add(1)
        .ok_or("proposal IDs exhausted")?;
    let owner = permissions::acting_owner(auth);
    let at = crate::now();
    send(
        match (action, selected) {
            (Action::Motion, neuron_id) => Change::Motion {
                id,
                owner,
                neuron_id,
                at,
                title,
                config,
            },
            (action, Some(neuron_id)) => Change::SubmitNeuron {
                id,
                owner,
                neuron_id,
                at,
                title,
                action,
                config,
            },
            (action, None) => Change::Submit {
                id,
                owner,
                at,
                title,
                action,
                config,
            },
        },
        auth,
    )?;
    Ok(id)
}

#[cdk_rsx::update(request_limits=PROPOSAL_LIMITS)]
fn propose_as_delegate(
    id: u64,
    revision: u64,
    title: String,
    action: metadata::ClassicAction,
) -> Result<u64, String> {
    let a = permissions::authority(id, revision, permissions::SUBMIT)?;
    submit_as(Some(id), title, action.into(), Some(a))
}
#[cdk_rsx::update]
fn vote_as_delegate(id: u64, revision: u64, proposal_id: u64, yes: bool) -> Result<(), String> {
    let a = permissions::authority(id, revision, permissions::VOTE)?;
    send(
        Change::VoteNeuron {
            id: proposal_id,
            owner: a.owner,
            neuron_id: id,
            yes,
            at: crate::now(),
        },
        Some(a),
    )
}

#[cdk_rsx::update]
fn continue_roll(id: u64, cursor: u64) -> Result<u64, String> {
    crate::live()?;
    dispatch(Change::Scan {
        id,
        cursor,
        at: crate::now(),
    })?;
    let p = proposal(id).expect("recorded proposal");
    if p.status == "Cancelled" {
        return Err("roll cancelled at timeout".into());
    }
    Ok(p.cursor)
}

#[cdk_rsx::update]
fn vote(id: u64, yes: bool) -> Result<(), String> {
    crate::live()?;
    dispatch(Change::Vote {
        id,
        owner: crate::caller(),
        yes,
        at: crate::now(),
    })
}

#[cdk_rsx::update]
fn vote_neuron(proposal_id: u64, neuron_id: u64, yes: bool) -> Result<(), String> {
    crate::live()?;
    dispatch(Change::VoteNeuron {
        id: proposal_id,
        owner: crate::caller(),
        neuron_id,
        yes,
        at: crate::now(),
    })
}

/// A decided motion can continue accepting participation votes until this
/// instant. Individual eligibility still depends on the frozen ballot.
#[cdk_rsx::query]
fn reward_vote_deadline(id: u64) -> Option<u64> {
    let now = crate::now();
    select(|d| {
        let p = proposal_of(d, id)?;
        (parameters(d).enabled()
            && now < p.deadline
            && (p.status == "Open" || d.windows.contains_key(&[p.deadline, id])))
        .then_some(p.deadline)
    })
}

#[cdk_rsx::update]
fn finalize(id: u64) -> Result<String, String> {
    crate::live()?;
    let p = proposal(id).ok_or("unknown proposal")?;
    let at = crate::now();
    if p.status != "Open" && p.status != "Building" {
        if at >= p.deadline && select(|d| d.windows.contains_key(&[p.deadline, id])) {
            dispatch(Change::Seal { id, at })?;
        }
        return Ok(p.status);
    }
    dispatch(Change::Close { id, at })?;
    Ok(proposal(id).expect("recorded proposal").status)
}

// Do not freeze a reward batch while a decision at or before its cutoff
// still needs to seal. At most sixteen open proposals and one queue head.
fn due_window(d: &Data, at: u64) -> Option<Change> {
    let (&[deadline, id], _) = d.windows.first_key_value()?;
    (deadline <= at).then_some(Change::Seal { id, at })
}

fn due_open(d: &Data, at: u64) -> Option<Change> {
    d.active.iter().find_map(|active| {
        let p = proposal_of(d, active.id).expect("active proposal");
        (p.status == "Open" && at >= p.deadline).then_some(Change::Close { id: p.id, at })
    })
}

pub(super) fn unsealed(d: &Data, through: u64) -> bool {
    due_window(d, through).is_some() || due_open(d, through).is_some()
}

pub(super) fn seal_due(at: u64) -> Result<bool, String> {
    if let Some(change) = select(|d| due_window(d, at).or_else(|| due_open(d, at))) {
        dispatch(change)?;
        return Ok(true);
    }
    Ok(false)
}

pub(crate) fn advance() {
    let at = crate::now();
    let next = select(|d| {
        due_open(d, at).or_else(|| {
            let id = standings(d).builder;
            if id == 0 {
                return None;
            }
            let p = proposal_of(d, id).expect("active builder");
            Some(Change::Scan {
                id,
                cursor: p.cursor,
                at,
            })
        })
    });
    if let Some(change) = next {
        dispatch(change).expect("reserved roll or finalization");
    }
    // Keep an active builder making progress even in a burst of expired
    // motions. A voter can also seal any specific window via finalize.
    if let Some(change) = select(|d| due_window(d, at)) {
        dispatch(change).expect("reserved rewards window");
    }
    policy::expire_one(at);
}
