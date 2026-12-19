use super::*;

fn edit(name: &str) -> Metadata {
    Metadata {
        name: Some(name.into()),
        ..Default::default()
    }
}

#[test]
fn validate_boundaries() {
    for (n, expected) in [(3, false), (4, true), (255, true), (256, false)] {
        assert_eq!(edit(&"a".repeat(n)).validate().is_ok(), expected)
    }
    assert!(edit("éé").validate().is_ok());
    for name in ["    ", "name\n", "name\u{202e}", "name\x1b", "name\u{2066}"] {
        assert!(edit(name).validate().is_err());
    }
    for (n, expected) in [(9, false), (10, true), (2000, true), (2001, false)] {
        assert_eq!(
            Metadata {
                description: Some("a".repeat(n)),
                ..Default::default()
            }
            .validate()
            .is_ok(),
            expected
        );
    }
    for url in [
        "https://ab",
        "https://example.com:8080",
        "https://www.example.org/x?y=z#i",
    ] {
        assert!(website(url), "{url}");
    }
    for url in [
        "http://ab",
        "https://a",
        "https:///path",
        "https://ab:65536",
        "https://ab/https://a",
        "https://ab@cd",
        "https://ab\\cd",
        "https://a\nb",
        "https://ab..org",
        "https://ab /index",
        "https://.ab",
        "https://ab:-1",
        "https://a:b@cd",
        "https://-a.org",
    ] {
        assert!(!website(url), "{url}");
    }
    let mut url = format!("https://ab/{}", "a".repeat(501));
    assert!(website(&url));
    url.push('b');
    assert!(!website(&url));
    assert!(Metadata::default().validate().is_err());
}

#[test]
fn stale_field_cannot_reappear_after_change_back() {
    let mut current = Profile::default();
    current.update(edit("Civic")).unwrap();
    current
        .update(Metadata {
            revision: 1,
            ..edit("Civic garden")
        })
        .unwrap();
    current
        .update(Metadata {
            revision: 2,
            ..edit("Civic")
        })
        .unwrap();
    let stale = Metadata {
        revision: 1,
        description: Some("A new description".into()),
        ..edit("Outdated")
    };
    let before = current.value.clone();
    assert!(current.update(stale).is_err());
    assert_eq!(current.value, before);
    assert!(
        current
            .update(Metadata {
                revision: 4,
                ..edit("Future")
            })
            .is_err()
    );
    current
        .update(Metadata {
            description: Some("Only the description".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(current.value.revision, 4);
    assert_eq!(current.value.name.as_deref(), Some("Civic"));
}

#[test]
fn digest_pins_each_field_revision_and_id() {
    let x = edit("Civic Garden");
    let a = x.digest(1);
    assert_ne!(a, x.digest(2));
    assert_ne!(
        a,
        Metadata {
            revision: 1,
            ..x.clone()
        }
        .digest(1)
    );
    assert_ne!(
        a,
        Metadata {
            description: x.name,
            ..Default::default()
        }
        .digest(1)
    );
    assert_ne!(a, edit("Civic Gardens").digest(1));
}

#[test]
fn quota_and_recorded_patch_are_atomic() {
    let mut data = Data {
        edit_bytes: EDIT_LIMIT,
        ..Default::default()
    };
    assert!(stage(&mut Tx::new(&data), 1, &edit("Civic Pond")).is_err());
    let patch = edit("Civic Pond");
    data.edit_bytes -= postcard::to_allocvec(&patch).unwrap().len() as u64;
    let mut tx = Tx::new(&data);
    stage(&mut tx, 1, &patch).unwrap();
    let plan = tx.plan.metadata;
    apply(&mut data, plan);
    assert_eq!(data.edit_bytes, EDIT_LIMIT);
    assert_eq!(unpack::<Metadata>(&data.edits[&1]), patch);
    assert!(stage(&mut Tx::new(&data), 2, &patch).is_err());
}

#[test]
fn payload_bytes_and_old_pages_survive_interleaved_edits() {
    let mut d = Data::default();
    let classic = Proposal {
        id: 1,
        proposer: 2,
        title: "One".into(),
        action: ClassicAction::Motion,
        fee: 1,
        created: 10,
        high: 4,
        cursor: 4,
        total: 4,
        yes: 2,
        no: 0,
        supporters: 1,
        opened: 11,
        deadline: 45,
        decided: 0,
        status: "Open".into(),
    };
    let bytes = pack(&classic);
    let p: Proposal = unpack(&bytes);
    assert_eq!(postcard::to_allocvec(&p).unwrap(), bytes.as_slice());
    for id in 1..=271 {
        let mut row = p.clone();
        row.id = id;
        if id != 1 && id != 140 && id != 271 {
            let mut tx = Tx::new(&d);
            row.action = stage(&mut tx, id, &edit("Civic Orchard")).unwrap();
            let plan = tx.plan.metadata;
            apply(&mut d, plan);
        }
        d.proposals.insert(id, pack(&row));
    }
    d.stats = pack(&Stats {
        proposals: 271,
        ..Default::default()
    });
    for (after, limit, expected) in [
        (0, 2, vec![1, 140]),
        (60, 2, vec![140, 271]),
        (1, 1, vec![140]),
        (140, 128, vec![271]),
        (u64::MAX, 128, vec![]),
        (0, 0, vec![]),
    ] {
        assert_eq!(
            classic_page(&d, after, limit)
                .iter()
                .map(|p| p.id)
                .collect::<Vec<_>>(),
            expected
        );
    }
}
