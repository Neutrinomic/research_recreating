use super::*;
fn user(n: u8) -> Principal {
    Principal::from_slice(&[n, 1])
}
fn issue(d: &mut Data, u: u8, a: Action) -> u8 {
    match decide(d, &(user(u), a)) {
        Ok(c) => {
            apply(d, c);
            0
        }
        Err(code) => code,
    }
}
fn start() -> Data {
    let mut d = Data::default();
    let config = Action::Configure {
        registry: user(10),
        role: 2,
        uploaders: [user(1), user(2)],
        approver: user(3),
    };
    assert_eq!(issue(&mut d, 9, config), 0);
    assert_eq!(issue(&mut d, 9, config), STALE);
    d
}
const IMAGE: &[u8] = b"\0asm\x01\0\0\0";
fn part(session: u64, image: &[u8], index: u8) -> Action<'_> {
    let offset = index as usize * PART;
    Action::Upload {
        session,
        digest: Sha256::digest(image).into(),
        size: image.len() as u32,
        index,
        bytes: &image[offset..image.len().min(offset + PART)],
    }
}
fn approve(session: u64, version: u64) -> Action<'static> {
    Action::Activate {
        session,
        digest: Sha256::digest(IMAGE).into(),
        version,
        registry: user(10),
        role: 2,
    }
}
fn clear(session: u64, sealed: bool) -> Action<'static> {
    Action::Clear {
        session,
        received: IMAGE.len() as u32,
        sealed,
    }
}

#[test]
fn seal_clear_replay_and_new_owner() {
    let mut d = start();
    assert_eq!(issue(&mut d, 3, part(1, IMAGE, 0)), POLICY);
    assert_eq!(issue(&mut d, 1, part(1, IMAGE, 0)), 0);
    assert_eq!(issue(&mut d, 2, Action::Seal(1)), POLICY);
    assert_eq!(issue(&mut d, 3, approve(1, 1)), INCOMPLETE);
    assert!(d.page(Source::Staging(1), 0).is_none());
    assert_eq!(issue(&mut d, 1, Action::Seal(1)), 0);
    assert_eq!(issue(&mut d, 2, clear(1, true)), POLICY);
    assert_eq!(issue(&mut d, 3, clear(1, false)), STALE);
    assert_eq!(issue(&mut d, 3, clear(1, true)), 0);
    assert!(d.page(Source::Staging(1), 0).is_none());
    assert_eq!(issue(&mut d, 3, approve(1, 1)), STALE);
    assert_eq!(issue(&mut d, 1, part(1, IMAGE, 0)), STALE);
    assert_eq!(issue(&mut d, 2, part(2, IMAGE, 0)), 0);
    assert_eq!(issue(&mut d, 2, Action::Seal(2)), 0);
    assert_eq!(issue(&mut d, 3, approve(1, 1)), STALE);
    assert_eq!(issue(&mut d, 3, clear(1, true)), STALE);
    assert_eq!(issue(&mut d, 2, approve(2, 1)), POLICY);
    assert_eq!(issue(&mut d, 3, approve(2, 1)), 0);
    assert_eq!(issue(&mut d, 3, approve(2, 1)), STALE);
    assert_eq!(issue(&mut d, 3, clear(2, true)), STALE);
    assert_eq!(d.page(Source::Active(1), 0).unwrap().as_slice(), IMAGE);
    assert!(d.page(Source::Staging(2), 0).is_none());
    let s = d.status().unwrap();
    assert_eq!((s.cleared, s.version, s.high), (1, 1, 2));
}

