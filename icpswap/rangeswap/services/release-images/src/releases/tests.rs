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
