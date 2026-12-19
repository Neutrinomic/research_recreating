use super::*;
use Command::*;

fn principal(id: u64) -> Principal {
    Principal::from_slice(&id.to_le_bytes())
}

fn terms() -> Terms {
    Terms {
        opens: 10,
        closes: 20,
        min_bid: 2,
        max_bid: 5,
        min_raise: 6,
        cap: 10,
        min_buyers: 2,
        pool: 30 * MIN_STAKE + 2,
        icp_fee: 1,
        token_fee: 1,
    }
}

/// Exercise the real typed decisions and writes on native Nyxus storage.
/// Accumulate the exact future capacity reserved by the same commands.
#[derive(Default)]
struct Fixture {
    data: Data,
    reserved: i32,
}

impl Fixture {
    fn accept(&mut self, command: Command) {
        let plan = decide(&self.data, &command).unwrap();
        apply(&mut self.data, plan);
        self.reserved += audit(&command).2;
        assert!(self.reserved >= 0);
    }

    fn reject(&self, command: Command) {
        assert!(decide(&self.data, &command).is_err());
    }

    fn open(terms: Terms) -> Self {
        let mut f = Self::default();
        f.accept(Open {
            terms,
            now: terms.opens,
        });
        f
    }

    fn close(&mut self) {
        let b = self.data.book;
        self.accept(b.close(b.terms, b.terms.closes).unwrap());
    }
}

fn bid(id: u64, balance: u64) -> Command {
    Bid {
        owner: principal(id),
        epoch: 1,
        now: 19,
        balance,
    }
}

#[test]
fn quote_never_reserves_capacity_or_survives_the_deadline() {
    let mut f = Fixture::open(terms());
    let owner = principal(1);
    f.reject(Bid {
        owner,
        epoch: 0,
        now: 11,
        balance: 3,
    });
    f.reject(Bid {
        owner,
        epoch: 1,
        now: 20,
        balance: 3,
    });
    f.reject(Bid {
        owner: Principal::anonymous(),
        epoch: 1,
        now: 11,
        balance: 3,
    });
    f.reject(bid(1, 1));
    f.accept(bid(1, 3));
    f.reject(bid(1, 4));
    assert!(f.data.book.close(terms(), 19).is_err());
    let stale_close = f.data.book.close(terms(), 20).unwrap();
    // Two quotes were both made with seven units of capacity.
    f.accept(bid(2, u64::MAX));
    f.accept(bid(3, u64::MAX));
    assert_eq!(f.data.account(principal(2)).accepted, 5);
    assert_eq!(f.data.account(principal(3)).accepted, 2);
    assert_eq!(f.data.book.raised, 10);
    f.reject(bid(4, 5));
    f.reject(stale_close);
    f.accept(f.data.book.close(terms(), 19).unwrap());
    assert_eq!(f.data.book.phase, Phase::Committed);
    f.reject(bid(4, 2));
    f.reject(Open {
        terms: terms(),
        now: 12,
    });
}

#[test]
fn both_thresholds_are_required_and_unopened_sales_expire() {
    for limits in [
        Terms {
            min_buyers: 3,
            max_bid: 4,
            ..terms()
        },
        Terms {
            min_raise: 7,
            ..terms()
        },
    ] {
        let mut f = Fixture::open(limits);
        f.accept(bid(1, 3));
        f.accept(bid(2, 3));
        f.close();
        assert_eq!(f.data.book.phase, Phase::Aborted);
        assert_eq!(f.reserved, 0);
        f.reject(Admit {
            owner: principal(1),
            execution: 0,
        });
        f.reject(Activate {
            buyers: 2,
            proceeds: 4,
        });
    }
    let mut f = Fixture::default();
    assert!(f.data.book.close(terms(), 19).is_err());
    f.accept(f.data.book.close(terms(), 20).unwrap());
    f.accept(Refund {
        owner: principal(1),
        generation: 1,
        gross: 3,
    });
    assert_eq!(f.reserved, 1);
    assert!(f.data.page(0, 128).is_empty());
}

