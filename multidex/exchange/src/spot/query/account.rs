//! An export starts from one query image. Later pages read only immutable
//! retired receipts, pinned to the same committed Rechain revision. Members
//! can observe the venue-wide revision, including activity by other users,
//! but never another user's order, transfer, fill or balance.
use super::*;
use crate::{
    Receipt, WalletStatus,
    inbox::{self, InboxItem},
    root, wallet_at,
};

const PAGE: u8 = 64;

#[cdk_rsx::dto]
pub struct PrivateMarket {
    pub asset: u8,
    pub orders: Vec<Order>,
    pub fills: Vec<Fill>,
}

#[cdk_rsx::dto]
pub struct AccountSnapshot {
    pub owner: Principal,
    pub revision: u64,
    pub wallet: WalletStatus,
    pub markets: Vec<PrivateMarket>,
    pub inbox: Vec<InboxItem>,
    pub retired: Vec<Receipt>,
    pub has_more: bool,
}

#[cdk_rsx::dto]
pub struct AccountPage {
    pub owner: Principal,
    pub revision: u64,
    pub code: u8,
    pub retired: Vec<Receipt>,
    pub has_more: bool,
}

// Scan each bounded table once. Public price levels and other users' IDs
// are deliberately absent. Use the same deadline mask as the order book.
fn markets(d: &Data, who: Principal, now: u64, due: u64) -> Vec<PrivateMarket> {
    let mut rows: Vec<_> = (1..ASSETS as u8)
        .map(|asset| PrivateMarket {
            asset,
            orders: Vec::new(),
            fills: Vec::new(),
        })
        .collect();
    if let Some(owner) = d.seat(who) {
        for (index, t) in d.books.orders().iter().enumerate() {
            if t.owner == owner {
                rows[t.asset as usize - 1].orders.push(order_row(
                    index,
                    t,
                    effective_status(t, now, due),
                ));
            }
        }
        for (asset, fill) in owned_fills(d, owner, None) {
            rows[asset as usize - 1].fills.push(fill);
        }
    }
    rows
}

fn snapshot_at(owner: Principal, now: u64, enabled: bool) -> AccountSnapshot {
    let mut snapshot = root::read(|app| {
        let v = app.venue();
        let due = v.due(now)?;
        let frozen = v.frozen();
        v.inspect_archive(|d, h| {
            let wallet = wallet_at(d, owner, now);
            let revision = if wallet.member { d.revision } else { 0 };
            let (retired, has_more) = v.page(owner, 0, PAGE);
            let mut books = markets(d, owner, now, due);
            for b in &mut books {
                global_ids(h, &mut b.orders, &mut b.fills);
            }
            AccountSnapshot {
                owner,
                revision,
                wallet: WalletStatus {
                    wallet,
                    frozen: frozen.to_vec(),
                },
                markets: books,
                inbox: inbox::rows(d, owner, now, enabled, frozen),
                retired: retired.into_iter().map(Into::into).collect(),
                has_more,
            }
        })
    });
    // These local workflow hints are sampled in the same query. Clock and
    // Takt state are not protected by a later match of the journal revision.
    inbox::attach_postings(owner, &mut snapshot.inbox);
    snapshot
}

#[cdk_rsx::query]
fn account_snapshot() -> AccountSnapshot {
    let owner = api::msg_caller();
    snapshot_at(owner, api::time(), inbox::retry_enabled(owner))
}

fn continuation(owner: Principal, revision: u64, after: u64) -> AccountPage {
    root::read(|app| {
        let v = app.venue();
        v.inspect(|d| {
            let mut page = AccountPage {
                owner,
                revision: 0,
                code: 2,
                retired: Vec::new(),
                has_more: false,
            };
            if d.seat(owner).is_none() {
                return page;
            }
            page.revision = d.revision;
            if revision != d.revision {
                page.code = 10;
            } else if after != 0 && v.retired(owner, after).is_some() {
                let (rows, has_more) = v.page(owner, after, PAGE);
                page.code = 0;
                page.retired = rows.into_iter().map(Into::into).collect();
                page.has_more = has_more;
            }
            page
        })
    })
}

