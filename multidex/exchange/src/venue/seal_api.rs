//! An order and a closure share one owner-scoped key. Inspect all other
//! uses of that key before interpreting a missing ticket as available.
use super::{Action, Data, Mem, seal};

pub(crate) enum Decision<T> {
    Vacant,
    Sealed,
    Placed(T),
    Refused(u8),
}

impl<A: cdk_rsx_store::Access> super::View<'_, A> {
    /// Read one committed prefix. A closure retains its own revision,
    /// whereas an order reports its current projection, including later fills.
    pub(crate) fn order_decision<T>(
        &self,
        a: &Action,
        closing: bool,
        ticket: impl FnOnce(&Data, &Mem::Archive, &[u64; 128], u8, u64) -> Result<Option<T>, u8>,
    ) -> super::Result<(u64, Decision<T>)> {
        let data = self.memory.read()?;
        let d = &data.economy;
        let seat = d.seat(a.who);
        // Match account_snapshot: unseated callers cannot observe the
        // private revision even when the supplied terms are malformed.
        let revision = seat.map_or(0, |_| d.revision);
        if let Some(owner) = seat {
            let key = (owner, a.key);
            if data.replacements.contains_key(&key)
                || data.stage_replacements.contains_key(&key)
                || data.pool_keys.contains_key(&key)
                || d.transfer(a.who, a.key).is_some()
                || self.retired(a.who, a.key).is_some()
                || data.stages.contains_key(&key)
                || data.direct.contains_key(&key)
                || data.partial.contains_key(&key)
            {
                return Ok((revision, Decision::Refused(10)));
            }
            let existing = ticket(
                d,
                &data.archive,
                &data.replaced_key,
                owner,
                self.due(a.when)?,
            );
            let decision = match (data.seals.get(&key), existing) {
                (Some(_), Ok(Some(_)) | Err(_)) => Decision::Refused(251),
                (Some(s), Ok(None)) if s.revision == 0 || s.revision > revision => {
                    Decision::Refused(251)
                }
                (Some(s), Ok(None)) if seal::matches(s, a) => {
                    return Ok((s.revision, Decision::Sealed));
                }
                (Some(_), Ok(None)) => Decision::Refused(10),
                (None, Err(code)) => Decision::Refused(code),
                (None, Ok(Some(row))) => Decision::Placed(row),
                (None, Ok(None)) => Decision::Vacant,
            };
            if !matches!(decision, Decision::Vacant) {
                return Ok((revision, decision));
            }
        }
        // Validate new terms only after resolving an existing identity. A
        // change to a market with a different scale is still a key conflict.
        let decision = match seal::validate(d, a) {
            Err(code) => Decision::Refused(code),
            Ok(()) if closing && seat.is_none() => Decision::Refused(8),
            Ok(()) => Decision::Vacant,
        };
        Ok((revision, decision))
    }
}