#[test]
fn stale_balance_reads_and_wrong_receipts_cannot_release_an_escrow() {
    let mut f = Fixture::open(terms());
    let owner = principal(1);
    f.accept(bid(1, 4));
    let hold = Refund {
        owner,
        generation: 1,
        gross: 5,
    };
    f.reject(hold);
    f.close();
    f.reject(Refund {
        owner,
        generation: 1,
        gross: 1,
    });
    f.accept(hold);
    f.reject(hold);
    f.reject(Refunded {
        owner: principal(2),
        generation: 1,
        gross: 5,
        operation: 9,
        paid: true,
    });
    f.reject(Refunded {
        owner,
        generation: 1,
        gross: 4,
        operation: 9,
        paid: true,
    });
    assert_eq!(f.data.account(owner).refund_pending, 5);
    let declined = Refunded {
        owner,
        generation: 1,
        gross: 5,
        operation: 9,
        paid: false,
    };
    f.accept(declined);
    assert_eq!(f.data.account(owner).last_refund, 0);
    f.reject(hold);
    f.accept(Refund {
        owner,
        generation: 2,
        gross: 5,
    });
    f.reject(declined);
    let success = Refunded {
        owner,
        generation: 2,
        gross: 5,
        operation: 10,
        paid: true,
    };
    f.accept(success);
    f.reject(success);
    assert_eq!(f.data.account(owner).last_refund, 4);
    assert_eq!(f.reserved, 0);
}

#[test]
fn registration_precedes_collection_and_launch_waits_for_the_residue() {
    let mut f = Fixture::open(terms());
    for id in 1..=3 {
        f.accept(bid(id, 2));
    }
    f.close();
    assert_eq!(f.reserved, 14);
    let request = Activate {
        buyers: 3,
        proceeds: 3,
    };
    f.reject(request);
    for id in [3, 1, 2] {
        let owner = principal(id);
        let execution = id - 1;
        let admit = Admit { owner, execution };
        let stake = 10 * MIN_STAKE - 1;
        let fund = Funded {
            owner,
            execution,
            operation: 2 * id,
            stake,
        };
        let register = Registered {
            owner,
            execution,
            neuron: id,
        };
        let collect = Swept {
            owner,
            execution,
            operation: 2 * id + 1,
        };
        let refund = Refund {
            owner,
            generation: 1,
            gross: 2,
        };
        f.reject(refund);
        f.reject(fund);
        f.accept(admit);
        f.reject(admit);
        assert_eq!(f.data.executions.get(&execution), Some(&owner));
        assert_eq!(
            f.data.account(owner).snapshot(owner).execution,
            Some(execution)
        );
        f.reject(register);
        f.reject(Funded {
            owner,
            execution,
            operation: 2 * id,
            stake: stake + 1,
        });
        f.reject(Funded {
            owner,
            execution: execution + 1,
            operation: 2 * id,
            stake,
        });
        f.accept(fund);
        f.reject(fund);
        f.reject(collect);
        f.accept(register);
        f.reject(register);
        f.reject(refund);
        f.accept(collect);
        f.reject(collect);
        assert!(f.data.book.refundable(f.data.account(owner)).is_ok());
    }
    assert!(f.data.waiting.is_empty());
    assert_eq!(f.reserved, 2);
    assert_eq!(f.data.book.residue(), Ok(2));
    f.reject(request);
    f.reject(Residue { gross: 3 });
    f.accept(Residue { gross: 2 });
    f.reject(request);
    f.reject(Residue { gross: 2 });
    f.accept(ResidueSettled {
        gross: 2,
        operation: 9,
        paid: false,
    });
    f.reject(request);
    f.accept(Residue { gross: 2 });
    f.reject(ResidueSettled {
        gross: 2,
        operation: 9,
        paid: true,
    });
    f.accept(ResidueSettled {
        gross: 2,
        operation: 10,
        paid: true,
    });
    f.reject(Activated {
        buyers: 3,
        proceeds: 3,
    });
    f.accept(request);
    f.reject(Activated {
        buyers: 3,
        proceeds: 4,
    });
    assert!(f.data.book.activating);
    f.accept(Activated {
        buyers: 3,
        proceeds: 3,
    });
    assert_eq!(f.reserved, 0);
    assert_eq!(f.data.book.phase, Phase::Live);
}

