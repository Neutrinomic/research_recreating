// Disposable read cache for a governance payment that cannot write a nonterminal
// journal record. No client can create or supply a Prefix. Losing a prefix
// restarts at the last durable cursor. The economic action still uses the
// normal Funds and Council reducers, Rechain reservations and Takt visit.
use super::{Exclusion, INCOMPLETE};
use crate::{funds::Entry, root};
use std::cell::RefCell;
use std::collections::BTreeMap;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Prefix {
    entry: Entry,
    prior: Option<[u64; 3]>,
    evidence: Exclusion,
}

thread_local! {
    static READS: RefCell<BTreeMap<u64, Prefix>> = const { RefCell::new(BTreeMap::new()) };
}

impl Prefix {
    pub(crate) fn load(entry: &Entry, prior: Option<[u64; 3]>) -> Result<Option<Self>, String> {
        READS.with_borrow(|reads| {
            let item = reads.get(&entry.payment.id);
            if item.is_some_and(|p| &p.entry != entry || p.prior != prior) {
                return Err("expired payment terms changed".into());
            }
            Ok(item.cloned())
        })
    }

    pub(crate) fn cursor(&self) -> Result<[u64; 3], String> {
        if self.evidence.complete() {
            return Err(INCOMPLETE.into());
        }
        self.evidence.check(&self.entry.payment, self.prior)
    }

    // Only the tight, ordered union of two validated, adjacent ranges can
    // become one input to the existing terminal reducer.
    pub(crate) fn join(&self, mut next: Exclusion) -> Result<Exclusion, String> {
        let payment = &self.entry.payment;
        if next.prior_width != 0 {
            return Err(INCOMPLETE.into());
        }
        next.check(payment, Some(self.cursor()?))?;
        next.prior_width = self.evidence.end - self.evidence.start;
        next.end = self.evidence.end;
        next.check(payment, self.prior)?;
        Ok(next)
    }

    pub(crate) fn remember(
        entry: Entry,
        prior: Option<[u64; 3]>,
        evidence: Exclusion,
    ) -> Result<(), String> {
        let id = entry.payment.id;
        let new = Self {
            entry,
            prior,
            evidence,
        };
        new.cursor()?;
        READS.with_borrow_mut(|reads| {
            Self::insert(reads, id, new, |op, cached| {
                root::read(|app| Ok(app.funds().get(op)?.as_ref() == Some(cached)))
            })
        })
    }

    fn insert(
        reads: &mut BTreeMap<u64, Self>,
        id: u64,
        new: Self,
        still_held: impl Fn(u64, &Entry) -> bool,
    ) -> Result<(), String> {
        // There cannot be more live searches than pending Takt payments.
        // If a settlement left an obsolete read behind, reclaim only that
        // read. Never displace another member's live progress.
        if reads.len() >= root::PAYMENT_LIMIT as usize && !reads.contains_key(&id) {
            let obsolete = reads
                .iter()
                .find_map(|(&k, old)| (!still_held(k, &old.entry)).then_some(k))
                .ok_or("payment search capacity reached")?;
            reads.remove(&obsolete);
        }
        reads.insert(id, new);
        Ok(())
    }

