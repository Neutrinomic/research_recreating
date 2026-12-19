//! A negative lookup is useful only when the entire candidate interval
//! is covered. No client chooses a block, archive, clock or scan cursor.
//! Assumes the pinned ICP and CIV ledgers apply transfers before their
//! first await. A replicated tip read sent by the same canister after
//! dispatch closes therefore includes every possible old debit.
use super::*;
use serde::Serialize;

const PAGE: u64 = 16;
const PAGES: usize = 8;
const FUTURE_NS: u64 = 60_000_000_000;
const INCOMPLETE: &str = "incomplete settlement ledger history, keep the hold";

pub(crate) enum Search {
    Found(u64),
    Checked(Exclusion),
}

mod prefix;
pub(crate) use prefix::Prefix;

// Only the scanner constructs this input to the Funds reducer.
#[derive(Clone, Serialize, PartialEq, Eq)]
pub(crate) struct Exclusion {
    operation: u64,
    created: u64,
    ledger: Principal,
    tip: u64,
    end: u64,
    start: u64,
    cutoff: Option<u64>,
    // Derived only by joining checked reads. The existing journal commitment
    // covers the entire original end through final start, independent of paging.
    #[serde(skip)]
    prior_width: u64,
}

impl Exclusion {
    pub(crate) fn complete(&self) -> bool {
        self.start == 0 || self.cutoff.is_some()
    }

    pub(crate) fn next(&self) -> u64 {
        if self.complete() { 0 } else { self.start }
    }

    pub(crate) fn check(&self, p: &Payment, prior: Option<[u64; 3]>) -> Result<[u64; 3], String> {
        if p.id != self.operation
            || p.created_at_time != self.created
            || p.ledger != self.ledger
            || self.start >= self.end
            || self.end > self.tip
            || self.prior_width >= self.end - self.start
            || self.end - self.start - self.prior_width > PAGE * PAGES as u64
            || self.cutoff.is_some_and(|t| !too_early(t, self.created))
            || match prior {
                Some(cursor) => cursor != [self.created, self.tip, self.end],
                None => self.end != self.tip,
            }
        {
            return Err("expired settlement history changed".into());
        }
        Ok([self.created, self.tip, self.start])
    }

    #[cfg(test)]
    pub(crate) fn fixture(
        p: &Payment,
        tip: u64,
        end: u64,
        start: u64,
        cutoff: Option<u64>,
    ) -> Self {
        Self {
            operation: p.id,
            created: p.created_at_time,
            ledger: p.ledger,
            tip,
            end,
            start,
            cutoff,
            prior_width: 0,
        }
    }
}

// Both pinned implementations reject a created_at_time strictly more
// than 60 seconds ahead of ledger time. Equality remains eligible.
fn too_early(timestamp: u64, created: u64) -> bool {
    timestamp.saturating_add(FUTURE_NS) < created
}

fn args(icp: bool, start: u64, length: u64) -> Result<Vec<u8>, String> {
    if icp {
        candid::encode_one(Range { start, length })
    } else {
        candid::encode_one(vec![Range {
            start: Nat::from(start),
            length: Nat::from(length),
        }])
    }
    .map_err(|_| INCOMPLETE.into())
}

const TOKEN: &str = "icrc3_get_blocks";
async fn tip(ledger: Principal, icp: bool) -> Result<u64, String> {
    let bytes = args(icp, 0, 1)?;
    let n = if icp {
        request::<IcpPage>(ledger, "query_blocks", bytes)
            .await?
            .chain_length
    } else {
        u64::try_from(
            request::<TokenPage>(ledger, TOKEN, bytes)
                .await?
                .log_length
                .0,
        )
        .map_err(|_| INCOMPLETE)?
    };
    // A funded sale cannot have an empty source ledger.
    if n == 0 {
        return Err(INCOMPLETE.into());
    }
    Ok(n)
}

// Read only a contiguous suffix. If the range straddles an archive
// boundary, the next iteration starts at the first unread archived block.
fn suffix(start: u64, length: u64, end: u64) -> bool {
    length > 0 && length <= PAGE && start.checked_add(length) == Some(end)
}