#[test]
fn full_roll_uses_bounded_pages_and_prices_without_overflow() {
    assert_eq!(allocation(u64::MAX, u64::MAX - 1, u64::MAX), u64::MAX - 1);
    let mut f = Fixture::open(Terms {
        cap: 2 * MAX_NEURONS,
        pool: 2 * MIN_STAKE * MAX_NEURONS,
        ..terms()
    });
    for id in 1..=MAX_NEURONS {
        f.accept(bid(id, 2));
    }
    assert_eq!(f.data.book.buyers, MAX_NEURONS);
    assert_eq!(f.data.page(0, u32::MAX).len(), 128);
    assert!(f.data.page(u64::MAX, u32::MAX).is_empty());
    let tail = f.data.page(MAX_NEURONS - 1, 128);
    assert_eq!(tail.len(), 1);
    assert_eq!(tail[0].owner, principal(MAX_NEURONS));
    f.close();
    f.accept(Admit {
        owner: principal(1),
        execution: 0,
    });
    f.accept(Admit {
        owner: principal(3),
        execution: 1,
    });
    assert_eq!(f.data.waiting.first_key_value(), Some((&2, &principal(2))));
}

#[test]
fn priority_refunds_and_residue_fit_under_history_pressure() {
    // All non-priority activity leaves room for 10k first refunds and
    // settlement pairs plus one treasury sweep, even with no free receipts.
    assert_eq!(required_slots(false), (20_004, 60_004));
    assert_eq!(required_slots(true), (2, 2));
}

#[test]
fn recorded_refund_requires_matching_swap_and_journal_entries() {
    let t = terms();
    let cfg = Network::from(crate::types::Config {
        governance: principal(11),
        swap: principal(12),
        root: principal(13),
        icp: principal(14),
        token: principal(15),
        apps: vec![],
        reserve: MIN_STAKE,
        opens: t.opens,
        closes: t.closes,
        pool: t.pool,
        min_raise: t.min_raise,
        min_buyers: t.min_buyers,
        min_bid: t.min_bid,
        max_bid: t.max_bid,
        cap: t.cap,
        icp_fee: t.icp_fee,
        token_fee: t.token_fee,
    });
    root::reset_for_role(cfg.clone(), cfg.swap);
    let owner = principal(1);
    record(Open {
        terms: t,
        now: t.opens,
    })
    .unwrap();
    record(bid(1, 4)).unwrap();
    record(book().close(t, t.closes).unwrap()).unwrap();
    record(Refund {
        owner,
        generation: 1,
        gross: 5,
    })
    .unwrap();
    let flow = Flow::Payment(7);
    let hold = crate::funds::Command::Hold {
        id: 1,
        sender: cfg.swap,
        cfg: cfg.clone(),
        intent: refund_intent(&cfg, owner, 1, 5),
        flow,
        paired: false,
        now_ns: 22_000_000_000,
    };
    root::with(|app| app.funds().dispatch(app.audit(), &hold)).unwrap();
    let allowed = |e: &Entry| root::read(|app| app.swap().authorizes_payment(e, &cfg));
    let entry = root::read(|app| app.funds().get(1)).unwrap();
    assert!(allowed(&entry));
    let mut wrong = entry.clone();
    wrong.payment.to = principal(2);
    assert!(!allowed(&wrong));
    let mut wrong = entry.clone();
    wrong.payment.gross -= 1;
    assert!(!allowed(&wrong));
    let mut wrong = entry.clone();
    wrong.key = Key::Refund(owner, 2);
    assert!(!allowed(&wrong));
    let terminal = |e: &Entry| {
        root::with(|app| {
            app.swap()
                .settle_payment(app.audit(), &e.key, &e.payment, 23)
        })
    };
    assert!(terminal(&entry).is_err());
    let paid = root::with(|app| app.funds().finish(app.audit(), 1, flow, Some(0))).unwrap();
    assert!(allowed(&paid));
    terminal(&paid).unwrap();
    assert!(!allowed(&paid));
    assert!(terminal(&paid).is_err());
    let bill = root::read(|app| app.swap().buyer(owner));
    assert_eq!(bill.last_refund, 4);
    assert_eq!(bill.refund_operation, Some(1));
    assert_eq!(bill.refund_pending, 0);
    // Initial open, bid, close, hold and one conclusive receipt only.
    assert_eq!(
        root::read(|app| app.history().stats(2)).unwrap().next_index,
        5
    );
}

