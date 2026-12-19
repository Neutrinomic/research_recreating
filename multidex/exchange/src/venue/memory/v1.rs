pub(crate) use crate::state::Data;

#[cdk_rsx_store::memory(
    owner = crate::venue,
    sources = [include_str!("../../state.rs"), include_str!("../../spot.rs")]
)]
pub(crate) struct Memory;
