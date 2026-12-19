//! One pending generation per registry. Rechain records the release,
//! part digests, cycle debit intent and irreversible call markers. It
//! never stores, trusts or replays customer-supplied Wasm bytes.
use super::*;

pub const CHUNK: u32 = 512 * 1024;
pub const PARTS: usize = 8;
pub const CREATED_PENDING: u8 = 1;
pub const UPLOAD: u8 = 2;
pub const CHUNK_PENDING: u8 = 3;
pub const INSTALL_PENDING: u8 = 4;
pub const QUEUED: u8 = 5;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum Step {
    Release(Release),
    Weight {
        target: Principal,
        weight: u32,
    },
    Create {
        id: u64,
        version: u64,
        weight: u32,
        cycles: u64,
    },
    Chunk {
        id: u64,
        index: u8,
        hash: [u8; 32],
        size: u32,
    },
    Install {
        id: u64,
        target: Principal,
        before: u64,
    },
    Finish {
        id: u64,
        checked: Checked,
        after: u64,
    },
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub enum Event {
    Created {
        id: u64,
        target: Principal,
    },
    Uploaded {
        id: u64,
        target: Principal,
        index: u8,
        hash: [u8; 32],
    },
}

impl Release {
    pub fn chunk_size(self, index: u8) -> Option<u32> {
        (index < self.parts).then(|| (self.size - CHUNK * u32::from(index)).min(CHUNK))
    }
}
impl Controls {
    pub fn next_pool(&self) -> Option<usize> {
        self.pools
            .iter()
            .enumerate()
            .filter(|(_, p)| p.phase == FREE && p.hash == self.hash)
            .max_by_key(|(i, _)| (self.weights[*i], std::cmp::Reverse(*i)))
            .map(|(i, _)| i)
    }
    fn job_index(&self, id: u64) -> Verdict<usize> {
        self.jobs
            .iter()
            .position(|j| j.id == id && id != 0)
            .ok_or(MISSING)
    }
    fn in_progress(&self) -> bool {
        self.jobs.iter().any(|j| j.phase > 0 && j.phase != QUEUED)
    }
    fn edit_policy(&mut self) -> Verdict<()> {
        if self.changes >= EDITS {
            return Err(BUSY);
        }
        self.changes += 1;
        Ok(())
    }
    fn check_release(&self, r: Release) -> Verdict<()> {
        if r.hash != self.hash
            || r.hash == [0; 32]
            || r.version == 0
            || r.version <= self.release.version
            || r.size == 0
            || r.size > CHUNK * PARTS as u32
            || u32::from(r.parts) != r.size.div_ceil(CHUNK)
            || r.hashes[..r.parts as usize].contains(&[0; 32])
            || r.hashes[r.parts as usize..].iter().any(|h| *h != [0; 32])
        {
            return Err(INVALID);
        }
        if self.in_progress() || self.changes >= EDITS {
            return Err(BUSY);
        }
        Ok(())
    }
    pub(super) fn provision(&mut self, auth: Authority, step: Step) -> Verdict<()> {
        if self.changes == 0
            || !valid(auth.caller)
            || (!auth.controller && auth.caller != self.governance)
        {
            return Err(UNAUTHORIZED);
        }
        match step {
            Step::Release(r) => {
                self.check_release(r)?;
                self.edit_policy()?;
                self.release = r;
            }
            Step::Weight { target, weight } => {
                let i = self
                    .pools
                    .iter()
                    .position(|p| p.id == target && p.phase == FREE)
                    .ok_or(MISSING)?;
                if self.weights[i] == weight {
                    return Err(REPLAY);
                }
                self.edit_policy()?;
                self.weights[i] = weight;
            }
            Step::Create {
                id,
                version,
                weight,
                cycles,
            } => {
                if id == 0 || cycles == 0 {
                    return Err(INVALID);
                }
                if let Ok(index) = self.job_index(id) {
                    let j = self.jobs[index];
                    return Err(
                        if (j.version, j.requester, j.weight) == (version, auth.caller, weight) {
                            REPLAY
                        } else {
                            CONFLICT
                        },
                    );
                }
                if version == 0 || version != self.release.version {
                    return Err(CONFLICT);
                }
                if !self.ready || self.hash != self.release.hash {
                    return Err(DISABLED);
                }
                if self.in_progress() || !self.pools.iter().any(|p| p.phase == 0) {
                    return Err(BUSY);
                }
                let slot = self.jobs.iter().position(|j| j.id == 0).ok_or(BUSY)?;
                if id != slot as u64 + 1 {
                    return Err(CONFLICT);
                }
                self.jobs[slot] = Job {
                    id,
                    version,
                    requester: auth.caller,
                    hash: self.hash,
                    cycles,
                    weight,
                    phase: CREATED_PENDING,
                    ..Job::default()
                };
            }
            Step::Chunk {
                id,
                index,
                hash,
                size,
            } => {
                let i = self.job_index(id)?;
                let j = &mut self.jobs[i];
                if !self.ready || self.hash != j.hash {
                    return Err(DISABLED);
                }
                if self.release.chunk_size(index) != Some(size)
                    || self.release.hashes[index as usize] != hash
                {
                    return Err(INVALID);
                }
                if j.phase != UPLOAD || j.next != index {
                    return Err(CONFLICT);
                }
                j.phase = CHUNK_PENDING;
            }
            Step::Install { id, target, before } => {
                let i = self.job_index(id)?;
                let j = &mut self.jobs[i];
                if !self.ready || self.hash != j.hash {
                    return Err(DISABLED);
                }
                if j.phase != UPLOAD || j.next != self.release.parts || j.target != target {
                    return Err(CONFLICT);
                }
                j.phase = INSTALL_PENDING;
                j.before = before;
            }
            Step::Finish { id, checked, after } => {
                let i = self.job_index(id)?;
                let job = self.jobs[i];
                if job.phase != INSTALL_PENDING || job.target != checked.id || after <= job.before {
                    return Err(CONFLICT);
                }
                if !self.ready || self.hash != job.hash {
                    return Err(DISABLED);
                }
                self.verify(job.target, checked)?;
                if self.pools.iter().any(|p| p.id == job.target) {
                    return Err(CONFLICT);
                }
                let pos = self.pools.iter().position(|p| p.phase == 0).ok_or(BUSY)?;
                self.pools[pos] = Pool {
                    id: job.target,
                    phase: FREE,
                    hash: job.hash,
                    ..Pool::default()
                };
                self.weights[pos] = job.weight;
                self.jobs[i].phase = QUEUED;
                self.jobs[i].after = after;
            }
        }
        Ok(())
    }
    pub(super) fn provisioned(&mut self, event: Event) -> Verdict<()> {
        match event {
            Event::Created { id, target } => {
                let i = self.job_index(id)?;
                if !valid(target)
                    || self.jobs[i].phase != CREATED_PENDING
                    || self.pools.iter().any(|p| p.id == target)
                    || self.jobs.iter().any(|j| j.target == target)
                    || self.tokens.iter().any(|t| t.ledger == target)
                    || self.ledger == target
                {
                    return Err(CONFLICT);
                }
                self.jobs[i].target = target;
                self.jobs[i].phase = UPLOAD;
            }
            Event::Uploaded {
                id,
                target,
                index,
                hash,
            } => {
                let i = self.job_index(id)?;
                let j = &mut self.jobs[i];
                if j.phase != CHUNK_PENDING
                    || j.next != index
                    || j.target != target
                    || index >= self.release.parts
                    || self.release.hashes[index as usize] != hash
                {
                    return Err(CONFLICT);
                }
                j.next += 1;
                j.phase = UPLOAD;
            }
        }
        Ok(())
    }
}
impl<A: Access> View<'_, A> {
    pub fn validate_release(&self, a: Authority, r: Release) -> Result<Verdict<()>> {
        let d = self.memory.read()?;
        Ok(
            if d.governor(a) || (valid(a.caller) && d.roles.validators.contains(&a.caller)) {
                d.check_release(r)
            } else {
                Err(UNAUTHORIZED)
            },
        )
    }
    pub fn candidates(&self) -> Result<Vec<crate::installer::Candidate>> {
        let d = self.memory.read()?;
        Ok(d.pools
            .iter()
            .enumerate()
            .filter(|(_, p)| p.phase == FREE)
            .map(|(i, p)| crate::installer::Candidate {
                id: p.id,
                weight: d.weights[i],
                hash: p.hash.to_vec(),
                approved: p.hash == d.hash,
                slot: i as u8,
            })
            .collect())
    }
    pub fn provision_job(&self, id: u64) -> Result<Option<Job>> {
        let d = self.memory.read()?;
        Ok(d.job_index(id).ok().map(|i| d.jobs[i]))
    }
    pub fn release(&self) -> Result<Release> {
        Ok(self.memory.read()?.release)
    }
}
