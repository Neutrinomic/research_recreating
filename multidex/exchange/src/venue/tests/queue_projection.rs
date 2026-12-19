//! Mirror verification/stagedreplace/model/slots.py on the actual Store maps.
//! Only the queue and receipt indexes participate here. The stage_replace
//! tests exercise authorization, funding and replay through all three owners.
use super::*;

#[test]
fn every_queue_length_parent_position_and_successor_outcome_preserves_fifo() {
    const WAITING: u8 = 1;
    const CANCELLED: u8 = 4;
    root::install(()).unwrap();
    setup();
    root::with(|app| {
        let v = app.venue();
        let mut d = v.memory.write()?;
        let mut expected = Vec::new();
        let mut cases = 0;
        let mut sequence = 0;
        let mut fresh = |policy| {
            sequence += 1;
            Mem::Stage {
                owner: 1,
                key: 3 * sequence + 2,
                ordinal: sequence,
                sequence,
                status: policy | WAITING,
                ..Mem::Stage::default()
            }
        };
        for n in 1..=128 {
            let first = fresh(stall::EXTENDED);
            staging::apply(&mut d, vec![first]);
            expected.push(first);
            for position in 0..n {
                for parked in [false, true] {
                    let mut parent = expected.remove(position);
                    parent.status = (parent.status & !WAITING) | CANCELLED;
                    let mut changes = vec![parent];
                    let head = d.stage_head;
                    if parked {
                        let child = fresh(staging::LIMIT_POLICY);
                        changes.push(child);
                        expected.push(child);
                    }
                    staging::apply(&mut d, changes);
                    assert_eq!(d.stages[&(1, parent.key)], parent);
                    assert_eq!(d.stage_keys[&(1, parent.ordinal)], parent.key);
                    assert_eq!(d.stage_head, head + u64::from(parked));
                    assert_eq!(d.stage_totals[0], d.stage_head);
                    assert!(
                        d.active()
                            .iter()
                            .map(|s| s.key)
                            .eq(expected.iter().map(|s| s.key))
                    );
                    assert_eq!(
                        d.waiting_limits as usize,
                        expected.iter().filter(|s| s.limit()).count()
                    );
                    assert!(
                        d.pending[expected.len()..]
                            .iter()
                            .all(|s| *s == Mem::OpenStage::default())
                    );
                    // Restore the length for the next projection with a fresh FOK.
                    if !parked {
                        let other = fresh(0);
                        staging::apply(&mut d, vec![other]);
                        expected.push(other);
                    }
                    cases += 1;
                }
            }
        }
        assert_eq!(cases, 16_512);
        Ok(())
    });
    root::shutdown().unwrap();
}