#[test]
fn timer_and_manual_refund_share_the_first_rank_even_after_completion() {
    // One bid below the threshold and one deposit without a confirmed bid.
    let mut f = Fixture::open(terms());
    let owner = principal(1);
    f.accept(bid(1, 4));
    let first = Refund {
        owner,
        generation: 1,
        gross: 4,
    };
    f.reject(first);
    assert_eq!(f.data.waiting.get(&1), Some(&owner));
    f.close();
    f.accept(Refund {
        owner: principal(8),
        generation: 1,
        gross: 3,
    });
    assert_eq!(f.data.waiting.len(), 1);
    f.reject(Refund {
        owner,
        generation: 1,
        gross: 1,
    });
    assert_eq!(f.data.waiting.get(&1), Some(&owner));
    f.accept(first);
    assert!(f.data.waiting.is_empty());
    f.reject(first);
    f.accept(Refunded {
        owner,
        generation: 1,
        gross: 4,
        operation: 5,
        paid: true,
    });
    f.reject(first);
    assert_eq!(f.data.account(owner).last_refund, 3);
    f.accept(Refund {
        owner,
        generation: 2,
        gross: 7,
    });
    assert!(f.data.waiting.is_empty());
}

fn fresh(t: Terms) -> Fixture {
    let mut f = Fixture::default();
    f.accept(OpenRefresh {
        terms: t,
        now: t.opens,
    });
    assert_eq!(f.data.book.epoch, 4);
    f
}

fn new_bid(id: u64, balance: u64) -> Command {
    Bid {
        owner: principal(id),
        epoch: 4,
        now: 19,
        balance,
    }
}

fn refresh(id: u64, balance: u64) -> Command {
    Refresh {
        owner: principal(id),
        epoch: 4,
        now: 19,
        balance,
    }
}

#[test]
fn refreshed_sales_leave_legacy_actions_and_open_books_unchanged() {
    let t = terms();
    let mut legacy = Fixture::open(t);
    legacy.accept(bid(1, 2));
    legacy.reject(refresh(1, 4));
    legacy.reject(Refresh {
        owner: principal(1),
        epoch: 1,
        now: 19,
        balance: 4,
    });
    legacy.reject(OpenRefresh { terms: t, now: 11 });
    assert_eq!(legacy.data.account(principal(1)).accepted, 2);
    legacy.close();
    assert_eq!(legacy.data.book.epoch, 2);
    let initial = Open { terms: t, now: 10 };
    let active = OpenRefresh { terms: t, now: 10 };
    assert_eq!(audit(&initial), (1, 0, 1));
    assert_eq!(audit(&active), (15, 0, 1));
    let bytes = |action| postcard::to_allocvec(&action).unwrap();
    assert_eq!(bytes(initial)[0], 0);
    assert_eq!(bytes(bid(1, 2))[0], 1);
    assert_eq!(
        bytes(Activated {
            buyers: 2,
            proceeds: 4
        })[0],
        12
    );
    assert_eq!(bytes(refresh(1, 4))[0], 13);
    assert_eq!(bytes(active)[0], 14);
    assert_eq!(&bytes(initial)[1..], &bytes(active)[1..]);
}

