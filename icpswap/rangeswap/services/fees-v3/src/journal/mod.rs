//! Controller diagnostics. The public command history and this private
//! diagnostic ring have different schemas and independent retention.
pub mod memory;
use crate::desk::NEVER;
use cdk_rsx::Principal;
use cdk_rsx_store::{Access, Detached, Result, Scope};
use memory::current as Mem;
pub use memory::current::AuditEntry;
use memory::current::{CAP, Data};

pub const RESTORE: u8 = 1;
pub const CONFIGURE: u8 = 2;
pub const REGISTRY: u8 = 3;
pub const ROUTE: u8 = 4;
pub const POLICY: u8 = 5;
pub const START: u8 = 6;
pub const SYNC: u8 = 7;
pub const PHASE: u8 = 8;
pub const REQUEST: u8 = 9;
pub const RETRY: u8 = 10;
pub const RECOVER: u8 = 11;
pub const CANCEL: u8 = 12;
pub const UNCERTAIN: u8 = 13;
pub const FINISHED: u8 = 14;

#[cdk_rsx::service(memory=Mem, view=View)]
pub(crate) struct Journal;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Data::empty())
}

impl Data {
    fn empty() -> Self {
        Self {
            first: NEVER,
            legacy_binding: false,
            count: 0,
            rows: [AuditEntry::default(); CAP],
        }
    }
    fn capture(&mut self, registry: Principal, legacy: bool) {
        if self.first == NEVER && registry != NEVER {
            self.first = registry;
            self.legacy_binding = legacy;
        }
    }
    fn append(&mut self, mut row: AuditEntry) {
        // Exhaustion may not interrupt settlement or recycle an audit ID.
        let Some(seq) = self.count.checked_add(1) else {
            return;
        };
        row.seq = seq;
        self.rows[(self.count % CAP as u64) as usize] = row;
        self.count = seq;
    }
    fn page(&self, before: u64, limit: u8) -> Vec<AuditEntry> {
        // IDs are 1-based. Rows in each backwards page are chronological.
        let end = if before == 0 {
            self.count
        } else {
            self.count.min(before - 1)
        };
        let first = self
            .count
            .saturating_sub(CAP as u64)
            .max(end.saturating_sub(limit.min(32) as u64));
        (first..end)
            .map(|i| self.rows[(i % CAP as u64) as usize])
            .collect()
    }
}

impl<A: Access> View<'_, A> {
    // No additional storage. If the event has expired, report no diagnosis.
    pub fn sync_code(&self) -> Result<Option<u8>> {
        let d = self.memory.read()?;
        for i in (d.count.saturating_sub(CAP as u64)..d.count).rev() {
            let row = d.rows[(i % CAP as u64) as usize];
            if row.event == REGISTRY && row.code == 0 {
                break;
            }
            if row.event == SYNC && row.code != crate::STALE {
                return Ok(Some(row.code));
            }
        }
        Ok(None)
    }
    pub fn first(&self) -> Result<(Option<Principal>, bool)> {
        let d = self.memory.read()?;
        Ok(((d.first != NEVER).then_some(d.first), d.legacy_binding))
    }
    pub fn page(&self, before: u64, limit: u8) -> Result<Vec<AuditEntry>> {
        Ok(self.memory.read()?.page(before, limit))
    }
}
impl View<'_, Scope<'_>> {
    pub fn push(&self, row: AuditEntry, registry: Principal) -> Result<()> {
        let mut d = self.memory.write()?;
        if row.event == REGISTRY && row.code == 0 || row.event == RESTORE {
            d.capture(registry, row.event == RESTORE);
        }
        d.append(row);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backwards_pages_cover_exact_retained_suffix_once() {
        let mut d = Data::empty();
        assert!(d.page(0, 255).is_empty());
        for i in 1..=1049 {
            d.append(AuditEntry {
                at: i * 7,
                ..Default::default()
            });
        }
        let mut cursor = 0;
        let mut all = Vec::new();
        loop {
            let page = d.page(cursor, 255);
            if page.is_empty() {
                break;
            }
            assert!(page.len() <= 32);
            assert!(page.iter().all(|r| r.at == 7 * r.seq));
            cursor = page[0].seq;
            all.extend(page.iter().rev().map(|r| r.seq));
        }
        assert_eq!(all, (50..=1049).rev().collect::<Vec<_>>());
        assert_eq!(d.page(u64::MAX, 1)[0].seq, 1049);
        assert!(d.page(50, 1).is_empty());
        assert!(d.page(0, 0).is_empty());
        d.count = u64::MAX;
        d.append(Default::default());
        assert_eq!(d.count, u64::MAX);
    }
    #[test]
    fn registry_origin_is_write_once_even_on_restore() {
        let first = Principal::from_slice(&[42, 1]);
        for legacy in [true, false] {
            let mut d = Data::empty();
            d.capture(NEVER, true);
            d.capture(first, legacy);
            d.capture(Principal::from_slice(&[43, 1]), false);
            assert_eq!((d.first, d.legacy_binding), (first, legacy));
        }
    }
}
