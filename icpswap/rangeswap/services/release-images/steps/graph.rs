use super::*;
#[allow(dead_code, unused_imports)]
mod graph {
    include!(env!("CDK_RSX_GRAPH_HELPER"));
}

fn who(id: i32) -> Principal {
    Principal::from_slice(&[id as u8, 1])
}
fn fixture(id: i32) -> Vec<u8> {
    let mut image = vec![id as u8; if id == 1 { PART + 1 } else { 12 }];
    image[..8].copy_from_slice(b"\0asm\x01\0\0\0");
    image
}
#[test]
fn release_graph() {
    let actions = [
        [0, 0, 4, 0],
        [1, 1, 1, 1],
        [1, 1, 1, 2],
        [1, 2, 2, 1],
        [1, 3, 1, 1],
        [2, 1, 1, 1],
        [2, 1, 1, 2],
        [2, 1, 2, 1],
        [3, 1, 1, 0],
        [3, 2, 2, 0],
        [3, 3, 1, 0],
        [4, 1, 1, 1],
        [4, 1, 2, 1],
        [4, 1, 3, 2],
        [4, 1, 3, 3],
        [4, 2, 2, 3],
        [4, 3, 3, 3],
        [5, 1, 1, 1],
        [5, 1, 3, 1],
        [5, 2, 3, 1],
        [5, 2, 3, 2],
        [5, 3, 3, 1],
        [5, 3, 3, 2],
        [5, 3, 3, 3],
    ];
    let images = [vec![], fixture(1), fixture(2), fixture(3)];
    let digest = images
        .each_ref()
        .map(|b| <[u8; 32]>::from(Sha256::digest(b)));
    graph::explore(
        Data::default,
        &actions,
        |a| a.to_vec(),
        |d| {
            let Some(s) = d.status() else {
                return vec![0; 10];
            };
            assert_eq!(s.role, 1);
            assert_eq!(s.registry, who(9));
            assert_eq!(s.approver, who(3));
            let mut projection = vec![
                1,
                s.high as i32,
                0,
                0,
                0,
                0,
                0,
                s.version as i32,
                s.cleared as i32,
                0,
            ];
            if let Some(p) = s.staged {
                let n = p.session as usize;
                assert_eq!(p.session, s.high);
                assert_eq!(p.size as usize, images[n].len());
                projection[2] = if p.uploader == who(1) {
                    1
                } else {
                    assert_eq!(p.uploader, who(2));
                    2
                };
                projection[3] = if p.hash.as_slice() == digest[n] {
                    1
                } else {
                    assert_eq!(p.hash.as_slice(), [42; 32]);
                    2
                };
                projection[4] = if p.received as usize == PART {
                    1
                } else {
                    assert_eq!(p.received, p.size);
                    if n == 1 { 2 } else { 1 }
                };
                projection[5] = p.sealed as i32;
                let staged = d.image(Source::Staging(p.session));
                assert_eq!(staged.is_some(), p.sealed);
                if let Some(staged) = staged {
                    assert_eq!(staged.bytes.as_slice(), images[n])
                }
            }
            for version in 1..=s.version {
                let item = d.retained(version).expect("retained release");
                let n = item.session as usize;
                assert_eq!(item.digest, digest[n]);
                assert_eq!(item.bytes.as_slice(), images[n]);
                assert!(item.sealed);
                if version == 1 {
                    projection[9] = n as i32
                }
                if version == s.version {
                    projection[6] = n as i32
                }
            }
            assert_eq!(
                s.active.map(|a| a.session as i32).unwrap_or_default(),
                projection[6]
            );
            projection
        },
        |d, &[op, id, actor, arg]| {
            let session = id as u64;
            let image = &images[id as usize];
            let action = match op {
                0 => Action::Configure {
                    registry: who(9),
                    role: 1,
                    uploaders: [who(1), who(2)],
                    approver: who(3),
                },
                1 | 2 => Action::Upload {
                    session,
                    digest: if arg == 1 {
                        digest[id as usize]
                    } else {
                        [42; 32]
                    },
                    size: image.len() as u32,
                    index: (op - 1) as u8,
                    bytes: if op == 1 {
                        &image[..image.len().min(PART)]
                    } else {
                        &image[PART..]
                    },
                },
                3 => Action::Seal(session),
                4 => Action::Clear {
                    session,
                    received: if arg == 1 {
                        PART as u32
                    } else {
                        image.len() as u32
                    },
                    sealed: arg == 3,
                },
                5 => Action::Activate {
                    session,
                    digest: digest[id as usize],
                    registry: who(9),
                    role: 1,
                    version: arg as u64,
                },
                _ => unreachable!(),
            };
            match decide(d, &(who(actor), action)) {
                Ok(change) => {
                    apply(d, change);
                    (graph::Outcome::Commit, vec![0])
                }
                Err(code) => (graph::Outcome::Refusal, vec![code.into()]),
            }
        },
    );
}