async fn icp_suffix(ledger: Principal, end: u64) -> Result<Vec<IcpBlock>, String> {
    let length = PAGE.min(end);
    let page: IcpPage = request(ledger, "query_blocks", args(true, end - length, length)?).await?;
    if page.chain_length < end {
        return Err(INCOMPLETE.into());
    }
    if !page.blocks.is_empty() {
        if !suffix(page.first_block_index, page.blocks.len() as u64, end) {
            return Err(INCOMPLETE.into());
        }
        return Ok(page.blocks);
    }
    let mut routes = page
        .archived_blocks
        .iter()
        .filter(|r| suffix(r.start, r.length, end));
    let r = routes.next().ok_or(INCOMPLETE)?;
    if routes.next().is_some() {
        return Err(INCOMPLETE.into());
    }
    let target = archive(ledger, &r.callback.0, "get_blocks")?;
    let result: IcpResult = request(target, "get_blocks", args(true, r.start, r.length)?).await?;
    let blocks = result.map_err(|_| INCOMPLETE)?.blocks;
    if blocks.len() as u64 != r.length {
        return Err(INCOMPLETE.into());
    }
    Ok(blocks)
}

fn contiguous(rows: Vec<Indexed>, end: u64) -> Result<Vec<Value>, String> {
    let n = rows.len() as u64;
    if n == 0 || n > PAGE.min(end) {
        return Err(INCOMPLETE.into());
    }
    rows.into_iter()
        .zip(end - n..end)
        .map(|(row, i)| {
            if row.id != i {
                return Err(INCOMPLETE.into());
            }
            Ok(row.block)
        })
        .collect()
}

async fn civ_suffix(ledger: Principal, end: u64) -> Result<Vec<Value>, String> {
    let length = PAGE.min(end);
    let page: TokenPage = request(ledger, TOKEN, args(false, end - length, length)?).await?;
    if page.log_length < end {
        return Err(INCOMPLETE.into());
    }
    if !page.blocks.is_empty() {
        return contiguous(page.blocks, end);
    }
    let mut route = None;
    for r in page.archived_blocks {
        for range in r.args {
            let start = u64::try_from(range.start.0).map_err(|_| INCOMPLETE)?;
            let n = u64::try_from(range.length.0).map_err(|_| INCOMPLETE)?;
            if suffix(start, n, end) {
                if route.is_some() {
                    return Err(INCOMPLETE.into());
                }
                route = Some((archive(ledger, &r.callback.0, TOKEN)?, start, n));
            }
        }
    }
    let (target, start, n) = route.ok_or(INCOMPLETE)?;
    let reply: TokenPage = request(target, TOKEN, args(false, start, n)?).await?;
    if !reply.archived_blocks.is_empty() || reply.blocks.len() as u64 != n {
        return Err(INCOMPLETE.into());
    }
    contiguous(reply.blocks, end)
}

fn field<'a>(map: &'a [(String, Value)], key: &str) -> Result<&'a Value, String> {
    let mut found = map.iter().filter(|(k, _)| k == key);
    let (_, v) = found.next().ok_or(INCOMPLETE)?;
    if found.next().is_some() {
        return Err(INCOMPLETE.into());
    }
    Ok(v)
}

// A block on this exact source and destination with unexplained terms
// must stop the scan. A malformed receipt must never become nonpayment.
fn icp_row(b: &IcpBlock, p: &Payment, net: u64) -> Result<(u64, bool), String> {
    let t = b.timestamp.timestamp_nanos;
    if b.matches(p, net) {
        return Ok((t, true));
    }
    match b.transaction.operation.as_ref().ok_or(INCOMPLETE)? {
        Operation::Transfer { from, to, .. }
            if from.len() != 32
                || to.len() != 32
                || (from.as_slice() == address(p.sender, &p.from)
                    && to.as_slice() == address(p.to, &p.sub)) =>
        {
            Err(INCOMPLETE.into())
        }
        _ => Ok((t, false)),
    }
}

fn account(v: &Value) -> Result<(&[u8], &[u8]), String> {
    let Value::Array(parts) = v else {
        return Err(INCOMPLETE.into());
    };
    let (owner, sub) = match parts.as_slice() {
        [Value::Blob(owner)] => (owner.as_slice(), &[0; 32][..]),
        [Value::Blob(owner), Value::Blob(sub)] if sub.len() == 32 => {
            (owner.as_slice(), sub.as_slice())
        }
        _ => return Err(INCOMPLETE.into()),
    };
    if owner.len() > 29 {
        return Err(INCOMPLETE.into());
    }
    Ok((owner, sub))
}

