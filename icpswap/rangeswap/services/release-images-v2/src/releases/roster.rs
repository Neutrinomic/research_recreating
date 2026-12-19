use super::*;
use crate::roster::{Receipt, Roster};

// The last legal revision must still fit a one-based u32 receipt.
pub(super) const CAPACITY: u32 = 65_536;
pub(super) const REPLAY: u8 = 8;
const INSTALLER: u8 = 2;
const _: () = assert!(size_of::<Mem::Rotation>() <= 280);

fn blocked(d: &Data, a: &Authority) -> bool {
    d.pending
        .as_ref()
        .is_some_and(|p| !a.uploaders.contains(&p.uploader))
}

impl Data {
    fn installer(&self) -> Option<&Authority> {
        self.authority.as_ref().filter(|a| a.role == INSTALLER)
    }

    pub(super) fn roster(&self, service: Principal, paused: bool) -> Option<Roster> {
        let a = self.installer()?;
        Some(Roster {
            service,
            registry: a.registry,
            approver: a.approver,
            revision: self.rotations.len() as u32,
            first: a.uploaders[0],
            second: a.uploaders[1],
            high: self.high,
            version: self.approved.len() as u64,
            staged: self.pending.as_ref().map(Image::manifest),
            limit: CAPACITY,
            paused,
            blocked: blocked(self, a),
        })
    }

    pub(super) fn receipt(&self, service: Principal, revision: u32) -> Option<Receipt> {
        // The installer, registry and approver are fixed for the lifetime
        // of this service. Never reconstruct the prior pair from live roles.
        let a = self.installer()?;
        let i = revision.checked_sub(1)?;
        let r = self.rotations.get(i as usize)?;
        Some(Receipt {
            revision,
            by: r.by,
            change: RosterChange {
                service,
                registry: a.registry,
                approver: a.approver,
                revision: i,
                first: r.before[0],
                second: r.before[1],
                next_first: r.after[0],
                next_second: r.after[1],
                high: r.high,
                version: r.version,
                staged: r.staged.as_ref().map(|p| Manifest {
                    session: p.session,
                    uploader: p.uploader,
                    size: p.size,
                    received: p.received,
                    hash: ByteBuf::from(p.digest.to_vec()),
                    sealed: p.sealed,
                }),
            },
        })
    }
}

pub(super) fn replace<'a>(
    d: &Data,
    a: &Authority,
    service: Principal,
    caller: Principal,
    r: &RosterChange,
) -> std::result::Result<Change<'a>, u8> {
    // The guard rechecks current authenticated control before this turn.
    if a.role != INSTALLER {
        return Err(POLICY);
    }
    let count = d.rotations.len() as u32;
    if r.revision < count {
        let receipt = d
            .receipt(service, r.revision + 1)
            .expect("retained receipt");
        return Err(if caller == receipt.by && *r == receipt.change {
            REPLAY
        } else {
            STALE
        });
    }
    if r.revision != count
        || r.service != service
        || r.registry != a.registry
        || r.approver != a.approver
        || [r.first, r.second] != a.uploaders
        || r.high != d.high
        || r.version != d.approved.len() as u64
        || r.staged != d.pending.as_ref().map(Image::manifest)
    {
        return Err(STALE);
    }
    let after = [r.next_first, r.next_second];
    if after[0] == after[1]
        || after
            .iter()
            .any(|&p| !valid(p) || [service, a.registry, a.approver].contains(&p))
        || after.iter().all(|p| a.uploaders.contains(p))
    {
        return Err(INVALID);
    }
    if count >= CAPACITY {
        return Err(FULL);
    }
    let staged = if let Some(p) = d.pending.as_ref() {
        // Only an exact independent clear can release a revoked session.
        // Re-authorizing its former owner must not revive an old approval.
        if blocked(d, a) && after.contains(&p.uploader) {
            return Err(POLICY);
        }
        Mem::Slot::Value(Mem::Staging {
            session: p.session,
            uploader: p.uploader,
            digest: p.digest,
            size: p.size,
            received: p.bytes.len() as u32,
            sealed: p.sealed,
        })
    } else {
        Mem::Slot::Empty
    };
    Ok(Change::Rotate(Mem::Rotation {
        by: caller,
        before: a.uploaders,
        after,
        high: r.high,
        version: r.version,
        staged,
    }))
}

impl<A: Access> View<'_, A> {
    pub(crate) fn roster(&self, service: Principal, paused: bool) -> Result<Option<Roster>> {
        Ok(self.memory.read()?.roster(service, paused))
    }
    pub(crate) fn receipt(&self, service: Principal, revision: u32) -> Result<Option<Receipt>> {
        Ok(self.memory.read()?.receipt(service, revision))
    }
}
