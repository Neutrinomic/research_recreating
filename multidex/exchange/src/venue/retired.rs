//! A projection of the private, unpruned Rechain journal. Only displaced
//! withdrawals live here. The first ORDINARY_MOVES rows are never recycled.
use crate::{
    Action,
    engine::REPLAY,
    history::VenueLog,
    state::{ASSETS, Data, FEE_V1, MOVES, ORDINARY_MOVES, SEATS, Transfer},
};
use cdk_rsx::Principal;
use cdk_rsx_reactor::{Error, Result};
use cdk_rsx_rechain::{Chain, ReadContext, Stats, TransactionRange, View, block};
use cdk_rsx_store::Access;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(crate) struct Index {
    pub(super) frozen: [bool; ASSETS],
    receipts: BTreeMap<(Principal, u64), Transfer>,
    spent: BTreeSet<(u8, u64)>,
}

impl Index {
    // One extra key distinguishes a full last page without scanning the archive.
    pub(super) fn page(&self, who: Principal, after: u64, limit: u8) -> (Vec<Transfer>, bool) {
        use std::ops::Bound::{Excluded, Included};
        let mut rows = self
            .receipts
            .range((Excluded((who, after)), Included((who, u64::MAX))));
        let page = rows
            .by_ref()
            .take(usize::from(limit.min(64)))
            .map(|(_, t)| *t)
            .collect();
        (page, rows.next().is_some())
    }

    // Historical reconstruction only. The live reserve reducer owns these latches.
    // Old v1 images could reopen manually after a deficit. New admissions
    // forbid reopening until each affected asset has a recorded repair.
    pub(super) fn latch(&mut self, a: &Action, ticket_asset: Option<u8>) -> Result<()> {
        let (asset, value) = match a.op {
            2 if a.side == 0 => {
                self.frozen.fill(false);
                return Ok(());
            }
            7 | 8 if a.price == 1 => (
                ticket_asset.ok_or(Error::Corrupt("missing deficit ticket"))?,
                true,
            ),
            19 => (a.asset, true),
            22 => (a.asset, false),
            _ => return Ok(()),
        };
        *self
            .frozen
            .get_mut(asset as usize)
            .ok_or(Error::Corrupt("invalid freeze asset"))? = value;
        Ok(())
    }

    pub(super) fn get(&self, who: Principal, key: u64) -> Option<Transfer> {
        self.receipts.get(&(who, key)).copied()
    }