fn civ_row(b: &Value, p: &Payment, net: u64) -> Result<(u64, bool), String> {
    let Value::Map(block) = b else {
        return Err(INCOMPLETE.into());
    };
    let Value::Nat(ts) = field(block, "ts")? else {
        return Err(INCOMPLETE.into());
    };
    let t = u64::try_from(&ts.0).map_err(|_| INCOMPLETE)?;
    if b.matches(p, net) {
        return Ok((t, true));
    }
    let Value::Map(tx) = field(block, "tx")? else {
        return Err(INCOMPLETE.into());
    };
    let Value::Text(op) = field(tx, "op")? else {
        return Err(INCOMPLETE.into());
    };
    match op.as_str() {
        "mint" if p.is_mint() => {
            // The issuer is authenticated by the caller before scanning.
            // A different mint to this seat must have a different memo.
            // Unknown/duplicate fields on a possible match cannot prove absence.
            let to = account(field(tx, "to")?)?;
            if !too_early(t, p.created_at_time) && to == (p.to.as_slice(), p.sub.as_slice()) {
                let Value::Blob(memo) = field(tx, "memo")? else {
                    return Err(INCOMPLETE.into());
                };
                if memo.len() != p.memo.len() || *memo == p.memo {
                    return Err(INCOMPLETE.into());
                }
            }
        }
        "mint" | "burn" | "approve" => {}
        "xfer" => {
            let from = account(field(tx, "from")?)?;
            let to = account(field(tx, "to")?)?;
            if !p.is_mint() && !p.from.is_empty() {
                // For a stake debit, inspect the actual vault. Other owner
                // withdrawals may use this same vault, account and timestamp.
                // Only a distinct operation memo rules out an earlier debit.
                if from == (p.sender.as_slice(), p.from.as_slice())
                    && !too_early(t, p.created_at_time)
                {
                    let Value::Blob(memo) = field(tx, "memo")? else {
                        return Err(INCOMPLETE.into());
                    };
                    if memo.len() != p.memo.len() || *memo == p.memo {
                        return Err(INCOMPLETE.into());
                    }
                }
            } else if from == (p.sender.as_slice(), &[0; 32][..])
                && to == (p.to.as_slice(), p.sub.as_slice())
            {
                return Err(INCOMPLETE.into());
            }
        }
        _ => return Err(INCOMPLETE.into()),
    }
    Ok((t, false))
}

pub(crate) async fn search(
    p: &Payment,
    icp: bool,
    cursor: Option<[u64; 3]>,
) -> Result<Search, String> {
    let net = p.net()?;
    let (tip, end) = match cursor {
        Some([created, tip, end]) if created == p.created_at_time && end > 0 && end < tip => {
            (tip, end)
        }
        Some(_) => return Err(INCOMPLETE.into()),
        None => {
            let tip = tip(p.ledger, icp).await?;
            (tip, tip)
        }
    };
    let mut e = Exclusion {
        operation: p.id,
        created: p.created_at_time,
        ledger: p.ledger,
        tip,
        end,
        start: end,
        cutoff: None,
        prior_width: 0,
    };
    for _ in 0..PAGES {
        let rows: Vec<_> = if icp {
            icp_suffix(p.ledger, e.start)
                .await?
                .iter()
                .rev()
                .map(|b| icp_row(b, p, net))
                .collect()
        } else {
            civ_suffix(p.ledger, e.start)
                .await?
                .iter()
                .rev()
                .map(|b| civ_row(b, p, net))
                .collect()
        };
        for row in rows {
            let (time, matched) = row?;
            e.start -= 1;
            if matched {
                return Ok(Search::Found(e.start));
            }
            if too_early(time, e.created) {
                e.cutoff = Some(time);
                break;
            }
        }
        if e.complete() {
            break;
        }
    }
    e.check(p, cursor)?;
    Ok(Search::Checked(e))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_contiguous_validated_suffix_can_move_the_upper_bound() {
        let row = |id: u64| Indexed {
            id: id.into(),
            block: Value::Text("row".into()),
        };
        assert_eq!(contiguous(vec![row(2), row(3)], 4).unwrap().len(), 2);
        for page in [
            vec![],
            vec![row(3), row(2)],
            vec![row(2), row(2)],
            vec![row(1), row(3)],
            vec![row(2)],
        ] {
            assert!(contiguous(page, 4).is_err());
        }
        assert!(!suffix(u64::MAX, 1, 0));
        assert!(!suffix(0, 0, 0));
        assert!(!suffix(0, 17, 17));
        assert!(suffix(20, 16, 36));
        assert!(!too_early(u64::MAX, u64::MAX));
        assert!(!too_early(1, 1 + FUTURE_NS));
        assert!(too_early(1, 2 + FUTURE_NS));
    }

    #[test]
    fn unknown_or_conflicting_civ_rows_are_not_proof_of_absence() {
        use Value::*;
        let mut p = crate::ledger::sample();
        p.from.clear();
        p.sub = crate::ledger::staking(p.to);
        let row = |from: Value| {
            Map(vec![
                ("ts".into(), Nat(p.created_at_time.into())),
                (
                    "tx".into(),
                    Map(vec![
                        ("op".into(), Text("xfer".into())),
                        ("from".into(), from),
                        ("to".into(), Value::account(p.to, &p.sub)),
                    ]),
                ),
            ])
        };
        let net = p.net().unwrap();
        assert!(civ_row(&row(Value::account(p.sender, &[])), &p, net).is_err());
        assert!(civ_row(&row(Value::account(p.sender, &[0; 32])), &p, net).is_err());
        assert!(civ_row(&row(Text("bad".into())), &p, net).is_err());
        let mut other = row(Value::account(p.to, &[]));
        assert_eq!(
            civ_row(&other, &p, net).unwrap(),
            (p.created_at_time, false)
        );
        let Map(fields) = &mut other else {
            unreachable!()
        };
        fields.push(("ts".into(), Nat(0u64.into())));
        assert!(civ_row(&other, &p, net).is_err());
    }
}

