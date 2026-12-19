pub mod memory;
mod roster;
use crate::roster::RosterChange;
#[cfg(test)]
mod tests;
use crate::{Manifest, Status};
use Mem::{Authority, Data, Image};
use cdk_rsx::Principal;
use cdk_rsx_store::{
    Access, Detached, Result, Scope,
    reducer::{dispatch, pure},
};
use ic_wire::ByteBuf;
use memory::current as Mem;
use sha2::{Digest, Sha256};

pub const PART: usize = 512 * 1024;
const MAX_SIZE: usize = 8 * PART;
const LIMIT: usize = 16;
pub const INVALID: u8 = 1;
const STALE: u8 = 2;
const POLICY: u8 = 3;
const INCOMPLETE: u8 = 4;
const MISMATCH: u8 = 5;
const FULL: u8 = 6;
pub const PAUSED: u8 = 7;

#[cdk_rsx::service(memory=Mem,view=View)]
pub(crate) struct Releases;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Mem::Memory>> {
    scope.create(&Mem::KEY, Mem::Data::default())
}

pub(crate) fn convert<'s>(
    up: &cdk_rsx_store::Upgrade<'s>,
    source: Detached<'s, memory::v1::Memory>,
) -> Result<Detached<'s, Mem::Memory>> {
    up.convert(
        source,
        &memory::v1::KEY,
        &Mem::KEY,
        |_, old| {
            Ok(Data {
                authority: old.authority,
                high: old.high,
                last_cleared: old.last_cleared,
                pending: old.pending,
                approved: old.approved,
                rotations: Default::default(),
            })
        },
        |_, (), ()| Ok(()),
    )
}

#[derive(Clone, Copy)]
pub(crate) enum Action<'a> {
    Configure {
        registry: Principal,
        role: u8,
        uploaders: [Principal; 2],
        approver: Principal,
    },
    Upload {
        session: u64,
        digest: [u8; 32],
        size: u32,
        index: u8,
        bytes: &'a [u8],
    },
    Replace {
        service: Principal,
        request: &'a RosterChange,
    },
    Seal(u64),
    Clear {
        session: u64,
        received: u32,
        sealed: bool,
    },
    Activate {
        session: u64,
        digest: [u8; 32],
        registry: Principal,
        role: u8,
        version: u64,
    },
}

pub(crate) enum Source {
    Staging(u64),
    Active(u64),
    Retained(u64),
}