    pub(super) fn insert(&mut self, t: Transfer) -> Result<()> {
        // A withdrawal always pays its owner. Only a posted transfer consumes
        // a ledger block, including block zero. A scan cursor never does.
        let key = (t.destination, t.key);
        if t.kind != 2 || !matches!(t.status, 4..=7) || self.receipts.contains_key(&key) {
            return Err(Error::Corrupt("invalid or duplicate retired withdrawal"));
        }
        if t.status == 4 && !self.spent.insert((t.asset, t.block)) {
            return Err(Error::Corrupt("retired withdrawals share a ledger block"));
        }
        self.receipts.insert(key, t);
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn check(&self, d: &Data, a: &Action) -> std::result::Result<(), u8> {
        self.check_with(d, a, self.frozen)
    }
    pub(super) fn check_with(
        &self,
        d: &Data,
        a: &Action,
        flags: [bool; ASSETS],
    ) -> std::result::Result<(), u8> {
        let frozen = |asset: u8| flags.get(asset as usize).copied().unwrap_or(false);
        match a.op {
            2 if a.side == 0 && flags.contains(&true) => return Err(18),
            19 if frozen(a.asset) => return Err(REPLAY),
            22 if !frozen(a.asset) => return Err(REPLAY),
            4 if frozen(a.asset)
                && d.transfer(a.who, a.key).is_none()
                && !self.receipts.contains_key(&(a.who, a.key)) =>
            {
                return Err(18);
            }
            5 => {
                if let Some(i) = d.transfer(a.who, a.key) {
                    let t = d.transfers[i];
                    if t.kind == 2 && matches!(t.status, 1 | 3) && frozen(t.asset) {
                        return Err(18);
                    }
                }
            }
            _ => (),
        }
        if matches!(a.op, 1 | 2 | 19 | 22) {
            return Ok(());
        }
        if let Some(t) = self.receipts.get(&(a.who, a.key)) {
            return Err(match a.op {
                4 if (a.asset, a.amount, a.extra) == (t.asset, t.amount, t.expires) => REPLAY,
                5 if t.status == 4 => REPLAY,
                5 => 13,
                6 if t.status == 4 && t.block == a.index => REPLAY,
                6 => 15,
                7 | 8 => REPLAY,
                15 if t.status == 6 => REPLAY,
                15 | 20 | 21 => 9,
                _ => 10,
            });
        }
        if matches!(a.op, 18 | 28) && self.receipts.contains_key(&(a.who, a.index)) {
            return Err(10);
        }
        let asset = match a.op {
            // Takt evidence carries the ticket key and block, not the asset.
            6 => d.transfer(a.who, a.key).map(|i| d.transfers[i].asset),
            9 | 17 => Some(a.asset),
            _ => None,
        };
        if asset.is_some_and(|s| self.spent.contains(&(s, a.index))) {
            return Err(15);
        }
        Ok(())
    }
}

/// Capture the old receipt before planning. Only Rechain's commit listener
/// installs it, so even a late storage refusal leaves the index untouched.
pub(super) fn candidate(d: &Data, a: &Action) -> Option<Transfer> {
    if a.op != 4 || d.moves as usize <= ORDINARY_MOVES {
        return None;
    }
    let owner = d.seat(a.who)?;
    d.transfers[ORDINARY_MOVES..d.moves as usize]
        .iter()
        .find(|t| (t.owner, t.asset) == (owner, a.asset))
        .copied()
}

pub(super) fn complete<A: Access>(d: &Data, history: &View<'_, A>) -> Result<Stats> {
    if d.moves as usize > MOVES || d.count as usize > SEATS {
        return Err(Error::Corrupt(
            "exchange transfer or owner count exceeds capacity",
        ));
    }
    history
        .stats(VenueLog::ID)?
        .filter(|s| {
            s.recorded
                && s.first_index == 0
                && s.next_index == d.revision
                && s.local_records == s.next_index
                && s.phash.is_some() == (s.next_index != 0)
        })
        .ok_or(Error::Corrupt(
            "exchange needs its complete recorded history",
        ))
}

/// Reconstruct only withdrawal receipts from accepted actions. No balances,
/// order books, external calls or Takt continuations are replayed on startup.
pub(super) fn rebuild<A: Access>(
    data: &super::Mem::Data,
    history: View<'_, A>,
    source: Principal,
) -> Result<Index> {
    let d = &data.economy;
    let stats = complete(d, &history)?;
    if data.guard_revision > d.revision
        || data.guard_revision == 0 && !data.guard_receipts.is_empty()
    {
        return Err(Error::Corrupt("invalid price profile"));
    }
    // Even before the first replacement, verify that a retained activation
    // has not been lost. The transfer count alone cannot establish that.
    if d.revision == 0 {
        return Ok(Index::default());
    }
    let context = ReadContext {
        caller: source,
        now_ns: 0,
    };
    let mut replacements = 0;
    let mut staged = 0;
    let mut guarded = 0;
    let mut projection = Projection::default();
    let mut next = 0;
    let mut parent = None;
    while next < stats.next_index {
        let range = TransactionRange {
            start: next,
            length: 256,
        };
        let page = history
            .get_blocks(VenueLog::ID, &[range], &context)?
            .map_err(|_| Error::Corrupt("cannot read private venue history"))?;
        if page.log_length != stats.next_index || page.blocks.is_empty() {
            return Err(Error::Corrupt("incomplete venue history page"));
        }
        for item in page.blocks {
            // get_blocks already checks the source, domain, contract and index.
            if item.id != next || item.block.header.context.phash != parent {
                return Err(Error::Corrupt("broken venue history link"));
            }
            parent = Some(item.block.hash());
            let original = item
                .block
                .into_original()
                .map_err(|_| Error::Corrupt("missing original venue action"))?;
            let a = block::decode::<Action>(&original.payload)
                .map_err(|_| Error::Corrupt("undecodable venue action"))?;
            if !super::guard::matches_record(data, &a, next + 1) {
                return Err(Error::Corrupt("price profile or evidence mismatch"));
            }
            if matches!(a.op, 41..=45) && data.guard_revision != 0 && next >= data.guard_revision {
                guarded += 1;
            }
            if a.op == super::replacement::REPLACE {
                if !super::replacement::matches_record(data, &a, next + 1) {
                    return Err(Error::Corrupt("replacement action and receipt disagree"));
                }
                replacements += 1;
            }
            if matches!(a.op, 42..=45) {
                if !super::stage_replace::matches_record(data, &a, next + 1) {
                    return Err(Error::Corrupt(
                        "staged replacement action and receipt disagree",
                    ));
                }
                staged += 1;
            }
            projection.accept(d, &a)?;
            next += 1;
        }
    }
    if parent != stats.phash || next != stats.next_index {
        return Err(Error::Corrupt("venue history tip mismatch"));
    }
    if guarded != data.guard_receipts.len()
        || replacements != data.replacements.len()
        || staged != data.stage_replacements.len()
    {
        return Err(Error::Corrupt("unrecorded replacement receipt"));
    }
    projection.finish(d)
}

#[derive(Default)]
struct Projection {
    ordinary: usize,
    // At most one current tail key per owner and asset during replay.
    latest: BTreeMap<(Principal, u8), u64>,
    tail: BTreeMap<(Principal, u64), Transfer>,
    retired: Index,
}

impl Projection {
    fn accept(&mut self, d: &Data, a: &Action) -> Result<()> {
        let ticket_asset = if matches!(a.op, 7 | 8) && a.price == 1 {
            self.tail
                .get(&(a.who, a.key))
                .map(|t| t.asset)
                .or_else(|| d.transfer(a.who, a.key).map(|i| d.transfers[i].asset))
        } else {
            None
        };
        self.retired.latch(a, ticket_asset)?;
        match a.op {
            3 | 4 | 9 | 16 if self.ordinary < ORDINARY_MOVES => {
                self.ordinary += 1;
            }
            4 => {
                if a.profile != 1 || a.asset as usize >= ASSETS {
                    return Err(Error::Corrupt("unknown withdrawal profile"));
                }
                let owner = d
                    .seat(a.who)
                    .ok_or(Error::Corrupt("missing withdrawal owner"))?;
                if let Some(key) = self.latest.insert((a.who, a.asset), a.key) {
                    let old = self
                        .tail
                        .remove(&(a.who, key))
                        .ok_or(Error::Corrupt("missing predecessor withdrawal"))?;
                    self.retired.insert(old)?;
                }
                let key = (a.who, a.key);
                let t = Transfer {
                    owner,
                    asset: a.asset,
                    kind: 2,
                    codec: crate::ledger::CODEC_V1,
                    key: a.key,
                    amount: a.amount,
                    fee: FEE_V1[a.asset as usize],
                    created: a.when,
                    expires: a.extra,
                    destination: a.who,
                    block: a.index,
                    status: 1,
                    ..Default::default()
                };
                if self.retired.receipts.contains_key(&key) || self.tail.insert(key, t).is_some() {
                    return Err(Error::Corrupt("reused withdrawal key"));
                }
            }
            5..=8 | 15 | 20 | 21 => {
                if let Some(t) = self.tail.get_mut(&(a.who, a.key)) {
                    advance(t, a)?;
                }
            }
            // Key closure (36) and internal pool actions (37–40) and replacements (41–45) create no ledger transfer.
            1 | 2 | 10..=14 | 17..=19 | 22..=24 | 26 | 27 | 28 | 29..=46 => (),
            _ => return Err(Error::Corrupt("unsupported action in withdrawal history")),
        }
        Ok(())
    }