#[cfg(test)]
mod merge_tests {
    use super::*;
    #[test]
    fn ambiguous_mint_for_this_vault_is_not_a_negative_lookup() {
        let mut p = crate::ledger::sample();
        p.from = crate::ledger::mint();
        p.fee = 0;
        p.sub = crate::ledger::staking(p.sender);
        p.to = p.sender;
        p.memo = crate::funds::memo(p.id);
        let row = |memo: Option<Vec<u8>>, extra: bool| {
            let mut tx = vec![
                ("op".into(), Value::Text("mint".into())),
                ("to".into(), Value::account(p.to, &p.sub)),
                ("amt".into(), Value::Nat(p.gross.into())),
                ("ts".into(), Value::Nat(p.created_at_time.into())),
            ];
            if let Some(m) = memo {
                tx.push(("memo".into(), Value::Blob(m)));
            }
            if extra {
                tx.push(("fee".into(), Value::Nat(0u64.into())));
            }
            Value::Map(vec![
                ("ts".into(), Value::Nat(p.created_at_time.into())),
                ("tx".into(), Value::Map(tx)),
            ])
        };
        let scan = |r: Value| civ_row(&r, &p, p.gross);
        assert!(scan(row(Some(p.memo.clone()), false)).unwrap().1);
        assert!(scan(row(Some(p.memo.clone()), true)).is_err());
        assert!(scan(row(None, false)).is_err());
        assert!(scan(row(Some(vec![]), false)).is_err());
        assert!(
            !scan(row(Some(crate::funds::memo(p.id + 1)), false))
                .unwrap()
                .1
        );
    }
}

#[cfg(test)]
mod withdrawal_tests {
    use super::*;
    #[test]
    fn ambiguous_debit_from_the_right_vault_cannot_prove_absence() {
        use Value::*;
        let mut p = crate::ledger::sample();
        p.from = crate::ledger::staking(p.to);
        p.memo = crate::funds::memo(p.id);
        let row = |memo: Option<Vec<u8>>, extra: bool| {
            let mut tx = vec![
                ("op".into(), Text("xfer".into())),
                ("from".into(), Value::account(p.sender, &p.from)),
                ("to".into(), Value::account(p.to, &p.sub)),
                ("amt".into(), Nat(p.net().unwrap().into())),
                ("fee".into(), Nat(p.fee.into())),
                ("ts".into(), Nat(p.created_at_time.into())),
            ];
            if let Some(x) = memo {
                tx.push(("memo".into(), Blob(x)));
            }
            if extra {
                tx.push(("fee".into(), Nat(p.fee.into())));
            }
            Map(vec![
                ("ts".into(), Nat(p.created_at_time.into())),
                ("tx".into(), Map(tx)),
            ])
        };
        let scan = |v: Value| civ_row(&v, &p, p.net().unwrap());
        assert!(scan(row(Some(p.memo.clone()), false)).unwrap().1);
        assert!(scan(row(Some(p.memo.clone()), true)).is_err());
        assert!(scan(row(None, false)).is_err());
        assert!(scan(row(Some(vec![]), false)).is_err());
        assert!(
            !scan(row(Some(crate::funds::memo(p.id + 1)), false))
                .unwrap()
                .1
        );
    }
}
