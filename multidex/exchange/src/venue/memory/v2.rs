//! Keep the exact v1 atom and ticket representation. The new absolute
//! deadline index is derived during conversion, without consulting the clock.
use super::v1;
use cdk_rsx_engine_nyxus::NyxusData;
use cdk_rsx_store::{Detached, Result, Scope, Upgrade};

#[repr(C)]
#[derive(NyxusData)]
pub(crate) struct Data {
    pub(in crate::venue) economy: v1::Data,
    pub(in crate::venue) hard_deadline: u64,
    // At permanent ticket id minus one. Zero is an ordinary placement.
    pub(in crate::venue) replaced_key: [u64; 128],
}

#[cdk_rsx_store::memory(
    owner = crate::venue,
    sources = [include_str!("../../state.rs"), include_str!("../../spot.rs"),
               include_str!("../../spot/query/deadlines.rs")]
)]
pub(crate) struct Memory;

pub(crate) fn create<'s>(scope: &Scope<'s>) -> Result<Detached<'s, Memory>> {
    scope.create(
        &KEY,
        Data {
            economy: v1::Data::default(),
            hard_deadline: 0,
            replaced_key: [0; 128],
        },
    )
}

pub(crate) fn migrate<'s>(
    u: &Upgrade<'s>,
    source: Detached<'s, v1::Memory>,
) -> Result<Detached<'s, Memory>> {
    u.convert(
        source,
        &v1::KEY,
        &KEY,
        |_, economy| {
            let hard_deadline = economy.books.hard_deadline();
            Ok(Data {
                economy,
                hard_deadline,
                replaced_key: [0; 128],
            })
        },
        |_, _, _| Ok(()),
    )
}
