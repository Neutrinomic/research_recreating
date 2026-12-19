use super::*;

fn owner() -> Principal {
    Principal::from_slice(&[1, 1])
}

fn reserve() -> Principal {
    Principal::from_slice(&[2, 1])
}

fn tx(kind: u8) -> Transfer {
    Transfer {
        owner: 1,
        asset: 0,
        kind,
        key: 9,
        codec: CODEC_V1,
        fee: 1000,
        amount: 12_345_678,
        created: 756_454_373,
        expires: 60_756_454_373,
        destination: if kind == 2 { owner() } else { reserve() },
        block: 0,
        status: 1,
        attempts: 1,
        ..Transfer::default()
    }
}

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn amount_fee_time_and_authorization_scope_match_the_pinned_candid_interface() {
    // Produced independently with didc encode -d ledger-fixtures/.cache/ledger.did
    // using the method and transaction in each test. Alias sharing can change
    // the Candid type table. Check fields against didc here and pin the local
    // encoder's exact bytes separately below.
    let payout = bytes(concat!(
        "4449444c086c06fbca0101c6fcb60204ba89e5c20405a2de94eb060282f3f3910c07d8a38ca80d7d",
        "6c02b3b0dac30368ad86ca8305026e036d7b6e7d6e066d7b6e780100010201010001e807010c4d445831",
        "00000000000000090001e593162d00000000cec2f105"
    ));
    let pull = bytes(concat!(
        "4449444c086c07fbca0101c6fcb60204e185c1940202eaca8a9e0401ba89e5c2040582f3f3910c07d8a38ca80d7d",
        "6c02b3b0dac30368ad86ca8305026e036d7b6e7d6e066d7b6e780100010202010001e8070120",
        "0000000000000000000000000000000000000000000000000000000000000009",
        "0102010100010c4d445831000000000000000901e593162d00000000cec2f105"
    ));
    let (method, local) = prepare(reserve(), owner(), &tx(2)).unwrap();
    assert_eq!(method, "icrc1_transfer");
    for frame in [payout, local] {
        let p: TransferArg = decode(&frame).unwrap();
        assert_eq!(p.from_subaccount, None);
        assert_eq!(p.to.owner, owner());
        assert_eq!(p.to.subaccount, None);
        assert_eq!(p.amount, 12_345_678);
        assert_eq!(p.fee, Some(1_000));
        assert_eq!(p.created_at_time, Some(756_454_373));
        assert_eq!(p.memo, Some(memo(9)));
    }
    let (method, local) = prepare(reserve(), owner(), &tx(1)).unwrap();
    assert_eq!(method, "icrc2_transfer_from");
    for frame in [pull, local] {
        let p: TransferFromArgs = decode(&frame).unwrap();
        assert_eq!(p.spender_subaccount, Some(spender(9).to_vec()));
        assert_eq!(p.from.owner, owner());
        assert_eq!(p.from.subaccount, None);
        assert_eq!(p.to.owner, reserve());
        assert_eq!(p.to.subaccount, None);
        assert_eq!(p.amount, 12_345_678);
        assert_eq!(p.fee, Some(1_000));
        assert_eq!(p.created_at_time, Some(756_454_373));
        assert_eq!(p.memo, Some(memo(9)));
    }
}

#[test]
fn v1_preserves_the_original_candid_bytes_for_both_methods() {
    // Captured from the pre-versioning cdk-rsx-candid 0.10.43 adapter for
    // the same inputs as the independent didc samples above.
    let payout = bytes(concat!(
        "4449444c066c06fbca0101c6fcb60204ba89e5c20402a2de94eb060282f3f3910c05d8a38ca80d7d",
        "6c02b3b0dac30368ad86ca8305026e036d7b6e7d6e780100010201010001e807010c4d445831",
        "00000000000000090001e593162d00000000cec2f105"
    ));
    let pull = bytes(concat!(
        "4449444c066c07fbca0101c6fcb60204e185c1940202eaca8a9e0401ba89e5c2040282f3f3910c05d8a38ca80d7d",
        "6c02b3b0dac30368ad86ca8305026e036d7b6e7d6e780100010202010001e8070120",
        "0000000000000000000000000000000000000000000000000000000000000009",
        "0102010100010c4d445831000000000000000901e593162d00000000cec2f105"
    ));
    assert_eq!(CODEC_V1, 1);
    assert_eq!(
        prepare(reserve(), owner(), &tx(2)),
        Some(("icrc1_transfer", payout))
    );
    assert_eq!(
        prepare(reserve(), owner(), &tx(1)),
        Some(("icrc2_transfer_from", pull))
    );
}

#[test]
fn a_prior_fee_survives_a_tariff_change_and_unknown_codecs_cannot_dispatch() {
    for kind in [1, 2] {
        let mut old = tx(kind);
        old.fee = 975;
        let mut current = old;
        current.fee = FEE[old.asset as usize];
        assert_ne!(old.fee, current.fee);
        let first = prepare(reserve(), owner(), &old).unwrap();
        assert_ne!(first, prepare(reserve(), owner(), &current).unwrap());
        old.attempts += 1;
        old.last_send += 1;
        let second = prepare(reserve(), owner(), &old).unwrap();
        assert_eq!(first, second);
        let fee = match kind {
            1 => decode::<TransferFromArgs>(&second.1).unwrap().fee,
            _ => decode::<TransferArg>(&second.1).unwrap().fee,
        };
        assert_eq!(fee, Some(975));
        for codec in [0, 2, u8::MAX] {
            old.codec = codec;
            assert!(prepare(reserve(), owner(), &old).is_none());
        }
    }
}

