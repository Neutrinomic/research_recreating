//! Critical DAO identity updates. The public roll carries a commitment, not
//! hundreds of kilobytes for every copied proposal or ballot page.
use super::*;
use sha2::{Digest, Sha256};

const LOGO_MAX: usize = 341_334;
const LOGO_PREFIX: &str = "data:image/png;base64,";
const EDIT_LIMIT: u64 = 128 * 1024 * 1024;
const REQUEST: cdk_rsx::wire::Limits = cdk_rsx::wire::Limits {
    bytes: 384 * 1024,
    ..cdk_rsx::wire::DEFAULT_LIMITS
};

#[cdk_rsx::dto]
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Metadata {
    pub revision: u64,
    pub name: Option<String>,
    pub description: Option<String>,
    pub url: Option<String>,
    pub logo: Option<String>,
}

#[cdk_rsx::dto]
pub struct Review {
    pub patch: Metadata,
    pub conflict: bool,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Profile {
    value: Metadata,
    // Preserve intervening changes even if the visible text changes back.
    name: u64,
    description: u64,
    url: u64,
    logo: u64,
}

fn profile(data: &Data) -> Profile {
    if data.profile.is_empty() {
        Profile {
            value: Metadata {
                name: Some("Civic".into()),
                ..Default::default()
            },
            ..Default::default()
        }
    } else {
        unpack(&data.profile)
    }
}

impl Profile {
    fn conflict(&self, patch: &Metadata) -> bool {
        let v = patch.revision;
        v > self.value.revision
            || (patch.name.is_some() && self.name > v)
            || (patch.description.is_some() && self.description > v)
            || (patch.url.is_some() && self.url > v)
            || (patch.logo.is_some() && self.logo > v)
    }
    fn update(&mut self, patch: Metadata) -> Result<(), String> {
        if self.conflict(&patch) {
            return Err("profile changed since review".into());
        }
        let v = self
            .value
            .revision
            .checked_add(1)
            .ok_or("profile revision exhausted")?;
        self.value.revision = v;
        if let Some(name) = patch.name {
            self.value.name = Some(name);
            self.name = v
        }
        if let Some(description) = patch.description {
            self.value.description = Some(description);
            self.description = v
        }
        if let Some(url) = patch.url {
            self.value.url = Some(url);
            self.url = v
        }
        if let Some(logo) = patch.logo {
            self.value.logo = Some(logo);
            self.logo = v
        }
        Ok(())
    }
}

fn display_text(s: &str, multiline: bool) -> bool {
    !s.trim().is_empty() && !s.chars().any(|c| {
        (c.is_control() && !(multiline && c=='\n')) ||
        matches!(c,'\u{061c}'|'\u{200e}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
    })
}

fn website(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("https://") else {
        return false;
    };
    if !(10..=512).contains(&s.len())
        || !display_text(s, false)
        || s.contains(['@', '\\'])
        || rest.contains("://")
        || s.chars().any(char::is_whitespace)
    {
        return false;
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if let Some((host, port)) = authority.split_once(':') {
        if port.is_empty()
            || !port.bytes().all(|c| c.is_ascii_digit())
            || !matches!(port.parse::<u16>(), Ok(1..))
        {
            return false;
        }
        host
    } else {
        authority
    };
    host.len() <= 253
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

// A bounded structural check only. No fetching, rendering or decompression.
// Require a single header, at least one data chunk and a terminal IEND.
fn png(s: &str) -> bool {
    if s.len() > LOGO_MAX {
        return false;
    }
    let Some(encoded) = s.strip_prefix(LOGO_PREFIX) else {
        return false;
    };
    let Ok(bytes) = data_encoding::BASE64.decode(encoded.as_bytes()) else {
        return false;
    };
    let Some(mut buf) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return false;
    };
    let mut first = true;
    let mut data = false;
    let read = |b: &[u8]| u32::from_be_bytes(b[0..4].try_into().unwrap());
    while buf.len() >= 12 {
        let len = read(buf) as usize;
        if len > buf.len() - 12 {
            return false;
        }
        let kind = &buf[4..8];
        if crc32fast::hash(&buf[4..8 + len]) != read(&buf[8 + len..])
            || !kind.iter().all(u8::is_ascii_alphabetic)
        {
            return false;
        }
        if first {
            if kind != b"IHDR"
                || len != 13
                || !(1..=4096).contains(&read(&buf[8..]))
                || !(1..=4096).contains(&read(&buf[12..]))
            {
                return false;
            }
            first = false;
        } else {
            match kind {
                b"IHDR" | b"acTL" | b"fcTL" | b"fdAT" => return false,
                b"IDAT" => data |= len > 0,
                b"IEND" => return data && len == 0 && buf.len() == 12,
                _ => {}
            }
        }
        buf = &buf[len + 12..];
    }
    false
}

impl Metadata {
    fn validate(&self) -> Result<(), String> {
        if self.name.is_none()
            && self.description.is_none()
            && self.url.is_none()
            && self.logo.is_none()
        {
            return Err("select at least one profile field".into());
        }
        if self
            .name
            .as_ref()
            .is_some_and(|s| !(4..=255).contains(&s.len()) || !display_text(s, false))
        {
            return Err("name must be 4 to 255 UTF-8 bytes of display text".into());
        }
        if self
            .description
            .as_ref()
            .is_some_and(|s| !(10..=2000).contains(&s.len()) || !display_text(s, true))
        {
            return Err("description must be 10 to 2000 UTF-8 bytes of display text".into());
        }
        if self.url.as_ref().is_some_and(|s| !website(s)) {
            return Err("use a 10 to 512 byte HTTPS URL with a host and no credentials".into());
        }
        if self.logo.as_ref().is_some_and(|s| !png(s)) {
            return Err(
                "use a static PNG data URI up to 341334 bytes and 4096 pixels per side".into(),
            );
        }
        Ok(())
    }
    fn digest(&self, id: u64) -> Vec<u8> {
        let mut h = Sha256::new()
            .chain_update(b"civic/metadata/v1\0")
            .chain_update(id.to_be_bytes())
            .chain_update(self.revision.to_be_bytes());
        for v in [&self.name, &self.description, &self.url, &self.logo] {
            if let Some(text) = v {
                h.update((text.len() as u32).to_be_bytes());
                h.update(text.as_bytes());
            } else {
                h.update(u32::MAX.to_be_bytes())
            }
        }
        h.finalize().to_vec()
    }
}

#[derive(Default)]
pub(super) struct Plan {
    patch: Option<(u64, Vec<u8>, u64)>,
    profile: Option<Profile>,
}
impl Plan {
    pub(super) fn staged(&self, id: u64) -> bool {
        self.patch.as_ref().is_some_and(|(key, _, _)| *key == id)
    }
}
pub(super) fn stage(tx: &mut Tx<'_>, id: u64, patch: &Metadata) -> Result<Action, String> {
    patch.validate()?;
    if profile(tx.data).conflict(patch) {
        return Err("profile changed since review".into());
    }
    let bytes = postcard::to_allocvec(patch).map_err(|e| e.to_string())?;
    let new_size = tx
        .data
        .edit_bytes
        .checked_add(bytes.len() as u64)
        .filter(|&n| n <= EDIT_LIMIT)
        .ok_or("profile history capacity reached")?;
    tx.plan.metadata.patch = Some((id, bytes, new_size));
    Ok(Action::ManageSnsMetadata {
        digest: patch.digest(id),
    })
}

pub(super) fn apply(d: &mut Data, plan: Plan) {
    if let Some((id, bytes, size)) = plan.patch {
        let start = d.edit_runs.remove(&(id - 1)).unwrap_or(id);
        assert!(d.edit_runs.insert(id, start).is_none());
        assert!(
            d.edits
                .insert(id, cdk_rsx_collections::nyxus::Vec::from_transient(bytes))
                .is_none()
        );
        d.edit_bytes = size;
    }
    if let Some(current) = plan.profile {
        d.profile = pack(&current);
    }
}

pub(super) fn reviewed(p: &Proposal, seen: &[u8]) -> Result<(), String> {
    match &p.action {
        Action::ManageSnsMetadata { digest } if seen.len() == 32 && seen == digest => Ok(()),
        Action::ManageSnsMetadata { .. } => Err("review the exact profile digest".into()),
        _ => Err("not a profile proposal".into()),
    }
}

pub(super) fn publish(tx: &mut Tx<'_>, p: &Proposal, seen: &[u8]) -> Result<(), String> {
    reviewed(p, seen)?;
    let patch: Metadata = unpack(tx.data.edits.get(&p.id).ok_or("missing profile patch")?);
    if patch.digest(p.id) != seen {
        return Err("profile commitment mismatch".into());
    }
    patch.validate()?;
    let mut current = profile(tx.data);
    current.update(patch)?;
    tx.plan.metadata.profile = Some(current);
    Ok(())
}

#[cdk_rsx::query]
fn get_metadata() -> Metadata {
    crate::require_role(|c| c.governance);
    select(|d| profile(d).value)
}

#[cdk_rsx::query]
fn metadata_patch(id: u64) -> Option<Review> {
    crate::require_role(|c| c.governance);
    select(|d| {
        let patch: Metadata = unpack(d.edits.get(&id)?);
        Some(Review {
            conflict: profile(d).conflict(&patch),
            patch,
        })
    })
}

#[cdk_rsx::update(request_limits=REQUEST)]
fn propose_metadata(neuron_id: u64, title: String, patch: Metadata) -> Result<u64, String> {
    let config = crate::live()?;
    let id = stats()
        .proposals
        .checked_add(1)
        .ok_or("proposal IDs exhausted")?;
    ballot::dispatch(ballot::Change::Metadata {
        id,
        neuron_id,
        owner: crate::caller(),
        at: crate::now(),
        title,
        patch,
        config,
    })?;
    Ok(id)
}

#[cdk_rsx::update(request_limits=super::ballot::PROPOSAL_LIMITS)]
fn vote_metadata(id: u64, neuron_id: u64, digest: Vec<u8>, yes: bool) -> Result<(), String> {
    crate::live()?;
    ballot::dispatch(ballot::Change::MetadataVote {
        id,
        owner: crate::caller(),
        neuron_id,
        at: crate::now(),
        digest,
        yes,
    })
}

#[cdk_rsx::update(request_limits=super::ballot::PROPOSAL_LIMITS)]
fn execute_metadata(id: u64, digest: Vec<u8>) -> Result<(), String> {
    crate::live()?;
    commit(Command::Policy(policy::Change::Metadata {
        id,
        at: crate::now(),
        digest,
    }))
    .map(|_| ())
}

// Keep the V1-V8 wire enum exactly four cases wide. A legacy list steps
// over unknown runs without truncating pagination or inventing a motion.
#[cdk_rsx::dto]
pub enum ClassicAction {
    Motion,
    ChangeFee {
        revision: u64,
        fee: u64,
    },
    Grant {
        icp: bool,
        recipient: Principal,
        gross: u64,
    },
    Upgrade(Upgrade),
}
impl From<ClassicAction> for Action {
    fn from(a: ClassicAction) -> Self {
        match a {
            ClassicAction::Motion => Self::Motion,
            ClassicAction::ChangeFee { revision, fee } => Self::ChangeFee { revision, fee },
            ClassicAction::Grant {
                icp,
                recipient,
                gross,
            } => Self::Grant {
                icp,
                recipient,
                gross,
            },
            ClassicAction::Upgrade(u) => Self::Upgrade(u),
        }
    }
}
pub(super) fn classic(p: Proposal) -> Option<Proposal<ClassicAction>> {
    let action = match p.action {
        Action::Motion => ClassicAction::Motion,
        Action::ChangeFee { revision, fee } => ClassicAction::ChangeFee { revision, fee },
        Action::Grant {
            icp,
            recipient,
            gross,
        } => ClassicAction::Grant {
            icp,
            recipient,
            gross,
        },
        Action::Upgrade(u) => ClassicAction::Upgrade(u),
        Action::ManageSnsMetadata { .. } => return None,
    };
    Some(Proposal {
        action,
        id: p.id,
        proposer: p.proposer,
        title: p.title,
        fee: p.fee,
        created: p.created,
        high: p.high,
        cursor: p.cursor,
        total: p.total,
        yes: p.yes,
        no: p.no,
        supporters: p.supporters,
        opened: p.opened,
        deadline: p.deadline,
        decided: p.decided,
        status: p.status,
    })
}
pub(super) fn classic_page(d: &Data, after: u64, limit: u32) -> Vec<Proposal<ClassicAction>> {
    let mut result = Vec::new();
    let mut cursor = after;
    let high = standings(d).proposals;
    while cursor < high && result.len() < (limit as u64).min(PAGE) as usize {
        cursor += 1;
        if let Some((&end, &start)) = d.edit_runs.range(cursor..).next()
            && start <= cursor
        {
            cursor = end;
            continue;
        }
        let p = proposal_of(d, cursor).expect("retained proposal");
        result.push(classic(ballot::public(p)).expect("catalog and metadata ranges agree"));
    }
    result
}

#[cfg(test)]
#[path = "metadata_tests.rs"]
mod tests;

#[cdk_rsx::update(request_limits=REQUEST)]
fn propose_metadata_as_delegate(
    neuron_id: u64,
    revision: u64,
    title: String,
    patch: Metadata,
) -> Result<u64, String> {
    let a = permissions::authority(neuron_id, revision, permissions::SUBMIT)?;
    let id = stats()
        .proposals
        .checked_add(1)
        .ok_or("proposal IDs exhausted")?;
    ballot::send(
        ballot::Change::Metadata {
            id,
            neuron_id,
            owner: a.owner,
            at: crate::now(),
            title,
            patch,
            config: crate::live()?,
        },
        Some(a),
    )?;
    Ok(id)
}
#[cdk_rsx::update(request_limits=super::ballot::PROPOSAL_LIMITS)]
fn vote_metadata_as_delegate(
    neuron_id: u64,
    revision: u64,
    id: u64,
    digest: Vec<u8>,
    yes: bool,
) -> Result<(), String> {
    let a = permissions::authority(neuron_id, revision, permissions::VOTE)?;
    ballot::send(
        ballot::Change::MetadataVote {
            id,
            owner: a.owner,
            neuron_id,
            at: crate::now(),
            digest,
            yes,
        },
        Some(a),
    )
}