/// Continue after a caller-owned retired key. A revision conflict requires
/// discarding the partial export and starting a new account_snapshot.
#[cdk_rsx::query]
fn account_retired(revision: u64, after: u64) -> AccountPage {
    continuation(api::msg_caller(), revision, after)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Action, runtime::submit};
    use cdk_rsx::wire::{self, DEFAULT_LIMITS};

    fn who(n: u8) -> Principal {
        Principal::from_slice(&[n, 1])
    }

    fn send(a: Action) {
        assert_eq!(submit(&a), 0);
    }

    fn install() {
        root::install(()).unwrap();
        for asset in 0..ASSETS as u8 {
            send(Action {
                asset,
                peer: who(100 + asset),
                minter: who(200 + asset),
                ..Action::new(who(1), 1, 0)
            });
        }
    }

    fn fund(owner: Principal, asset: u8, key: u64, amount: u128) {
        send(Action {
            asset,
            index: key,
            amount,
            ..Action::new(owner, 9, key)
        })
    }

    #[test]
    fn one_image_preserves_the_partial_fill_and_unreleased_expired_hold() {
        install();
        let alice = who(1);
        let bo = who(2);
        let btc = 100_000_000;
        fund(alice, 0, 1, 250_000_000);
        fund(bo, 1, 1, btc);
        send(Action {
            asset: 1,
            side: SELL,
            price: 100 * PRICE,
            amount: btc,
            when: SECOND,
            ..Action::new(bo, 10, 7)
        });
        send(Action {
            asset: 1,
            side: BUY,
            price: 101 * PRICE,
            amount: 2 * btc,
            when: 2 * SECOND,
            extra: 7 * SECOND,
            ..Action::new(alice, 10, 7)
        });
        let early = snapshot_at(alice, 7 * SECOND - 1, true);
        let due = snapshot_at(alice, 7 * SECOND, true);
        assert_eq!(early.revision, due.revision);
        assert_eq!(early.markets[0].orders[0].status, RESTING);
        let orders = &due.markets[0].orders;
        assert_eq!(orders.len(), 1);
        assert_eq!(
            (orders[0].key, orders[0].id, orders[0].status),
            (7, 2, EXPIRED)
        );
        let usd = &due.wallet.wallet.assets[0];
        assert_eq!(due.wallet.wallet.now, 7 * SECOND);
        assert_eq!(
            (usd.free, usd.held, usd.locked),
            (48_799_000, 101_101_000, 0)
        );
        assert_eq!((orders[0].filled, orders[0].held), (btc, usd.held));
        assert_eq!(due.inbox.len(), 1);
        assert_eq!(due.inbox[0].receipt.amount, 250_000_000);
        let buyer = &due.markets[0].fills[0];
        let peer = snapshot_at(bo, 7 * SECOND, true);
        let seller = &peer.markets[0].fills[0];
        assert_eq!(
            (buyer.id, buyer.key, buyer.maker, buyer.fee),
            (1, 7, false, 100_000)
        );
        assert_eq!(
            (seller.id, seller.key, seller.maker, seller.fee),
            (1, 7, true, 50_000)
        );
        assert_eq!(peer.inbox[0].receipt.amount, btc);
        assert_eq!(peer.markets[0].orders[0].status, FILLED);
        assert_eq!(due.markets.len(), ASSETS - 1);
        assert!(
            due.markets[1..]
                .iter()
                .all(|m| m.orders.is_empty() && m.fills.is_empty())
        );
        for visitor in [who(3), Principal::anonymous()] {
            let empty = snapshot_at(visitor, 7 * SECOND, false);
            assert_eq!(empty.owner, visitor);
            assert!(!empty.wallet.wallet.member);
            assert_eq!(empty.revision, 0);
            assert!(empty.inbox.is_empty() && empty.retired.is_empty() && !empty.has_more);
            assert!(
                empty
                    .markets
                    .iter()
                    .all(|m| m.orders.is_empty() && m.fills.is_empty())
            );
            let denied = continuation(visitor, due.revision, 7);
            assert_eq!((denied.code, denied.revision), (2, 0));
            assert!(denied.retired.is_empty() && !denied.has_more);
        }
        root::shutdown().unwrap();
    }

    #[test]
    fn rotation_before_the_cursor_invalidates_the_whole_export() {
        install();
        let alice = who(1);
        let bo = who(2);
        for key in 1..=ORDINARY_MOVES as u64 {
            fund(if key == 1 { bo } else { alice }, 0, key, 100_000);
        }
        let cancel = |owner, key| {
            send(Action {
                amount: 10_000,
                when: SECOND,
                extra: 120 * SECOND,
                ..Action::new(owner, 4, key)
            });
            send(Action::new(owner, 15, key));
        };
        cancel(bo, 90);
        cancel(bo, 91);
        // The current slot is key 164. Exactly 64 prior keys are retired.
        for key in 100..=164 {
            cancel(alice, key);
        }
        let full = snapshot_at(alice, SECOND, true);
        assert_eq!(full.retired.len(), 64);
        assert!(!full.has_more);
        cancel(alice, 80);
        let first = snapshot_at(alice, SECOND, true);
        assert_eq!(first.retired.len(), 64);
        assert!(first.has_more);
        let cursor = first.retired.last().unwrap().key;
        assert_eq!(cursor, 163);
        assert_eq!(first.inbox[0].receipt.key, 80);
        for invalid in [0, 1, 80, 90, 999] {
            let denied = continuation(alice, first.revision, invalid);
            assert_eq!((denied.code, denied.revision), (2, first.revision));
            assert!(denied.retired.is_empty() && !denied.has_more);
        }
        let last = continuation(alice, first.revision, cursor);
        assert_eq!(
            (last.code, last.revision, last.owner),
            (0, first.revision, alice)
        );
        assert_eq!(last.retired.len(), 1);
        assert_eq!(last.retired[0].key, 164);
        assert!(!last.has_more);
        cancel(alice, u64::MAX);
        let stale = continuation(alice, first.revision, cursor);
        assert_eq!(stale.code, 10);
        assert!(stale.retired.is_empty() && !stale.has_more);
        let fresh = snapshot_at(alice, SECOND, true);
        assert_eq!(stale.revision, fresh.revision);
        assert_eq!(fresh.retired[0].key, 80);
        assert_eq!(fresh.inbox[0].receipt.key, u64::MAX);
        cancel(alice, 81);
        let revision = snapshot_at(alice, SECOND, true).revision;
        let edge = continuation(alice, revision, 164);
        assert_eq!(edge.retired[0].key, u64::MAX);
        let done = continuation(alice, revision, u64::MAX);
        assert_eq!(done.code, 0);
        assert!(done.retired.is_empty() && !done.has_more);
        root::shutdown().unwrap();
    }

    #[test]
    fn populated_snapshot_wire_budget_covers_the_widest_rows() {
        // Deliberately exceed reachable per-owner counts: all 128 orders,
        // trades and active transfers plus a full retirement page. Maximal
        // integers bound even expense fields that cannot peak together.
        install();
        let mut reply = snapshot_at(Principal::from_slice(&[0xff; 29]), u64::MAX, false);
        reply.revision = u64::MAX;
        for row in &mut reply.wallet.wallet.assets {
            row.ledger = reply.owner;
            row.free = u128::MAX;
            row.held = u128::MAX;
            row.locked = u128::MAX;
        }
        let receipt = || Receipt {
            key: u64::MAX,
            kind: 2,
            asset: 4,
            status: 4,
            amount: u128::MAX,
            fee: u128::MAX,
            created: u64::MAX,
            expires: u64::MAX,
            block: u64::MAX,
            attempts: 2,
        };
        reply.inbox = (0..MOVES)
            .map(|_| InboxItem {
                receipt: receipt(),
                next: u64::MAX,
                tip: u64::MAX,
                cutoff: u64::MAX,
                posting: 1,
                retry: false,
            })
            .collect();
        reply.retired = (0..PAGE).map(|_| receipt()).collect();
        let market = &mut reply.markets[0];
        market.orders = (0..ORDERS)
            .map(|_| Order {
                id: u64::MAX,
                route_peer: u64::MAX,
                key: u64::MAX,
                side: SELL,
                kind: LIMIT,
                status: FILLED,
                amount: u128::MAX,
                price: u128::MAX,
                filled: u128::MAX,
                remaining: u128::MAX,
                gross: u128::MAX,
                fee: u128::MAX,
                held: u128::MAX,
                created_ns: u64::MAX,
                deadline_ns: u64::MAX,
            })
            .collect();
        market.fills = (0..ORDERS)
            .map(|_| Fill {
                id: u64::MAX,
                key: u64::MAX,
                side: SELL,
                maker: true,
                amount: u128::MAX,
                price: u128::MAX,
                gross: u128::MAX,
                fee: u128::MAX,
                at_ns: u64::MAX,
            })
            .collect();
        // The generated endpoint serializes one return value in a tuple.
        let bytes = wire::with_encoded((reply,), DEFAULT_LIMITS, <[u8]>::to_vec).unwrap();
        assert!(bytes.len() < DEFAULT_LIMITS.bytes / 16);
        let (decoded,): (AccountSnapshot,) = wire::decode(&bytes, DEFAULT_LIMITS).unwrap();
        assert_eq!(decoded.inbox.len(), MOVES);
        assert_eq!(decoded.retired.len(), PAGE as usize);
        assert_eq!(decoded.markets[0].orders.len(), ORDERS);
        assert_eq!(decoded.markets[0].fills.len(), ORDERS);
        assert_eq!(decoded.markets[0].fills[ORDERS - 1].fee, u128::MAX);
        root::shutdown().unwrap();
    }
}