#[test]
fn retries_are_byte_identical_and_do_not_substitute_destinations() {
    for kind in [1, 2] {
        let mut t = tx(kind);
        let first = prepare(reserve(), owner(), &t).unwrap();
        t.attempts += 1;
        t.status = 4;
        assert_eq!(prepare(reserve(), owner(), &t).unwrap(), first);
        t.created += 1;
        assert_ne!(prepare(reserve(), owner(), &t).unwrap(), first);
        t.key = 0;
        assert!(prepare(reserve(), owner(), &t).is_none());
    }
    let mut t = tx(2);
    t.destination = Principal::from_slice(&[3, 1]);
    assert!(prepare(reserve(), owner(), &t).is_none());
    t.kind = 1;
    assert!(prepare(reserve(), owner(), &t).is_none());
    assert!(prepare(reserve(), reserve(), &tx(1)).is_none());
    assert!(prepare(reserve(), Principal::anonymous(), &tx(1)).is_none());
    assert!(prepare(reserve(), owner(), &tx(3)).is_none());
    assert_ne!(spender(42), spender(43));
    assert_ne!(memo(42), memo(43));
    assert_eq!(memo(u64::MAX), [b"MDX1".as_slice(), &[255; 8]].concat());
}

#[test]
fn extra_reply_values_missing_data_and_out_of_budget_replies_are_uncertain() {
    let extra = encode_args((Ok::<u128, TransferError>(0), 42u8)).unwrap();
    assert_eq!(classify(2, decode(&extra)), Outcome::Unknown);
    assert!(decode::<Option<Account>>(&encode_args(()).unwrap()).is_none());
    let mut frame = encode_one(Ok::<u128, TransferError>(0)).unwrap();
    assert_eq!(classify(2, decode(&frame)), Outcome::Paid(0));
    frame.push(0);
    assert_eq!(classify(2, decode(&frame)), Outcome::Unknown);
    frame.truncate(5);
    assert_eq!(classify(2, decode(&frame)), Outcome::Unknown);
    assert_eq!(
        classify(1, decode(&vec![0; MAX_REPLY + 1])),
        Outcome::Unknown
    );
    let huge = encode_one(candid::Nat::from(u128::MAX) + 1u8).unwrap();
    assert_eq!(decode::<u128>(&huge), None);
    let max = encode_one(candid::Nat::from(u128::MAX)).unwrap();
    assert_eq!(decode::<u128>(&max), Some(u128::MAX));
}

#[test]
fn paid_block_zero_and_refusal_decode_from_the_fixture_ledger_schema() {
    // Independent didc encodings of TransferResult and TransferFromResult.
    let duplicate = bytes(concat!(
        "4449444c086b02bc8a017dc5fed201016b08d1c4987c02c291ecb9027f94c1c7890403eb82a8970404",
        "a1c3ebfd0705f087e6db090693e5bec80c7feb9cdbd50f076c02c7ebc4d00971c498b1b50d7d6c019b",
        "b3bea60a7d6c018bbdf29b017d6c01bf9bb7f00d7d6c01a3bb918c0a786c019cbab69c027d0100010300"
    ));
    assert_eq!(classify(2, decode(&duplicate)), Outcome::Paid(0));
    let insufficient = bytes(concat!(
        "4449444c096b02bc8a017dc5fed201016b09d1c4987c02c291ecb9027fb5da9aa3030394c1c7890404eb82a8970405",
        "a1c3ebfd0706f087e6db090793e5bec80c7feb9cdbd50f086c02c7ebc4d00971c498b1b50d7d6c01d8bbb2840c7d",
        "6c019bb3bea60a7d6c018bbdf29b017d6c01bf9bb7f00d7d6c01a3bb918c0a786c019cbab69c027d0100010205"
    ));
    assert_eq!(classify(1, decode(&insufficient)), Outcome::Refused);
    assert_eq!(classify(2, decode(&insufficient)), Outcome::Unknown);
}

#[test]
fn never_truncate_block_heights_or_treat_transport_as_a_refusal() {
    use TransferError::*;
    let too_large = u128::from(u64::MAX) + 1;
    assert_eq!(classify(1, Some(Ok(too_large))), Outcome::Unknown);
    assert_eq!(
        classify(
            1,
            Some(Err(Duplicate {
                duplicate_of: too_large
            }))
        ),
        Outcome::Unknown
    );
    assert_eq!(classify(1, None), Outcome::Unknown);
    assert_eq!(
        classify(1, Some(Err(TemporarilyUnavailable))),
        Outcome::Unknown
    );
    assert_eq!(
        classify(
            2,
            Some(Err(GenericError {
                error_code: 4,
                message: String::new()
            }))
        ),
        Outcome::Unknown
    );
    assert_eq!(
        classify(1, Some(Err(InsufficientFunds { balance: 0 }))),
        Outcome::Refused
    );
    assert_eq!(
        classify(2, Some(Err(InsufficientFunds { balance: 0 }))),
        Outcome::Deficit
    );
    for e in [
        BadFee { expected_fee: 1 },
        BadBurn { min_burn_amount: 1 },
        TooOld,
        CreatedInFuture { ledger_time: 1 },
    ] {
        assert_eq!(classify(2, Some(Err(e))), Outcome::Refused);
    }
}

#[test]
fn reject_incomplete_or_unexpected_standard_profiles() {
    let entry = |name: &str| Standard {
        name: name.to_string(),
        url: String::new(),
    };
    let mut standards = vec![entry("ICRC-1"), entry("ICRC-2"), entry("ICRC-30")];
    assert!(!supports(&standards));
    standards.push(entry("ICRC-3"));
    assert!(supports(&standards));
    standards.extend((0..64).map(|_| entry("OTHER")));
    assert!(!supports(&standards));
}