#[test]
fn refresh_is_monotone_and_never_reranks_recounts_or_rebooks() {
    let mut f = fresh(terms());
    f.reject(bid(1, 2));
    f.reject(refresh(1, 2));
    for id in 1..=3 {
        f.accept(new_bid(id, 2));
    }
    let held = f.reserved;
    assert_eq!(held, 13);
    f.reject(Refresh {
        owner: principal(1),
        epoch: 1,
        now: 19,
        balance: 4,
    });
    f.reject(Refresh {
        owner: principal(1),
        epoch: 4,
        now: 20,
        balance: 4,
    });
    f.reject(Refresh {
        owner: Principal::anonymous(),
        epoch: 4,
        now: 19,
        balance: 4,
    });
    f.reject(new_bid(1, 4));
    f.accept(refresh(1, 4));
    f.reject(refresh(1, 4));
    f.reject(refresh(1, 3));
    f.accept(refresh(1, u64::MAX));
    assert_eq!(f.data.account(principal(1)).accepted, 5);
    assert_eq!(f.data.book.raised, 9);
    f.reject(new_bid(4, u64::MAX)); // room below the first-bid minimum
    f.accept(refresh(2, u64::MAX)); // one unit remains for an existing buyer
    f.reject(refresh(3, u64::MAX));
    assert_eq!(f.data.book.raised, 10);
    assert_eq!(f.data.book.buyers, 3);
    assert_eq!(f.reserved, held);
    assert_eq!(audit(&refresh(1, 4)), (14, 0, 0));
    assert_eq!(f.data.page(0, 128).len(), 3);
    for (i, accepted) in [5, 3, 2].into_iter().enumerate() {
        let rank = i as u64 + 1;
        let row = f.data.account(principal(rank));
        assert_eq!((row.rank, row.accepted), (rank, accepted));
        assert_eq!(f.data.waiting.get(&rank), Some(&principal(rank)));
    }
    f.close();
    assert_eq!(f.data.book.epoch, 5);
    assert_eq!(f.data.book.phase, Phase::Committed);
    f.reject(refresh(3, 5));
}

#[test]
fn refresh_respects_remaining_capacity_and_aborted_buyer_priority() {
    let mut f = fresh(terms());
    f.accept(new_bid(1, 2));
    f.accept(refresh(1, 3));
    f.close();
    assert_eq!(f.data.book.epoch, 5);
    assert_eq!(f.data.book.phase, Phase::Aborted);
    assert_eq!(f.reserved, 0);
    f.reject(refresh(1, 5));
    f.accept(Refund {
        owner: principal(1),
        generation: 1,
        gross: 5,
    });
    assert_eq!(f.reserved, 1);
    assert!(f.data.waiting.is_empty());
    // Each new buyer spends one written and four reserved records. At the
    // margin the same admission test will still fit after every first bid.
    for buyers in [1, 37, MAX_NEURONS] {
        let after = refresh_slots(buyers) - 1 - 5 * (MAX_NEURONS - buyers);
        assert!(after >= required_slots(false).0 + 2 + 2 * MAX_NEURONS);
    }
}

#[test]
fn refresh_at_full_buyer_limit_preserves_the_original_waiting_rank() {
    let mut f = fresh(Terms {
        cap: 2 * MAX_NEURONS + 1,
        pool: 2 * MIN_STAKE * MAX_NEURONS,
        ..terms()
    });
    for id in 1..=MAX_NEURONS {
        f.accept(new_bid(id, 2));
    }
    f.reject(new_bid(MAX_NEURONS + 1, 3));
    f.accept(refresh(MAX_NEURONS, 3));
    let row = f.data.account(principal(MAX_NEURONS));
    assert_eq!(row.accepted, 3);
    assert_eq!(row.rank, MAX_NEURONS);
    assert_eq!(f.data.book.buyers, MAX_NEURONS);
    assert_eq!(f.data.book.raised, 2 * MAX_NEURONS + 1);
}

