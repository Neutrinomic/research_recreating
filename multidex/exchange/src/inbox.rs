//! Read-only projection of the caller's active-table receipts. A retry hint
//! grants no authority. The update checks the caller, queue and send again.
use crate::{
    Receipt, allowed, recovery, root,
    runtime::{self, Posting},
    state::{ASSETS, Data},
};
use cdk_rsx::{Principal, api};

#[cdk_rsx::dto]
pub struct InboxItem {
    pub receipt: Receipt,
    pub next: u64,
    pub tip: u64,
    /// Recovery can start strictly after this time in ns. Zero if not pending.
    pub cutoff: u64,
    /// 0 absent, 1 running, 2 definition changed, 3 retained posting failure.
    pub posting: u8,
    pub retry: bool,
}

pub(crate) fn rows(
    d: &Data,
    who: Principal,
    now: u64,
    enabled: bool,
    frozen: [bool; ASSETS],
) -> Vec<InboxItem> {
    let Some(owner) = d.seat(who) else {
        return vec![];
    };
    d.transfers[..d.moves as usize]
        .iter()
        .rev()
        .filter(|t| t.owner == owner)
        .map(|t| {
            let progress = recovery::cursor(t);
            let cutoff = if matches!(t.status, 2 | 3) {
                t.expires.max(t.created.saturating_add(recovery::DELAY))
            } else {
                0
            };
            let retry = enabled
                && t.status == 3
                && t.attempts == 1
                && (t.created..t.expires).contains(&now)
                && match t.kind {
                    1 => !d.paused,
                    2 => !frozen[t.asset as usize],
                    _ => false,
                };
            InboxItem {
                receipt: (*t).into(),
                next: progress.next,
                tip: progress.tip,
                cutoff,
                posting: 0,
                retry,
            }
        })
        .collect()
}

fn postings(items: &mut [InboxItem], mut lookup: impl FnMut(u64) -> Option<Posting>) {
    // At most MAX_PENDING sends can need Takt across the entire venue.
    for item in items {
        if matches!(item.receipt.status, 2 | 3) {
            item.posting = match lookup(item.receipt.key) {
                None => continue,
                Some(Posting::Running) => 1,
                Some(Posting::DefinitionChanged) => 2,
                Some(Posting::Refused) => 3,
            };
            item.retry = false;
        }
    }
}

pub(crate) fn retry_enabled(who: Principal) -> bool {
    allowed(who) && !cdk_rsx::dispatch::is_paused()
}

// Release the venue view before looking up Takt executions.
pub(crate) fn attach_postings(who: Principal, items: &mut [InboxItem]) {
    postings(items, |key| runtime::queued(who, key).map(|(_, p)| p));
}

#[cdk_rsx::query]
fn transfer_inbox() -> Vec<InboxItem> {
    let who = api::msg_caller();
    let now = api::time();
    let enabled = retry_enabled(who);
    let mut items = root::read(|app| {
        let venue = app.venue();
        venue.inspect(|d| rows(d, who, now, enabled, venue.frozen()))
    });
    attach_postings(who, &mut items);
    items
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::Transfer;

    fn fixture() -> (Box<Data>, Principal) {
        let who = Principal::from_slice(&[42, 1]);
        let mut d = Box::new(Data::default());
        d.count = 2;
        d.user_mut(1).who = who;
        d.user_mut(2).who = Principal::from_slice(&[43, 1]);
        d.moves = 1;
        d.transfers[0] = Transfer {
            owner: 1,
            key: 1,
            kind: 1,
            status: 3,
            attempts: 1,
            created: 10,
            expires: 20,
            ..Default::default()
        };
        (d, who)
    }

    #[test]
    fn only_own_unresolved_rows_consult_takt_and_cursor_is_never_a_receipt_block() {
        let (mut d, who) = fixture();
        let tx = d.transfers[0];
        d.moves = 7;
        d.transfers[1] = Transfer { owner: 2, ..tx };
        d.transfers[2] = Transfer {
            key: 2,
            status: 2,
            block: 8,
            last_send: 13,
            ..tx
        };
        d.transfers[3] = Transfer { key: 3, ..tx };
        d.transfers[4] = Transfer {
            key: 4,
            status: 4,
            block: 17,
            ..tx
        };
        d.transfers[5] = Transfer {
            key: 5,
            status: 1,
            attempts: 0,
            ..tx
        };
        d.transfers[6] = Transfer { key: 6, ..tx };
        let mut entries = rows(&d, who, 15, true, [false; ASSETS]);
        let mut calls = Vec::new();
        postings(&mut entries, |key| {
            calls.push(key);
            match key {
                1 => Some(Posting::Running),
                2 => Some(Posting::DefinitionChanged),
                3 => Some(Posting::Refused),
                6 => None,
                _ => panic!("unexpected lookup"),
            }
        });
        assert_eq!(calls, [6, 3, 2, 1]);
        let projection: Vec<_> = entries
            .iter()
            .map(|r| (r.receipt.key, r.posting, r.retry))
            .collect();
        assert_eq!(
            projection,
            [
                (6, 0, true),
                (5, 0, false),
                (4, 0, false),
                (3, 3, false),
                (2, 2, false),
                (1, 1, false)
            ]
        );
        let posted = &entries[2];
        assert_eq!(
            (posted.receipt.block, posted.next, posted.tip, posted.cutoff),
            (17, 0, 0, 0)
        );
        let scanning = &entries[4];
        assert_eq!(
            (scanning.receipt.block, scanning.next, scanning.tip),
            (0, 8, 13)
        );
        assert_eq!(scanning.cutoff, 10 + recovery::DELAY);
        assert!(rows(&d, Principal::anonymous(), 15, true, [false; ASSETS]).is_empty());
    }

    #[test]
    fn full_table_only_checks_the_callers_unresolved_sends() {
        use crate::state::{MAX_PENDING, MOVES, ORDINARY_MOVES, SEATS};
        let (mut d, who) = fixture();
        d.count = SEATS as u8;
        d.moves = MOVES as u16;
        for (i, t) in d.transfers.iter_mut().enumerate() {
            let tail = i.saturating_sub(ORDINARY_MOVES);
            t.key = i as u64 + 1;
            t.owner = (1 + tail / ASSETS) as u8;
            t.asset = (tail % ASSETS) as u8;
            t.kind = 2;
            t.status = if i < MAX_PENDING { 3 } else { 4 };
            t.attempts = 1;
        }
        let mut entries = rows(&d, who, 15, true, [false; ASSETS]);
        assert_eq!(entries.len(), ORDINARY_MOVES + ASSETS);
        let mut calls = 0;
        postings(&mut entries, |_| {
            calls += 1;
            None
        });
        assert_eq!(calls, MAX_PENDING);
    }

    #[test]
    fn retry_respects_send_window_pause_and_the_withdrawal_asset_latch() {
        let (mut d, who) = fixture();
        let retry =
            |data: &Data, now, enabled, frozen| rows(data, who, now, enabled, frozen)[0].retry;
        let open = [false; ASSETS];
        assert!(!retry(&d, 9, true, open));
        assert!(retry(&d, 10, true, open));
        assert!(!retry(&d, 20, true, open));
        assert!(!retry(&d, 15, false, open));
        d.paused = true;
        assert!(!retry(&d, 15, true, open));
        d.transfers[0].kind = 2;
        let mut frozen = open;
        frozen[1] = true;
        assert!(retry(&d, 15, true, frozen));
        frozen[0] = true;
        assert!(!retry(&d, 15, true, frozen));
        d.transfers[0].attempts = 2;
        assert!(!retry(&d, 15, true, open));
    }
}