    fn finish(mut self, d: &Data) -> Result<Index> {
        let moves = d.moves as usize;
        if moves > MOVES || self.ordinary + self.tail.len() != moves {
            return Err(Error::Corrupt("withdrawal row count mismatch"));
        }
        for (i, t) in d.transfers[..moves].iter().enumerate() {
            if t.owner == 0 || t.owner > d.count {
                return Err(Error::Corrupt("invalid transfer owner"));
            }
            let key = (d.user(t.owner).who, t.key);
            if self.retired.receipts.contains_key(&key)
                || (t.status == 4 && self.retired.spent.contains(&(t.asset, t.block)))
            {
                return Err(Error::Corrupt(
                    "live transfer conflicts with retired receipt",
                ));
            }
            if i >= ORDINARY_MOVES && !self.tail.remove(&key).is_some_and(|old| same(&old, t)) {
                return Err(Error::Corrupt("withdrawal history differs from live row"));
            }
        }
        if !d.paused && self.retired.frozen.contains(&true) {
            return Err(Error::Corrupt("unpaused exchange has frozen assets"));
        }
        Ok(self.retired)
    }
}

fn advance(t: &mut Transfer, a: &Action) -> Result<()> {
    match a.op {
        5 if matches!(t.status, 1 | 3) && t.attempts < 2 => {
            t.attempts += 1;
            t.status = 2;
            t.last_send = a.when;
        }
        6 if matches!(t.status, 2 | 3) => {
            t.status = 4;
            t.block = a.index;
        }
        7 | 8 if t.status == 2 && t.attempts == a.side => {
            t.status = if a.op == 7 && t.attempts == 1 { 5 } else { 3 };
        }
        15 if t.status == 1 => t.status = 6,
        20 | 21 if matches!(t.status, 2 | 3) && t.attempts == a.side && t.block == a.index => {
            if a.op == 20 {
                t.block =
                    u64::try_from(a.price).map_err(|_| Error::Corrupt("invalid scan cursor"))?;
                t.last_send = a.extra;
            } else {
                t.status = 7;
                t.block = 0;
                t.last_send = 0;
            }
        }
        _ => return Err(Error::Corrupt("invalid withdrawal history transition")),
    }
    Ok(())
}

// Transfer's derived equality is test-only in the frozen v1 memory source.
fn same(a: &Transfer, b: &Transfer) -> bool {
    (a.owner, a.asset, a.kind, a.codec, a.key) == (b.owner, b.asset, b.kind, b.codec, b.key)
        && (a.amount, a.fee, a.created, a.expires) == (b.amount, b.fee, b.created, b.expires)
        && (a.destination, a.block, a.status, a.attempts, a.last_send)
            == (b.destination, b.block, b.status, b.attempts, b.last_send)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engine, state::SECOND};

