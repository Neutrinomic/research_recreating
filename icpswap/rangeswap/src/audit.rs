//! Pool custody history is private. The identity read hook discloses the
//! original action, so authenticate on every page, even after role changes.
#[cfg(target_family = "wasm")]
use cdk_rsx_rechain::{Chain, ReadContext, TransactionRange};
use cdk_rsx_rechain::{GetBlocksResult, LibraryError, wire};

#[cfg(target_family = "wasm")]
pub(super) fn authenticated_controller() -> Result<(), String> {
    if cdk_rsx::api::msg_caller() == cdk_rsx::Principal::anonymous() {
        return Err("authenticated controller required".into());
    }
    cdk_rsx::guards::controller()
}

#[derive(cdk_rsx::WireType, serde::Serialize, serde::Deserialize)]
enum HistoryError {
    InvalidPageSize,
    History(LibraryError),
}

#[cdk_rsx::query(guard = authenticated_controller)]
fn history_page(start: u64, size: u8) -> Result<GetBlocksResult, HistoryError> {
    if !(1..=8).contains(&size) {
        return Err(HistoryError::InvalidPageSize);
    }
    let range = TransactionRange {
        start,
        length: u64::from(size),
    };
    crate::root::read(|app| {
        Ok(app
            .history()
            .get_blocks(super::PoolChain::ID, &[range], &ReadContext::from_system())?
            .map_err(HistoryError::History))
    })
}

#[cdk_rsx::query(guard = authenticated_controller)]
fn certified_tip() -> Result<Option<wire::DataCertificate>, wire::ChainError> {
    cdk_rsx_rechain::ic::get_tip_certificate(Some(super::PoolChain::ID))
}

#[cfg(test)]
mod tests {
    use crate::book::*;
    use cdk_rsx_rechain::{Chain, RecordContract, block};
    use std::{env, fs, path::Path};

