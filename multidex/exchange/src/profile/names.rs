//! One management call provides the initial name and five later choices.
//! The caller identifies a temporary permit only. Names depend on the draw.
use cdk_rsx::{Principal, call::Call, wire};
use std::cell::Cell;

const ADJECTIVES: [&str; 25] = [
    "Amber", "Bold", "Brave", "Calm", "Cosmic", "Dark", "Deep", "Dusty", "Fair", "Fierce", "Frost",
    "Gold", "Iron", "Jade", "Keen", "Lone", "Mystic", "Noble", "Pure", "Quick", "Silent", "Silver",
    "Swift", "Wild", "Wise",
];
const NOUNS: [&str; 25] = [
    "Bear", "Buck", "Crane", "Crow", "Drake", "Eagle", "Falcon", "Fox", "Hawk", "Heron", "Horse",
    "Lynx", "Moose", "Nebula", "Otter", "Phoenix", "Raven", "Shark", "Stag", "Tiger", "Viper",
    "Warden", "Wolf", "Wraith", "Wren",
];
const NUMBERS: u32 = 9_990;
const NAMES: u32 = ADJECTIVES.len() as u32 * NOUNS.len() as u32 * NUMBERS;

pub(super) fn name(index: u32) -> String {
    let index = index % NAMES;
    let pair = (index / NUMBERS) as usize;
    let adjective = ADJECTIVES[pair / NOUNS.len()];
    let noun = NOUNS[pair % NOUNS.len()];
    format!("{adjective}-{noun}-{}", 10 + index % NUMBERS)
}

// At most five names are occupied when choosing the last one. Collisions
// within a profile need no additional calls or cross-customer lookups.
pub(super) fn unique(mut draws: [u32; 6]) -> [u32; 6] {
    for i in 0..draws.len() {
        let mut candidate = draws[i] % NAMES;
        while draws[..i].contains(&candidate) {
            candidate = (candidate + 1) % NAMES;
        }
        draws[i] = candidate;
    }
    draws
}

thread_local! {
    static ACTIVE: Cell<[Option<Principal>; 2]> = const { Cell::new([None; 2]) };
}

#[must_use]
struct Permit(usize);

impl Permit {
    fn acquire(who: Principal) -> Option<Self> {
        ACTIVE.with(|pool| {
            let mut active = pool.get();
            if active.contains(&Some(who)) {
                return None;
            }
            let slot = active.iter().position(Option::is_none)?;
            active[slot] = Some(who);
            pool.set(active);
            Some(Self(slot))
        })
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        ACTIVE.with(|pool| {
            let mut active = pool.get();
            active[self.0] = None;
            pool.set(active);
        });
    }
}

fn decode(bytes: &[u8]) -> Option<[u32; 6]> {
    let blob: [u8; 32] = crate::ledger::decode::<Vec<u8>>(bytes)?.try_into().ok()?;
    let (words, _) = blob.as_chunks::<4>();
    Some(std::array::from_fn(|i| u32::from_be_bytes(words[i])))
}

pub(super) async fn draw(who: Principal) -> Option<[u32; 6]> {
    let _permit = Permit::acquire(who)?;
    let reply = Call::bounded_wait(Principal::management_canister(), "raw_rand")
        .change_timeout(30)
        .take_raw_args(candid::encode_args(()).ok()?)
        .with_response_limits(wire::Limits {
            bytes: 128,
            ..wire::DEFAULT_LIMITS
        })
        .await
        .ok()?;
    decode(&reply.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_one_32_byte_candid_blob() {
        let blob: Vec<u8> = (0..32).collect();
        let valid = candid::encode_one(&blob).unwrap();
        assert_eq!(
            decode(&valid),
            Some([
                0x00010203, 0x04050607, 0x08090a0b, 0x0c0d0e0f, 0x10111213, 0x14151617
            ])
        );
        for size in [0, 24, 31, 33] {
            assert_eq!(decode(&candid::encode_one(vec![0u8; size]).unwrap()), None);
        }
        assert_eq!(decode(&blob), None);
        assert_eq!(decode(&candid::encode_args((blob, 1u8)).unwrap()), None);
        assert_eq!(decode(&valid[..valid.len() - 1]), None);
    }

    #[test]
    fn failed_draw_releases_only_its_own_slot() {
        let owner = |id| Principal::from_slice(&[id, 1]);
        let first = Permit::acquire(owner(1)).unwrap();
        assert!(Permit::acquire(owner(1)).is_none());
        let failed = || {
            let _second = Permit::acquire(owner(2)).unwrap();
            assert!(Permit::acquire(owner(3)).is_none());
            decode(&[])
        };
        assert_eq!(failed(), None);
        let second = Permit::acquire(owner(2)).unwrap();
        assert!(Permit::acquire(owner(1)).is_none());
        drop(first);
        let third = Permit::acquire(owner(3)).unwrap();
        assert!(Permit::acquire(owner(1)).is_none());
        drop((second, third));
        assert_eq!(ACTIVE.with(Cell::get), [None; 2]);
    }

    #[test]
    fn six_distinct_choices_even_at_wraparound() {
        assert_eq!(name(0), "Amber-Bear-10");
        assert_eq!(name(NUMBERS), "Amber-Buck-10");
        assert_eq!(name(NAMES - 1), "Wise-Wren-9999");
        assert_eq!(unique([NAMES - 1; 6]), [NAMES - 1, 0, 1, 2, 3, 4]);
        for raw in [[0; 6], [u32::MAX; 6], [0, NAMES, 1, 2, NAMES + 3, 4]] {
            let choices = unique(raw);
            assert_eq!(choices, unique(choices));
            assert!(choices.iter().all(|index| *index < NAMES));
            let names = choices.map(name);
            for (i, label) in names.iter().enumerate() {
                assert!(!names[..i].contains(label));
            }
        }
    }
}
