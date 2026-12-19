//! Private reserve controls. The venue binds the ticket asset and payout
//! marker before submitting one action to both owners through Rechain.
pub mod memory;

use crate::{Action, engine::REPLAY, state::ASSETS};
use cdk_rsx_store::{
    Access, Error, Result, Scope,
    reducer::{self, Commit},
};
use memory::current as Mem;
use std::result::Result as Decision;

#[cdk_rsx::service(memory = Mem, view = View)]
pub(crate) struct Reserve;

impl<A: Access> View<'_, A> {
    pub(crate) fn frozen(&self) -> Result<[bool; ASSETS]> {
        Ok(self.memory.read()?.frozen)
    }

    pub(crate) fn movement(&self, k: usize) -> Result<u64> {
        self.memory
            .read()?
            .movement
            .get(k)
            .copied()
            .ok_or(Error::WrongContract)
    }
}

#[derive(Debug)]
struct Change {
    asset: usize,
    frozen: bool,
    movement: u64,
}

fn decide(d: &Mem::Data, a: &Action) -> Decision<Option<Change>, u8> {
    match a.op {
        2 if a.side == 0 && d.frozen.contains(&true) => return Err(18),
        1 | 3..=9 | 15..=17 | 19 | 21 | 22 => (),
        // Trading and intermediate scan pages cannot invalidate a balance read.
        _ => return Ok(None),
    }
    let asset = usize::from(a.asset);
    let frozen = *d.frozen.get(asset).ok_or(2u8)?;
    let frozen = match a.op {
        4 if frozen => return Err(18),
        5 if frozen && a.price == 2 => return Err(18),
        7 | 8 if a.price == 1 => true,
        19 if frozen => return Err(REPLAY),
        19 => true,
        22 if !frozen => return Err(REPLAY),
        22 => false,
        _ => frozen,
    };
    Ok(Some(Change {
        asset,
        frozen,
        movement: d.movement[asset].checked_add(1).ok_or(251u8)?,
    }))
}

fn apply(d: &mut Mem::Data, change: Option<Change>) {
    if let Some(next) = change {
        d.frozen[next.asset] = next.frozen;
        d.movement[next.asset] = next.movement;
    }
}

// Only root conversion calls this on a newly attached owner, before serving
// requests. The verified v1 history supplies the flags. No old balance read
// survives the upgrade, so the new per-asset counters start at zero.
fn legacy(d: &Mem::Data, frozen: &[bool; ASSETS]) -> Result<[bool; ASSETS]> {
    if d.frozen.contains(&true) || d.movement != [0; ASSETS] {
        return Err(Error::Conversion);
    }
    Ok(*frozen)
}

impl View<'_, Scope<'_>> {
    pub(crate) fn reducer(self) -> impl Commit<Action, Error = u8> {
        reducer::pure(self.memory, decide, apply)
    }

    pub(crate) fn restore_legacy(&self, frozen: [bool; ASSETS]) -> Result<()> {
        let init = reducer::pure(self.memory, legacy, |d, flags| d.frozen = flags);
        reducer::dispatch(&frozen, &init)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cdk_rsx::Principal;

    fn action(op: u8, asset: u8, price: u128) -> Action {
        Action {
            asset,
            price,
            ..Action::new(Principal::from_slice(&[42, 1]), op, 1)
        }
    }

    fn step(d: &mut Mem::Data, a: Action) -> Decision<(), u8> {
        let plan = decide(d, &a)?;
        apply(d, plan);
        Ok(())
    }

    #[test]
    fn deficits_block_only_payouts_on_that_asset_until_explicit_repair() {
        for reply in [7, 8] {
            let mut d = Mem::Data::default();
            step(&mut d, action(reply, 1, 1)).unwrap();
            assert!(d.frozen[1]);
            for a in [action(4, 1, 0), action(5, 1, 2), action(2, 0, 0)] {
                assert_eq!(step(&mut d, a), Err(18));
            }
            assert_eq!(step(&mut d, action(19, 1, 0)), Err(REPLAY));
            assert_eq!(d.movement[1], 1);
            for a in [
                action(4, 0, 0),
                action(5, 0, 2),
                action(5, 1, 0),
                action(15, 1, 0),
                action(6, 1, 0),
                action(21, 1, 0),
            ] {
                step(&mut d, a).unwrap();
            }
            assert!(d.frozen[1]);
            step(&mut d, action(19, 0, 0)).unwrap();
            step(&mut d, action(22, 1, 0)).unwrap();
            assert!(!d.frozen[1] && d.frozen[0]);
            assert_eq!(step(&mut d, action(22, 1, 0)), Err(REPLAY));
            assert_eq!(step(&mut d, action(2, 0, 0)), Err(18));
            step(&mut d, action(22, 0, 0)).unwrap();
            step(&mut d, action(2, 0, 0)).unwrap();
        }
    }

    #[test]
    fn movement_is_local_and_changes_only_on_commit() {
        let mut d = Mem::Data::default();
        for op in 1..=22 {
            let prior = d.movement;
            let plan = decide(&d, &action(op, 3, 0)).unwrap();
            assert_eq!(d.movement, prior);
            apply(&mut d, plan);
            let mut expected = prior;
            if [1, 3, 4, 5, 6, 7, 8, 9, 15, 16, 17, 19, 21, 22].contains(&op) {
                expected[3] += 1;
            }
            assert_eq!(d.movement, expected, "op {op}");
            assert_eq!(d.frozen[3], (19..22).contains(&op));
        }
        d.movement[0] = u64::MAX;
        assert_eq!(step(&mut d, action(19, 0, 0)), Err(251));
        assert!(!d.frozen[0]);
    }

    #[test]
    fn conversion_restores_latches_without_inventing_a_movement() {
        let mut d = Mem::Data::default();
        let mut flags = [false; ASSETS];
        flags[2] = true;
        d.frozen = legacy(&d, &flags).unwrap();
        assert_eq!(d.movement, [0; ASSETS]);
        assert_eq!(step(&mut d, action(5, 2, 2)), Err(18));
        assert_eq!(legacy(&d, &[false; ASSETS]), Err(Error::Conversion));
        step(&mut d, action(22, 2, 0)).unwrap();
        assert_eq!(legacy(&d, &flags), Err(Error::Conversion));
    }
}