fn issue(owner: u64, requested: u64) -> Command {
    IssueTicket {
        owner: principal(owner),
        requested,
        source: Some([42; 32]),
        now_ns: 11_000_000_000,
    }
}
fn use_ticket(owner: u64, ticket: u64, balance: u64, first: bool) -> Command {
    TicketCredit {
        owner: principal(owner),
        ticket,
        epoch: 4,
        now: 19,
        balance,
        first,
    }
}

#[test]
fn ticket_amount_matches_the_sns_increment_formula_and_never_reserves_a_rank() {
    let mut t = terms();
    t.max_bid = 6;
    let mut f = fresh(t);
    for accepted in [0, 2, 3, 5, 6] {
        let owner = principal(3);
        if accepted != 0 {
            f.data.accounts.insert(
                owner,
                Record {
                    accepted,
                    ..Record::default()
                },
            );
        }
        for left in 0..=4 {
            f.data.book.raised = t.cap - left;
            for n in [0, 1, 2, 3, 4, 5, 6, 7, u64::MAX] {
                let got = f
                    .data
                    .issue(owner, n, None, 11_000_000_000)
                    .ok()
                    .map(|t| t.amount);
                let valid = left > 0
                    && accepted + left >= t.min_bid
                    && n > 0
                    && (t.min_bid..=t.max_bid).contains(&accepted.saturating_add(n));
                assert_eq!(got, valid.then_some(n.min(left)));
            }
        }
    }
    assert!(f.data.roll.is_empty());
    assert_eq!(f.data.refund_room(), 0);
    assert_eq!(f.reserved, 1);
    f.data.sequence = u64::MAX;
    f.reject(issue(4, 3));
    Fixture::open(t).reject(issue(1, 2));
}

#[test]
fn only_the_current_ticket_can_be_consumed_and_only_against_a_fresh_increase() {
    let mut f = fresh(terms());
    let owner = principal(1);
    f.accept(issue(1, 2));
    f.reject(new_bid(1, 3));
    f.reject(use_ticket(1, 0, 2, false));
    f.reject(CancelTicket {
        owner: principal(2),
        ticket: 0,
    });
    f.accept(CancelTicket { owner, ticket: 0 });
    assert_eq!(f.data.refund_room(), 2);
    f.accept(issue(1, 2));
    f.reject(CancelTicket { owner, ticket: 0 });
    f.reject(use_ticket(1, 0, 2, true));
    f.accept(use_ticket(1, 1, 2, true));
    assert_eq!(f.data.refund_room(), 0);
    assert_eq!(f.reserved, 5);
    f.accept(issue(1, 3));
    f.accept(new_bid(2, 5));
    f.accept(new_bid(3, 2));
    f.reject(use_ticket(1, 2, 4, false));
    f.reject(refresh(1, 5));
    f.reject(use_ticket(1, 2, 5, true));
    assert_eq!(f.data.ticket(owner).unwrap().amount_icp_e8s, 3);
    f.accept(use_ticket(1, 2, 5, false));
    assert_eq!(f.data.book.raised, 10);
    assert_eq!(f.data.account(owner).accepted, 3);
    assert_eq!(f.data.book.buyers, 3);
    assert_eq!(f.reserved, 13);
    f.reject(use_ticket(1, 2, 5, false));
    assert!(f.data.tickets.is_empty() && f.data.order.is_empty());
}