    #[test]
    fn scan_progress_and_absence_do_not_consume_blocks() {
        let who = Principal::from_slice(&[42, 1]);
        let mut d = Box::<Data>::default();
        d.ledger[1] = Principal::from_slice(&[81, 1]);
        let mut projection = Projection::default();
        let mut commit = |action: Action| {
            d = engine::decide(&d, &action).unwrap();
            let bytes = block::encode(&action).unwrap();
            projection
                .accept(&d, &block::decode(&bytes).unwrap())
                .unwrap();
        };
        for key in 1..=ORDINARY_MOVES as u64 {
            commit(Action {
                amount: 1_000,
                asset: 1,
                index: 100 + key,
                ..Action::new(who, 9, key)
            });
        }
        let withdrawal = Action {
            amount: 1_000,
            asset: 1,
            when: SECOND,
            extra: 121 * SECOND,
            ..Action::new(who, 4, 201)
        };
        let scan = Action {
            asset: withdrawal.asset,
            amount: withdrawal.amount,
            peer: who,
            target_amount: withdrawal.when.into(),
            target_price: FEE_V1[1],
            when: 48 * 3600 * SECOND,
            side: 1,
            extra: 11,
            price: 8,
            ..Action::new(who, 20, 201)
        };
        commit(withdrawal);
        commit(Action {
            when: 2 * SECOND,
            ..Action::new(who, 5, 201)
        });
        commit(Action {
            side: 1,
            when: 3 * SECOND,
            ..Action::new(who, 8, 201)
        });
        commit(scan);
        commit(Action {
            op: 21,
            index: 8,
            price: 11,
            ..scan
        });
        commit(Action {
            key: 202,
            when: scan.when,
            extra: scan.when + 120 * SECOND,
            ..withdrawal
        });
        let index = projection.finish(&d).unwrap();
        let proved = index.get(who, 201).unwrap();
        assert_eq!(
            (
                proved.status,
                proved.block,
                proved.last_send,
                proved.attempts
            ),
            (7, 0, 0, 1)
        );
        assert!(index.spent.is_empty());
        assert_eq!(index.check(&d, &withdrawal), Err(REPLAY));
        assert_eq!(index.check(&d, &scan), Err(9));
        assert_eq!(
            index.check(
                &d,
                &Action {
                    index: 201,
                    ..Action::new(who, 18, 301)
                }
            ),
            Err(10)
        );
        assert!(index.get(Principal::from_slice(&[43, 1]), 201).is_none());
    }