#[test]
fn largest_image_is_paged_and_bound_to_one_uploader() {
    let mut d = start();
    let mut bytes = vec![7; MAX_SIZE + 1];
    bytes[..8].copy_from_slice(IMAGE);
    assert_eq!(issue(&mut d, 1, part(1, &bytes, 0)), INVALID);
    bytes.pop();
    for index in 0..8 {
        let p = part(1, &bytes, index);
        if index > 0 {
            assert_eq!(issue(&mut d, 2, p), POLICY)
        }
        assert_eq!(issue(&mut d, 1, p), 0);
        assert_eq!(issue(&mut d, 1, p), STALE);
        if index < 7 {
            assert_eq!(issue(&mut d, 1, Action::Seal(1)), INCOMPLETE)
        }
    }
    assert_eq!(issue(&mut d, 1, Action::Seal(1)), 0);
    assert_eq!(issue(&mut d, 3, approve(1, 1)), MISMATCH);
    for index in 0..8 {
        let page = d.page(Source::Staging(1), index).unwrap();
        assert_eq!(
            page.as_slice(),
            &bytes[index as usize * PART..(index as usize + 1) * PART]
        );
    }
    assert!(d.page(Source::Staging(1), 8).is_none());
}
#[test]
fn retain_all_versions_and_stop_before_reuse() {
    let mut d = start();
    for i in 1..=LIMIT as u64 {
        assert_eq!(issue(&mut d, 1, part(i, IMAGE, 0)), 0);
        assert_eq!(issue(&mut d, 1, Action::Seal(i)), 0);
        assert_eq!(issue(&mut d, 3, approve(i, i)), 0);
    }
    let n = LIMIT as u64;
    assert_eq!(issue(&mut d, 1, part(n + 1, IMAGE, 0)), FULL);
    assert!(d.page(Source::Active(1), 0).is_none());
    for i in 1..=n {
        assert_eq!(d.retained(i).unwrap().session, i);
        assert_eq!(d.page(Source::Retained(i), 0).unwrap().as_slice(), IMAGE);
    }
}
#[test]
fn digest_and_target_are_independent_requirements() {
    let mut d = start();
    let corrupt = Action::Upload {
        session: 1,
        digest: [42; 32],
        size: 8,
        index: 0,
        bytes: IMAGE,
    };
    assert_eq!(issue(&mut d, 1, corrupt), 0);
    assert_eq!(issue(&mut d, 1, Action::Seal(1)), MISMATCH);
    assert!(d.page(Source::Staging(1), 0).is_none());
    assert_eq!(issue(&mut d, 1, clear(1, false)), 0);
    assert_eq!(issue(&mut d, 2, part(2, IMAGE, 0)), 0);
    assert_eq!(issue(&mut d, 2, Action::Seal(2)), 0);
    for (registry, role, version) in [(7, 2, 1), (10, 1, 1), (10, 2, 2)] {
        let a = Action::Activate {
            session: 2,
            digest: Sha256::digest(IMAGE).into(),
            registry: user(registry),
            role,
            version,
        };
        assert_eq!(issue(&mut d, 3, a), STALE);
    }
    d.pending = Mem::Slot::Empty;
    d.high = u64::MAX;
    assert_eq!(issue(&mut d, 1, part(0, IMAGE, 0)), STALE);
}
#[cfg(test)]
mod rotation_cases {
    use super::super::roster::{CAPACITY, REPLAY};
    use super::*;

    fn request(d: &Data, first: u8, second: u8) -> RosterChange {
        let r = d.roster(user(11), false).unwrap();
        RosterChange {
            service: r.service,
            registry: r.registry,
            approver: r.approver,
            revision: r.revision,
            first: r.first,
            second: r.second,
            high: r.high,
            version: r.version,
            staged: r.staged,
            next_first: user(first),
            next_second: user(second),
        }
    }

    fn set(d: &mut Data, u: u8, q: &RosterChange) -> u8 {
        issue(
            d,
            u,
            Action::Replace {
                service: user(11),
                request: q,
            },
        )
    }