enum Change<'a> {
    Set(Authority),
    Rotate(Mem::Rotation),
    Start(Image, &'a [u8]),
    Append(&'a [u8]),
    Seal,
    Clear,
    Publish,
}

impl Image {
    fn manifest(&self) -> Manifest {
        Manifest {
            session: self.session,
            uploader: self.uploader,
            size: self.size,
            received: self.bytes.len() as u32,
            hash: ByteBuf::from(self.digest.to_vec()),
            sealed: self.sealed,
        }
    }
}
impl Data {
    fn retained(&self, version: u64) -> Option<&Image> {
        self.approved
            .get(usize::try_from(version.checked_sub(1)?).ok()?)
    }

    fn image(&self, source: Source) -> Option<&Image> {
        match source {
            Source::Staging(s) => self.pending.as_ref().filter(|x| x.sealed && x.session == s),
            Source::Active(v) if v == self.approved.len() as u64 => self.retained(v),
            Source::Retained(v) => self.retained(v),
            _ => None,
        }
    }

    fn page(&self, source: Source, index: u8) -> Option<ByteBuf> {
        let image = self.image(source)?;
        let offset = usize::from(index) * PART;
        let end = (offset + PART).min(image.bytes.len());
        (offset < end).then(|| ByteBuf::from(image.bytes[offset..end].to_vec()))
    }

    fn status(&self) -> Option<Status> {
        let a = self.authority.as_ref()?;
        Some(Status {
            role: a.role,
            registry: a.registry,
            approver: a.approver,
            high: self.high,
            cleared: self.last_cleared,
            version: self.approved.len() as u64,
            staged: self.pending.as_ref().map(Image::manifest),
            active: self.approved.last().map(Image::manifest),
            limit: LIMIT as u32,
            part_size: PART as u32,
        })
    }
}

fn valid(p: Principal) -> bool {
    !p.as_slice().is_empty() && p != Principal::anonymous()
}

fn decide<'a>(
    d: &Data,
    &(caller, action): &(Principal, Action<'a>),
) -> std::result::Result<Change<'a>, u8> {
    if !valid(caller) {
        return Err(POLICY);
    }
    if let Action::Configure {
        registry,
        role,
        uploaders,
        approver,
    } = action
    {
        // The ingress guard authenticates the controller before decoding.
        if d.authority.as_ref().is_some() {
            return Err(STALE);
        }
        let actors = [registry, approver, uploaders[0], uploaders[1]];
        if !matches!(role, 1 | 2)
            || actors
                .iter()
                .enumerate()
                .any(|(i, &p)| !valid(p) || actors[..i].contains(&p))
        {
            return Err(INVALID);
        }
        return Ok(Change::Set(Authority {
            registry,
            role,
            uploaders,
            approver,
        }));
    }
    let a = d.authority.as_ref().ok_or(POLICY)?;
    if let Action::Replace { service, request } = action {
        return roster::replace(d, a, service, caller, request);
    }
    if let Action::Upload {
        session,
        digest,
        size,
        index,
        bytes,
    } = action
    {
        if !a.uploaders.contains(&caller) {
            return Err(POLICY);
        }
        if d.approved.len() >= LIMIT {
            return Err(FULL);
        }
        let offset = usize::from(index) * PART;
        if !(8..=MAX_SIZE).contains(&(size as usize))
            || offset >= size as usize
            || bytes.len() != PART.min(size as usize - offset)
            || digest == [0; 32]
        {
            return Err(INVALID);
        }
        if let Some(p) = d.pending.as_ref() {
            if caller != p.uploader {
                return Err(POLICY);
            }
            if session != p.session
                || digest != p.digest
                || size != p.size
                || p.sealed
                || offset != p.bytes.len()
            {
                return Err(STALE);
            }
            return Ok(Change::Append(bytes));
        }
        if index != 0 || Some(session) != d.high.checked_add(1) {
            return Err(STALE);
        }
        return Ok(Change::Start(
            Image {
                session,
                uploader: caller,
                digest,
                size,
                bytes: Default::default(),
                sealed: false,
            },
            bytes,
        ));
    }
    let p = d.pending.as_ref().ok_or(STALE)?;
    match action {
        Action::Seal(session) => {
            if caller != p.uploader || !a.uploaders.contains(&caller) {
                return Err(POLICY);
            }
            if session != p.session || p.sealed {
                return Err(STALE);
            }
            if p.bytes.len() != p.size as usize {
                return Err(INCOMPLETE);
            }
            if !p.bytes.starts_with(b"\0asm\x01\0\0\0")
                || <[u8; 32]>::from(Sha256::digest(p.bytes.as_slice())) != p.digest
            {
                return Err(MISMATCH);
            }
            Ok(Change::Seal)
        }
        Action::Clear {
            session,
            received,
            sealed,
        } => {
            if caller != a.approver && (caller != p.uploader || !a.uploaders.contains(&caller)) {
                return Err(POLICY);
            }
            if session != p.session || received as usize != p.bytes.len() || sealed != p.sealed {
                return Err(STALE);
            }
            Ok(Change::Clear)
        }
        Action::Activate {
            session,
            digest,
            registry,
            role,
            version,
        } => {
            if caller != a.approver || !a.uploaders.contains(&p.uploader) {
                return Err(POLICY);
            }
            if registry != a.registry
                || role != a.role
                || p.session != session
                || version != d.approved.len() as u64 + 1
            {
                return Err(STALE);
            }
            if !p.sealed {
                return Err(INCOMPLETE);
            }
            if p.digest != digest {
                return Err(MISMATCH);
            }
            if d.approved.len() >= LIMIT {
                return Err(FULL);
            }
            Ok(Change::Publish)
        }
        _ => Err(INVALID),
    }
}

fn apply(d: &mut Data, change: Change<'_>) {
    match change {
        Change::Rotate(receipt) => {
            d.authority
                .as_mut()
                .expect("configured installer")
                .uploaders = receipt.after;
            d.rotations.push(receipt);
        }
        Change::Set(authority) => d.authority = Mem::Slot::Value(authority),
        Change::Start(mut image, bytes) => {
            image.bytes.reserve_exact(image.size as usize);
            image.bytes.extend_from_slice(bytes);
            d.high = image.session;
            d.pending = Mem::Slot::Value(image);
        }
        Change::Append(bytes) => d
            .pending
            .as_mut()
            .expect("checked session")
            .bytes
            .extend_from_slice(bytes),
        Change::Seal => d.pending.as_mut().expect("checked upload").sealed = true,
        Change::Clear => {
            d.last_cleared = d.high;
            d.pending = Mem::Slot::Empty;
        }
        Change::Publish => d.approved.push(d.pending.take().expect("sealed upload")),
    }
}

impl<A: Access> View<'_, A> {
    pub(crate) fn status(&self) -> Result<Option<Status>> {
        Ok(self.memory.read()?.status())
    }
    pub(crate) fn page(&self, source: Source, index: u8) -> Result<Option<ByteBuf>> {
        Ok(self.memory.read()?.page(source, index))
    }
    pub(crate) fn manifest(&self, version: u64) -> Result<Option<Manifest>> {
        Ok(self.memory.read()?.retained(version).map(Image::manifest))
    }
}

impl View<'_, Scope<'_>> {
    pub(crate) fn update(&self, caller: Principal, action: Action<'_>) -> Result<u8> {
        let reducer = pure(self.memory, decide, apply);
        Ok(dispatch(&(caller, action), &reducer)?.err().unwrap_or(0))
    }
}