#[test]
fn stale_cleanup_is_paged_and_a_cancelled_or_expired_quote_keeps_the_refund_allowance() {
    let mut t = terms();
    t.closes = 1_000_000;
    let mut f = fresh(t);
    for id in 1..=tickets::MAX_TICKETS {
        f.accept(issue(id, 2));
    }
    let at = 11_000_000_000 + 172_800_000_000_000;
    assert!(f.data.stale(at).is_empty());
    f.reject(issue(tickets::MAX_TICKETS + 1, 2));
    assert_eq!(f.data.stale(at + 1).len(), 32);
    f.reject(CleanTickets {
        now_ns: at + 1,
        count: 31,
    });
    f.accept(CleanTickets {
        now_ns: at + 1,
        count: 32,
    });
    assert!(f.data.stale(at + 2).is_empty());
    assert!(f.data.ticket(principal(1)).is_none());
    assert_eq!(f.data.ticket(principal(33)).unwrap().ticket_id, 32);
    assert_eq!(f.data.refund_room(), 2 * tickets::MAX_TICKETS);
    f.reject(issue(tickets::MAX_TICKETS + 1, 2));
    f.accept(issue(1, 2));
    f.accept(CancelTicket {
        owner: principal(1),
        ticket: tickets::MAX_TICKETS,
    });
    f.close();
    while !f.data.tickets.is_empty() {
        let count = f.data.stale(at + 3).len() as u8;
        assert!((1..=32).contains(&count));
        f.accept(CleanTickets {
            now_ns: at + 3,
            count,
        });
    }
    assert_eq!(f.reserved, 0);
    for id in [1, 33, tickets::MAX_TICKETS] {
        let owner = principal(id);
        assert!(f.data.protected.contains(&owner));
        f.accept(Refund {
            owner,
            generation: 1,
            gross: 2,
        });
        assert!(!f.data.protected.contains(&owner));
        f.accept(Refunded {
            owner,
            generation: 1,
            gross: 2,
            paid: true,
            operation: id,
        });
    }
    assert_eq!(f.data.refund_room(), 2 * (tickets::MAX_TICKETS - 3));
    assert_eq!(f.reserved, 0);
}

#[test]
fn issuance_preserves_buyer_and_refund_capacity_at_the_history_boundary() {
    for buyers in [0, 1, MAX_NEURONS - 1, MAX_NEURONS] {
        for covered in [0, 1, tickets::MAX_TICKETS] {
            let free = tickets::issue_slots(buyers, covered);
            // Issue plus terminal, 10k refreshes, the remaining buyers, close,
            // all accepted surplus payments and a residue.
            let left =
                free - 2 - MAX_NEURONS - 5 * (MAX_NEURONS - buyers) - 2 - 2 * MAX_NEURONS - 2;
            assert_eq!(left, 2 * covered + 2 * MAX_NEURONS + 2);
            assert!(free < 250_000);
        }
    }
}

#[test]
fn extra_terminal_refunds_keep_pairs_for_all_buyers_and_ticket_only_depositors() {
    let extra = Refund {
        owner: principal(9),
        generation: 1,
        gross: 2,
    };
    for count in [1, 2, MAX_NEURONS] {
        let mut f = fresh(terms());
        f.accept(issue(1, 2));
        f.accept(CancelTicket {
            owner: principal(1),
            ticket: 0,
        });
        f.accept(new_bid(2, 2));
        f.data.book.buyers = count;
        f.data.book.phase = Phase::Committed;
        assert_eq!(f.data.payment_room(extra), (20_006, 60_006));
        for phase in [Phase::Aborted, Phase::Live] {
            f.data.book.phase = phase;
            let needed = 4 + 2 * count;
            assert_eq!(f.data.payment_room(extra), (needed, needed));
            for owner in [principal(1), principal(2)] {
                assert_eq!(
                    f.data.payment_room(Refund {
                        owner,
                        generation: 1,
                        gross: 2
                    }),
                    (2, 2)
                );
                assert_eq!(
                    f.data.payment_room(Refund {
                        owner,
                        generation: 2,
                        gross: 2
                    }),
                    (needed, needed)
                );
            }
        }
    }
}