    // Replay only the deterministic projection. In particular, never call a
    // thunk, start Takt, dispatch an IC message or interpret an unknown tag.
    fn reduce(d: &mut Data, bytes: &[u8], index: u64) -> std::result::Result<(), &'static str> {
        let action: Action = block::decode(bytes).map_err(|_| "unknown action")?;
        if block::encode(&action).map_err(|_| "encoding")? != bytes {
            return Err("unsupported action fields");
        }
        if matches!(action, Action::Continued { records, .. } | Action::Expanded {records,..} if records != index)
        {
            return Err("continued height");
        }
        let change = decide(d, &action).map_err(|_| "refused action")?;
        apply(d, change);
        Ok(())
    }

    #[test]
    fn replay_fails_closed() {
        let mut d = Data::empty();
        assert_eq!(reduce(&mut d, &[255, 1, 0], 0), Err("unknown action"));
        let setup = block::encode(&Action::Configure {
            ledgers: [
                Principal::from_slice(&[1, 1]),
                Principal::from_slice(&[2, 1]),
            ],
            fees: [2, 3],
        })
        .unwrap();
        reduce(&mut d, &setup, 0).unwrap();
        assert_eq!(reduce(&mut d, &setup, 0), Err("refused action"));
        assert_eq!(d.count, 0);
    }

    // Private, ephemeral exchange format with test/audit.mjs. JS obtains the
    // trusted source and certified hash from the local PocketIC runner. Do not
    // treat a file supplied by someone else as a certificate.
    fn take<'a>(input: &mut &'a [u8]) -> &'a [u8] {
        let len = u32::from_le_bytes(input[..4].try_into().unwrap()) as usize;
        assert!((1..=32768).contains(&len));
        let (value, rest) = input[4..].split_at(len);
        *input = rest;
        value
    }

    fn replay(path: &Path) {
        let bytes = fs::read(path).unwrap();
        let mut input = &bytes[..];
        let source = Principal::from_slice(take(&mut input));
        let tip: [u8; 32] = take(&mut input).try_into().unwrap();
        let owner = Principal::from_slice(take(&mut input));
        let m: crate::Metadata = block::decode(take(&mut input)).unwrap();
        let b: crate::Balance = block::decode(take(&mut input)).unwrap();
        let s: crate::Status = block::decode(take(&mut input)).unwrap();
        assert!((1..=131072).contains(&m.records));
        let mut d = Data::empty();
        let mut parent = None;
        for i in 0..m.records {
            let frame = take(&mut input);
            let record: block::ReadBlock = block::decode(frame).unwrap();
            assert!(block::encode(&record).unwrap() == frame);
            let original = record.into_original().expect("verified original");
            let c = &original.header.context;
            assert_eq!(c.source, source);
            assert_eq!(c.genesis, [0x51; 32]);
            assert_eq!(c.chain, PoolChain::ID);
            assert_eq!(c.contract, RecordContract::IDENTITY);
            assert_eq!(c.index, i);
            assert_eq!(c.phash, parent);
            assert!(original.header.read_policy.is_empty());
            assert!(original.payload.len() <= 2048);
            parent = Some(original.hash());
            reduce(&mut d, &original.payload, i).expect("replay refused");
        }
        assert!(input.is_empty());
        assert_eq!(parent, Some(tip));
        assert_eq!(d.ledgers, [m.ledger0, m.ledger1]);
        assert_eq!(d.fees, [m.fee0, m.fee1]);
        assert_eq!(d.inventory, [m.inventory0, m.inventory1]);
        assert_eq!(d.mode, m.mode);
        assert_eq!(d.market.tick, m.tick);
        assert_eq!(d.market.sqrt.as_slice(), m.sqrt);
        assert_eq!(d.market.growth0.as_slice(), m.growth0);
        assert_eq!(d.market.growth1.as_slice(), m.growth1);

        let user = d.user(owner).unwrap();
        let account = d.accounts[user];
        assert_eq!(account.owner, owner);
        assert_eq!(account.available, [b.available0, b.available1]);
        assert_eq!(account.reserved, [b.reserved0, b.reserved1]);
        assert_eq!(account.high, b.high);
        assert_eq!(account.pending_funding, 0);
        assert_eq!(d.count, 1);
        let slot = d.find(owner, s.id).unwrap();
        let r = d.rows[&slot];
        assert_eq!(usize::from(r.user), user);
        assert_eq!(r.terms.id, s.id);
        assert_eq!(r.terms.route, s.route);
        assert_eq!(r.terms.zero_for_one, s.zero_for_one);
        assert_eq!(r.terms.amount, s.requested);
        assert_eq!(r.terms.minimum, s.minimum);
        assert_eq!(r.terms.partial, s.partial);
        assert_eq!(r.terms.expires, s.expires);
        assert!(!r.terms.custom && s.subaccount.is_empty());
        assert_eq!(r.decision, s.decision);
        assert_eq!(
            (r.used, r.gross, r.fee, r.tick),
            (s.used, s.gross, s.fee, s.tick)
        );
        assert_eq!(r.settled(), s.settled);
        let mut receipts = 0;
        for (i, observed) in [s.funding, s.output, s.refund].iter().enumerate() {
            let p = r.legs[i];
            // Takt overlays the blocked marker 3 on an outstanding Send.
            // That marker is not a new local financial state.
            let expected = if observed.state == 3 {
                SENT
            } else {
                observed.state
            };
            assert_eq!(p.state, expected);
            assert_eq!(p.gross, observed.gross);
            assert_eq!(p.fee, observed.fee);
            assert_eq!(p.assigned.then_some(p.execution), observed.execution);
            assert_eq!((p.state == PAID).then_some(p.block), observed.block);
            if let Some(block) = observed.block {
                let key = index::key(r.asset(i) as u16, block);
                assert_eq!(d.receipts.get(&key), Some(&slot));
                receipts += 1;
            }
        }
        assert_eq!(d.receipts.len(), receipts);
        eprintln!(
            "Verified {} records, {} receipts, settled {}",
            m.records, receipts, s.settled
        );
    }

    #[test]
    #[ignore = "requires the local certified PocketIC rehearsal from tools/audit/check.py"]
    fn replay_verified_history() {
        let dir = env::var_os("RANGESWAP_AUDIT_DIR").expect("local rehearsal directory");
        for prefix in ["held.bin", "paid.bin", "restored.bin"] {
            replay(&Path::new(&dir).join(prefix));
        }
    }
}
