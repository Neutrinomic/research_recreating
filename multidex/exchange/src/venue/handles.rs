//! Resolve a permanent order ID once, in the same IC execution as the
//! original cancellation. Missing or finished orders never drive maintenance.
use super::{Action, Mem, Principal};
use crate::root;
use cdk_rsx::api;

impl Mem::Data {
    pub(super) fn released_key(&self, who: Principal, id: u64) -> Result<Option<u64>, u8> {
        if id == 0 {
            return Err(5);
        }
        let owner = self.economy.seat(who).ok_or(8u8)?;
        self.archive.resolve_limit(&self.economy, owner, id, |key| {
            let Some(row) = self.stages.get(&(owner, key)) else {
                return Err(8);
            };
            if row.status & !super::stall::EXTENDED != super::LIMIT_RELEASED {
                return Err(8);
            }
            if row.owner != owner
                || row.key != key
                || self.stage_keys.get(&(owner, row.ordinal)) != Some(&key)
            {
                return Err(251);
            }
            Ok(row.into())
        })
    }
}

/// A public ID identifies a released staged limit only. The key and watermark
/// APIs have separate namespaces. Never try those on an ID lookup failure.
#[cdk_rsx::update]
fn cancel_released(order_id: u64) -> u8 {
    let who = api::msg_caller();
    if !crate::allowed(who) {
        return 1;
    }
    let target = root::read(|app| {
        let v = app.venue();
        let data = v.memory.read()?;
        Ok(data.released_key(who, order_id))
    });
    let key = match target {
        Err(code) => return code,
        Ok(None) => return 0,
        Ok(Some(key)) => key,
    };
    // No await or external call between the lookup and dispatch. Rechain
    // retains exactly the same bytes as cancellation by the original key.
    crate::request(Action::new(who, 31, key))
}