    pub(crate) fn forget(id: u64) {
        READS.with_borrow_mut(|reads| {
            reads.remove(&id);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        funds::{Flow, Route},
        ledger,
    };

    fn request() -> Entry {
        let payment = ledger::sample();
        Entry {
            key: Route::Disburse(payment.to, 1),
            flow: Flow::Payment(42),
            bytes: ledger::encode(&payment).unwrap(),
            payment,
            deadline: u64::MAX,
        }
    }

    #[test]
    fn only_a_contiguous_range_may_extend_the_receipt_search() {
        let entry = request();
        let p = &entry.payment;
        let prior = Some([p.created_at_time, 1100, 1000]);
        let first = Prefix {
            entry: entry.clone(),
            prior,
            evidence: Exclusion::fixture(p, 1100, 1000, 872, None),
        };
        assert_eq!(first.cursor().unwrap(), [p.created_at_time, 1100, 872]);
        for (tip, end, start) in [
            (1101, 872, 750),
            (1100, 871, 750),
            (1100, 873, 750),
            (1100, 872, 872),
            (1100, 872, 743),
        ] {
            assert!(
                first
                    .join(Exclusion::fixture(p, tip, end, start, None))
                    .is_err()
            );
        }
        let mut other = p.clone();
        other.id += 1;
        assert!(
            first
                .join(Exclusion::fixture(&other, 1100, 872, 744, None))
                .is_err()
        );
        let next = first
            .join(Exclusion::fixture(p, 1100, 872, 744, None))
            .unwrap();
        assert_eq!(
            next.check(p, prior).unwrap(),
            [p.created_at_time, 1100, 744]
        );
        assert!(next.check(p, None).is_err());
        assert!(first.join(next).is_err());
    }

    #[test]
    fn discarded_proof_leaves_no_client_cursor_or_transfer_authority() {
        let entry = request();
        let p = &entry.payment;
        Prefix::forget(p.id);
        let sample = Exclusion::fixture(p, 130, 130, 2, None);
        Prefix::remember(entry.clone(), None, sample).unwrap();
        let mut changed = entry.clone();
        changed.payment.gross += 1;
        assert!(Prefix::load(&changed, None).is_err());
        changed = entry.clone();
        changed.bytes.push(0);
        assert!(Prefix::load(&changed, None).is_err());
        assert!(Prefix::load(&entry, Some([p.created_at_time, 130, 2])).is_err());
        let first = Prefix::load(&entry, None).unwrap().unwrap();
        let end = first.join(Exclusion::fixture(p, 130, 2, 0, None)).unwrap();
        assert!(end.complete());
        assert!(Prefix::remember(entry.clone(), None, end).is_err());
        Prefix::forget(p.id);
        assert!(Prefix::load(&entry, None).unwrap().is_none());
        assert!(
            Exclusion::fixture(p, 130, 2, 0, None)
                .check(p, None)
                .is_err()
        );
    }

    #[test]
    fn aggregate_matches_the_serialized_whole_range_and_refuses_gaps() {
        let entry = request();
        let p = &entry.payment;
        let mut evidence = Exclusion::fixture(p, 10000, 10000, 9872, None);
        for i in 1..79 {
            let from = 10000 - 128 * i;
            let prefix = Prefix {
                entry: entry.clone(),
                prior: None,
                evidence,
            };
            assert!(
                prefix
                    .join(Exclusion::fixture(
                        p,
                        10000,
                        from - 1,
                        from.saturating_sub(128),
                        None
                    ))
                    .is_err()
            );
            evidence = prefix
                .join(Exclusion::fixture(
                    p,
                    10000,
                    from,
                    from.saturating_sub(128),
                    None,
                ))
                .unwrap();
        }
        assert!(evidence.complete());
        let whole = Exclusion::fixture(p, 10000, 10000, 0, None);
        assert!(whole.check(p, None).is_err());
        assert_eq!(
            postcard::to_allocvec(&whole).unwrap(),
            postcard::to_allocvec(&evidence).unwrap()
        );
    }

    #[test]
    fn full_cache_only_replaces_a_completed_hold_or_its_own_page() {
        let item = |id| {
            let mut entry = request();
            entry.payment.id = id;
            entry.bytes = ledger::encode(&entry.payment).unwrap();
            let evidence = Exclusion::fixture(&entry.payment, 300, 300, 172, None);
            Prefix {
                entry,
                prior: None,
                evidence,
            }
        };
        let limit = u64::from(root::PAYMENT_LIMIT);
        let mut reads = (1..=limit)
            .map(|id| (id, item(id)))
            .collect::<BTreeMap<_, _>>();
        let mut next = item(limit);
        next.evidence = next
            .join(Exclusion::fixture(&next.entry.payment, 300, 172, 44, None))
            .unwrap();
        Prefix::insert(&mut reads, limit, next, |_, _| {
            panic!("replacing our own page")
        })
        .unwrap();
        assert_eq!(reads[&limit].cursor().unwrap()[2], 44);
        let before = reads.clone();
        assert!(Prefix::insert(&mut reads, limit + 1, item(limit + 1), |_, _| true).is_err());
        assert!(reads == before);
        Prefix::insert(&mut reads, limit + 1, item(limit + 1), |id, cached| {
            assert_eq!(id, cached.payment.id);
            id != limit - 1
        })
        .unwrap();
        assert_eq!(reads.len(), limit as usize);
        assert!(reads.contains_key(&(limit + 1)) && !reads.contains_key(&(limit - 1)));
        for (key, row) in before {
            if key != limit - 1 {
                assert!(reads.get(&key) == Some(&row));
            }
        }
    }

    #[test]
    fn restart_from_durable_checkpoint_never_skips_the_discarded_range() {
        let entry = request();
        let p = &entry.payment;
        let prior = Some([p.created_at_time, 420, 292]);
        let range = Exclusion::fixture(p, 420, 292, 164, None);
        Prefix::remember(entry.clone(), prior, range.clone()).unwrap();
        let saved = Prefix::load(&entry, prior).unwrap().unwrap();
        let later = Exclusion::fixture(p, 420, 164, 36, None);
        let joined = saved.join(later.clone()).unwrap();
        Prefix::forget(p.id);
        assert!(Prefix::load(&entry, prior).unwrap().is_none());
        assert!(later.check(p, prior).is_err());
        Prefix::remember(entry.clone(), prior, range).unwrap();
        let fresh = Prefix::load(&entry, prior)
            .unwrap()
            .unwrap()
            .join(later)
            .unwrap();
        assert!(fresh == joined);
        Prefix::remember(entry.clone(), prior, fresh).unwrap();
        let final_range = Prefix::load(&entry, prior)
            .unwrap()
            .unwrap()
            .join(Exclusion::fixture(p, 420, 36, 0, None))
            .unwrap();
        assert!(final_range.complete());
        assert_eq!(
            final_range.check(p, prior).unwrap(),
            [p.created_at_time, 420, 0]
        );
        assert!(final_range.check(p, None).is_err());
        Prefix::forget(p.id);
    }
}