    #[test]
    fn posting_uses_the_ledger_of_the_live_ticket_even_when_evidence_has_no_asset() {
        let who = Principal::from_slice(&[44, 1]);
        let mut d = Data::default();
        d.count = 1;
        d.users[0].who = who;
        d.moves = 1;
        d.transfers[0] = Transfer {
            owner: 1,
            asset: 2,
            key: 501,
            ..Default::default()
        };
        let mut index = Index::default();
        let posted = Transfer {
            owner: 1,
            kind: 2,
            status: 4,
            asset: 2,
            block: 0,
            key: 502,
            destination: who,
            ..Default::default()
        };
        index.insert(posted).unwrap();
        assert!(index.insert(Transfer { key: 503, ..posted }).is_err());
        assert!(index.get(who, 503).is_none());
        assert_eq!(index.check(&d, &Action::new(who, 6, 502)), Err(REPLAY));
        assert_eq!(index.check(&d, &Action::new(who, 6, 501)), Err(15));
        for op in [9, 17] {
            let a = Action::new(who, op, 501);
            assert_eq!(index.check(&d, &a), Ok(()));
            assert_eq!(index.check(&d, &Action { asset: 2, ..a }), Err(15));
        }
    }
}

#[test]
fn legacy_deficit_uses_the_nonzero_ticket_asset_before_new_owner_repair() {
    use crate::{engine, state::SECOND};
    let who = Principal::from_slice(&[42, 1]);
    for op in [7, 8] {
        let mut d = Box::<Data>::default();
        d.ledger[1] = Principal::from_slice(&[48, 1]);
        let mut p = Projection::default();
        for a in [
            Action {
                asset: 1,
                amount: 50_000,
                index: 1,
                ..Action::new(who, 9, 1)
            },
            Action {
                asset: 1,
                amount: 10_000,
                when: SECOND,
                extra: 301 * SECOND,
                ..Action::new(who, 4, 2)
            },
            Action {
                when: 2 * SECOND,
                ..Action::new(who, 5, 2)
            },
            // V1 omitted this ticket's asset. Its default zero is a different ledger.
            Action {
                when: 3 * SECOND,
                price: 1,
                side: 1,
                ..Action::new(who, op, 2)
            },
        ] {
            d = engine::decide(&d, &a).unwrap();
            p.accept(&d, &block::decode(&block::encode(&a).unwrap()).unwrap())
                .unwrap();
        }
        assert_eq!(p.retired.frozen, [false, true, false, false, false]);
        if op == 7 {
            let repair = Action {
                asset: 1,
                index: d.revision,
                peer: d.ledger[1],
                amount: 50_000,
                ..Action::new(who, 22, 0)
            };
            d = engine::decide(&d, &repair).unwrap();
            p.accept(&d, &repair).unwrap();
        }
        assert_eq!(
            p.finish(&d).unwrap().frozen,
            [false, op == 8, false, false, false]
        );
    }
}