    #[test]
    fn replay_binds_controller_and_revision_even_after_aba() {
        let mut d = start();
        let mut proposal = request(&d, 4, 2);
        let back = request(&d, 1, 2);
        assert_eq!(set(&mut d, 9, &back), INVALID);
        for b in [
            Principal::anonymous(),
            Principal::from_slice(&[]),
            user(11),
            user(10),
            user(3),
            user(2),
        ] {
            proposal.next_first = b;
            assert_eq!(set(&mut d, 9, &proposal), INVALID);
        }
        proposal.next_first = user(4);
        assert_eq!(set(&mut d, 9, &proposal), 0);
        let back = request(&d, 1, 2);
        assert_eq!(set(&mut d, 9, &back), 0);
        assert_eq!(set(&mut d, 8, &proposal), STALE);
        assert_eq!(set(&mut d, 9, &proposal), REPLAY);
        proposal.next_second = user(5);
        assert_eq!(set(&mut d, 9, &proposal), STALE);
        assert_eq!(d.rotations.len(), 2);
        assert_eq!(d.authority.as_ref().unwrap().uploaders, [user(1), user(2)]);
        assert!(d.receipt(user(11), u32::MAX).is_none());
    }

    #[test]
    fn preserved_owner_keeps_its_prefix_but_revoked_seal_cannot_revive() {
        let mut d = start();
        let mut bytes = vec![7; PART + 1];
        bytes[..8].copy_from_slice(IMAGE);
        assert_eq!(issue(&mut d, 1, part(1, &bytes, 0)), 0);
        let keep = request(&d, 1, 4);
        assert_eq!(set(&mut d, 9, &keep), 0);
        let stale = request(&d, 2, 4);
        assert_eq!(issue(&mut d, 1, part(1, &bytes, 1)), 0);
        assert_eq!(set(&mut d, 9, &stale), STALE);
        let stale = request(&d, 2, 4);
        assert_eq!(issue(&mut d, 1, Action::Seal(1)), 0);
        assert_eq!(set(&mut d, 9, &stale), STALE);
        let revoke = request(&d, 2, 4);
        assert_eq!(set(&mut d, 9, &revoke), 0);
        assert_eq!(set(&mut d, 9, &revoke), REPLAY);
        let denied = request(&d, 2, 1);
        assert_eq!(set(&mut d, 9, &denied), POLICY);
        let clear = Action::Clear {
            session: 1,
            received: bytes.len() as u32,
            sealed: true,
        };
        assert_eq!(issue(&mut d, 1, clear), POLICY);
        assert_eq!(issue(&mut d, 3, approve(1, 1)), POLICY);
        assert_eq!(issue(&mut d, 3, clear), 0);
        assert_eq!(set(&mut d, 9, &denied), STALE);
        assert_eq!(issue(&mut d, 2, part(2, IMAGE, 0)), 0);
        assert!(d.receipt(user(11), 2).unwrap().change == revoke);
    }

    #[test]
    fn full_roster_preserves_retries_releases_and_exact_approver_clear() {
        let mut d = start();
        assert_eq!(issue(&mut d, 1, part(1, IMAGE, 0)), 0);
        assert_eq!(issue(&mut d, 1, Action::Seal(1)), 0);
        assert_eq!(issue(&mut d, 3, approve(1, 1)), 0);
        let first = request(&d, 4, 2);
        for i in 0..CAPACITY - 1 {
            let next = request(&d, if i % 2 == 0 { 4 } else { 1 }, 2);
            assert_eq!(set(&mut d, 9, &next), 0);
        }
        assert_eq!(issue(&mut d, 4, part(2, IMAGE, 0)), 0);
        let last = request(&d, 1, 2);
        assert_eq!(set(&mut d, 9, &last), 0);
        let full = request(&d, 1, 5);
        assert_eq!(set(&mut d, 9, &full), FULL);
        assert_eq!(set(&mut d, 9, &last), REPLAY);
        assert_eq!(set(&mut d, 9, &first), REPLAY);
        assert_eq!(d.rotations.len(), CAPACITY as usize);
        assert!(d.receipt(user(11), CAPACITY).unwrap().change == last);
        assert_eq!(issue(&mut d, 4, clear(2, false)), POLICY);
        assert_eq!(issue(&mut d, 3, clear(2, false)), 0);
        assert_eq!(d.retained(1).unwrap().uploader, user(1));
        assert_eq!(d.last_cleared, 2);
        assert_eq!(d.high, 2);
    }
}
