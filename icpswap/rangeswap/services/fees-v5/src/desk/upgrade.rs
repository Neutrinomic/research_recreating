// The old and new roots that include a journal share its unchanged owner.
// Only the desk interprets old command slots or converts its own data.
use super::{memory::v1 as Old, *};
use cdk_rsx_store::{Error, Upgrade};

pub(crate) fn convert<'s>(
    upgrade: &Upgrade<'s>,
    previous: Detached<'s, Old::Memory>,
) -> Result<Detached<'s, Mem::Memory>> {
    upgrade.convert(
        previous,
        &Old::KEY,
        &Mem::KEY,
        |_, data| retain(data),
        |_, (), ()| Ok(()),
    )
}

fn retain(old: Old::Data) -> Result<Data> {
    let count = usize::from(old.state.count);
    let valid = |c: &Command| usize::from(c.route) < count && c.side <= 1;
    if count > Old::MAX
        || usize::from(old.state.cursor) > 2 * count
        || (old.state.active.id != 0 && !valid(&old.state.active))
    {
        return Err(Error::WrongContract);
    }
    let completed = old.state.completed;
    let prior_floor = completed.saturating_sub(Old::CAP as u64);
    let mut data = Data {
        state: old.state,
        at_end: false,
        prior_floor,
        routes: [Route::default(); MAX],
        log: [Command::default(); CAP],
    };
    data.routes[..Old::MAX].copy_from_slice(&old.routes);
    // Counter i stores command i+1. Re-index by its original absolute ID,
    // including the oldest retained receipt when either ring has wrapped.
    for i in prior_floor..completed {
        let c = old.log[(i % Old::CAP as u64) as usize];
        if c.id != i + 1 || !valid(&c) {
            return Err(Error::WrongContract);
        }
        data.log[(i % CAP as u64) as usize] = c;
    }
    Ok(data)
}

#[cfg(test)]
pub(crate) fn old_desk<'s>(
    scope: &Scope<'s>,
    state: State,
    route: impl FnMut(usize) -> Route,
    receipt: impl Fn(u64) -> Command,
) -> Result<Detached<'s, Old::Memory>> {
    let mut data = Old::Data {
        state,
        routes: std::array::from_fn(route),
        log: [Command::default(); Old::CAP],
    };
    for i in state.completed.saturating_sub(Old::CAP as u64)..state.completed {
        data.log[(i % Old::CAP as u64) as usize] = receipt(i + 1);
    }
    scope.create(&Old::KEY, data)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn original() -> Old::Data {
        Old::Data {
            state: State {
                count: 32,
                completed: 1,
                ..Default::default()
            },
            routes: [Route::default(); Old::MAX],
            log: [Command {
                id: 1,
                ..Default::default()
            }; Old::CAP],
        }
    }

    #[test]
    fn reject_invalid_legacy_route_cursor_and_missing_receipt() {
        let mut old = original();
        old.state.count = 33;
        assert!(matches!(retain(old), Err(Error::WrongContract)));
        let mut old = original();
        old.state.cursor = 65;
        assert!(matches!(retain(old), Err(Error::WrongContract)));
        let mut old = original();
        old.state.active = Command {
            id: 2,
            route: 32,
            ..Default::default()
        };
        assert!(matches!(retain(old), Err(Error::WrongContract)));
        let mut old = original();
        old.log[0].id = 0;
        assert!(matches!(retain(old), Err(Error::WrongContract)));
    }

    #[test]
    fn bounded_inline_owner_size() {
        let bytes = std::mem::size_of::<Data>();
        println!(
            "desk bytes {bytes}, command bytes {}",
            std::mem::size_of::<Command>()
        );
        assert!(bytes < 192 * 1024);
    }
}
