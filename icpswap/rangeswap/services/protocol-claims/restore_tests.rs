// Appended only to book::upgrade::rebuild in a private native test copy.
#[cfg(test)]
mod restore_tests {
    use super::*;
    use crate::book::Account;
    use cdk_rsx::Principal;

    const FIRST: u64 = 9;
    const SECOND: u64 = FIRST + 604_800_000_000_000;

    fn id(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }

    fn setup() -> Data {
        let mut d = Data::empty();
        d.ledgers = [id(1), id(2)];
        d.fees = [2, 3];
        d.policy.activation.creation = 17;
        d.policy.receiver = id(3);
        d.epoch = 1;
        d.save_account(Account::empty(id(3)));
        d
    }

    // Independent C14 facts at the restore boundary. Two earlier collections
    // have already credited the receiver. Another pair of fees is still due.
    fn retained() -> Data {
        let mut d = setup();
        d.inventory = [989, 1988];
        d.accounts[0].available = [11, 12];
        d.policy.last_collection = SECOND;
        d.portfolio.protocol = [2, 3];
        d
    }

    fn reconstructed() -> Data {
        let mut d = setup();
        d.inventory = [1000, 2000];
        for (now, amounts) in [(FIRST, [11, 7]), (SECOND, [0, 5])] {
            d.portfolio.protocol = amounts;
            let action = Action::Collect {
                receiver: id(3),
                now,
            };
            let change = decide(&d, &action).expect("accepted historical collection");
            apply(&mut d, change);
        }
        d.portfolio.protocol = [2, 3];
        d
    }

    fn stats(height: u64) -> Stats {
        Stats {
            chain: PoolChain::ID,
            recorded: true,
            first_index: 0,
            local_records: height,
            local_bytes: 64 * height,
            next_index: height,
            phash: (height > 0).then_some([42; 32]),
        }
    }

    #[test]
    fn validate_checks_tip_and_requires_a_fresh_projection() {
        let mut d = Data::empty();
        validate(&d, &stats(0)).unwrap();
        let tip = stats(INLINE_RECORDS);
        validate(&d, &tip).unwrap();
        validate(&d, &stats(INLINE_RECORDS + 1)).unwrap();
        validate(
            &d,
            &Stats {
                first_index: 1,
                local_records: INLINE_RECORDS - 1,
                ..tip.clone()
            },
        )
        .unwrap();
        for bad in [
            Stats {
                recorded: false,
                ..tip.clone()
            },
            Stats {
                chain: 1,
                ..tip.clone()
            },
            Stats {
                first_index: 1,
                ..tip.clone()
            },
            Stats {
                first_index: u64::MAX,
                local_records: 1,
                ..stats(0)
            },
            Stats {
                phash: None,
                ..tip.clone()
            },
            Stats {
                phash: tip.phash,
                ..stats(0)
            },
            stats(renewal::PHYSICAL_RECORDS + 1),
        ] {
            assert!(matches!(validate(&d, &bad), Err(WrongContract)));
        }
        d.count = 1;
        assert!(matches!(validate(&d, &stats(0)), Err(WrongContract)));
        d.count = 0;
        d.transactions_height = tip.next_index + 1;
        assert!(matches!(validate(&d, &tip), Err(WrongContract)));
        d.transactions_height = tip.next_index;
        validate(&d, &tip).unwrap();
        d.unindexed_records = 1;
        assert!(matches!(validate(&d, &tip), Err(WrongContract)));
        d.unindexed_records = 0;
        d.prior_last_ns = FIRST;
        assert!(matches!(validate(&d, &tip), Err(WrongContract)));
        assert!(matches!(
            validate(&reconstructed(), &tip),
            Err(WrongContract)
        ));
    }

    #[test]
    fn publish_restores_only_the_two_claims_without_crediting_twice() {
        let mut d = retained();
        validate(&d, &stats(20)).unwrap();
        let account = d.accounts[0];
        publish(&mut d, reconstructed()).unwrap();
        assert_eq!(d.claims.len(), 2);
        for (seq, expected) in [(1, (FIRST, 11, 7)), (2, (SECOND, 0, 5))] {
            let row = d.claims[&seq];
            assert_eq!((row.timestamp_ns, row.amount0, row.amount1), expected);
        }
        assert_eq!(d.accounts[0], account);
        assert_eq!(d.inventory, [989, 1988]);
        assert_eq!(d.portfolio.protocol, [2, 3]);
        assert_eq!(d.policy.last_collection, SECOND);
        assert_eq!((d.count, d.accounts.len(), d.pending.len()), (0, 1, 0));
        assert_eq!((d.unindexed_records, d.prior_last_ns), (0, 0));
        assert!(matches!(validate(&d, &stats(20)), Err(WrongContract)));
    }

    #[test]
    fn publish_rejects_mismatched_facts_before_installing_any_claims() {
        fn reject(change: impl FnOnce(&mut Data, &mut Data)) {
            let (mut d, mut replay) = (retained(), reconstructed());
            change(&mut d, &mut replay);
            let account = d.accounts[0];
            let inventory = d.inventory;
            assert!(matches!(publish(&mut d, replay), Err(WrongContract)));
            assert!(d.claims.is_empty());
            assert_eq!(d.accounts[0], account);
            assert_eq!(d.inventory, inventory);
        }

        reject(|d, _| d.inventory[1] += 1);
        reject(|d, _| d.ledgers.swap(0, 1));
        reject(|d, _| d.fees.swap(0, 1));
        reject(|d, _| d.count += 1);
        reject(|d, _| d.portfolio.protocol.swap(0, 1));
        reject(|d, _| d.policy.activation.creation += 1);
        reject(|d, _| d.policy.receiver = id(4));
        reject(|d, _| d.policy.last_collection -= 1);
        // The per-token sums still balance if one atom of free credit is
        // silently moved into reserve. The full receiver record must match.
        reject(|d, _| {
            d.accounts[0].available[0] -= 1;
            d.accounts[0].reserved[0] += 1;
        });
        reject(|d, _| d.accounts[0].exits[1] += 1);
        reject(|d, _| d.accounts[0].pending_funding += 1);
        reject(|d, _| d.accounts[0].high = u64::MAX);
        reject(|d, _| {
            assert!(d.owners.remove(&id(3)).is_some());
        });
        reject(|_, replay| replay.claims = Default::default());
        reject(|d, replay| {
            d.policy.last_collection = 0;
            replay.policy.last_collection = 0;
        });
    }
}
