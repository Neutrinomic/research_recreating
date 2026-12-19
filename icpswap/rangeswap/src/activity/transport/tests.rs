//! Drive the real retained Reactor queues and Host explicitly, one turn at
//! a time, so that a delivery and the loss of its physical ACK are distinct.
use super::*;
use crate::activity::{FillRecord, create};
use cdk_rsx_reactor::{
    Context, Origin, Outcome, Runtime, ic::Host as _, memory, scheduler::Scheduler,
};
use cdk_rsx_store::Store;

cdk_rsx_store::module_memory! {
    owner = crate::activity::transport::tests,
    data = (),
    dependencies = [];
    struct Memory;
    struct Children {
        activity: crate::activity::memory::v1::Memory,
        runtime: memory::v1::RuntimeMemory,
        reactor: memory::v1::ReactorMemory,
    }
}

const PARTIAL: FillRecord = FillRecord {
    zero_for_one: true,
    requested: 4_000,
    effective: 3_015,
    minimum: 2_995,
    residual: 985,
    swap_fee: 10,
    gross: 2_995,
};

struct Peer {
    id: Principal,
    store: Store,
    host: Host,
}

impl Peer {
    fn new(index: u8) -> Result<Self> {
        let id = Principal::from_slice(&[index, 1]);
        let store = Store::default();
        let actor = store.install(&KEY, |scope| {
            let root = scope.create(&KEY, ())?;
            let children = root.reference().children(scope, &KEY)?;
            children.activity.attach(scope, create(scope)?)?;
            children
                .runtime
                .attach(scope, memory::new_runtime(scope, id, 1).unwrap())?;
            children
                .reactor
                .attach(scope, memory::new(scope, Default::default()).unwrap())?;
            drop(children);
            Ok(root)
        })?;
        let (activity, runtime, reactor) = actor.read(|scope, root| {
            let children = root.children(scope, &KEY)?;
            Ok((
                children.activity.reference(scope)?.unwrap(),
                children.runtime.reference(scope)?.unwrap(),
                children.reactor.reference(scope)?.unwrap(),
            ))
        })?;
        let scheduler = Scheduler::new(Default::default())?;
        let reactor = store.read(|scope| {
            Ok(Runtime::bind(scope, runtime, id, 1, scheduler)
                .and_then(|rt| Reactor::bind(scope, reactor, Default::default(), rt)))
        })??;
        let host = Host::new(Rc::new(Activity::bind(activity)), reactor);
        Ok(Self { id, store, host })
    }

    fn turn<T>(&self, f: impl FnOnce(&Host, &Scope<'_>) -> Result<T>) -> Result<T> {
        self.store.with(|scope| Ok(f(&self.host, scope)))?
    }

    fn configure(&self, peer: &Self, consumer: bool) -> Result<()> {
        self.turn(|host, scope| {
            let activity = host.activity.view(scope);
            let reactor = host.reactor.view(scope);
            assert!(!activity.configure(reactor, self.id, consumer, 0)?);
            assert!(activity.configure(reactor, peer.id, consumer, 0)?);
            assert!(!activity.configure(reactor, peer.id, !consumer, 0)?);
            Ok(())
        })
    }

    fn exchange(&self, to: &Self, priority: Priority, now: u64, lose_ack: bool) -> Result<Vec<u8>> {
        let mut exchange = self
            .turn(|host, scope| host.prepare(scope, priority, now))?
            .unwrap();
        let bytes = wire::encode_receive_batch(&exchange.batch).unwrap();
        let batch = exchange.batch.to_batch();
        let ack = to.turn(|host, scope| {
            let foreign = Principal::from_slice(&[9, 1]);
            assert_eq!(
                host.receive(scope, foreign, (&batch).into(), now)?,
                Acknowledgement::Rejected(wire::Rejection::Unauthorized)
            );
            host.receive(scope, self.id, (&batch).into(), now)
        })?;
        let (ack, disposition) = if lose_ack {
            (None, PhysicalDisposition::UnknownOrAbandoned)
        } else {
            (Some(ack), PhysicalDisposition::ReplyReceived)
        };
        self.turn(|host, scope| host.finish(scope, &mut exchange, ack, disposition, now))?;
        Ok(bytes)
    }
}

#[test]
fn retry_preserves_bytes_and_only_a_business_receipt_confirms_a_fill() -> Result<()> {
    let pool = Peer::new(1)?;
    let consumer = Peer::new(2)?;
    pool.configure(&consumer, false)?;
    consumer.configure(&pool, true)?;
    pool.turn(|host, scope| {
        let activity = host.activity.view(scope);
        activity.append(PARTIAL)?;
        assert!(activity.flush(host.reactor.view(scope), 0)?);
        // Fill every remaining admission slot while the first receipt waits.
        // Equal consecutive amounts still occupy distinct sequence numbers.
        for _ in 1..128 {
            activity.append(PARTIAL)?;
        }
        assert!(!activity.flush(host.reactor.view(scope), 0)?);
        Ok(())
    })?;
    let now = 2_000_000_000;
    let original = pool.exchange(&consumer, Priority::Maintenance, 0, true)?;
    let retry = pool.exchange(&consumer, Priority::Maintenance, now, false)?;
    assert_eq!(original, retry);
    pool.turn(|host, scope| {
        let reactor = host.reactor.view(scope);
        assert_eq!(reactor.stats()?.outgoing, 0);
        assert!(reactor.assert_drained().is_err());
        let state = host.activity.view(scope).memory.read()?;
        assert_eq!((state.count, state.pending, state.confirmed), (128, 1, 0));
        Ok(())
    })?;
    consumer.turn(|host, scope| {
        assert_eq!(host.reactor.view(scope).stats()?.incoming, 1);
        assert_eq!(host.activity.view(scope).memory.read()?.count, 0);
        assert!(host.process(scope, Priority::Maintenance, now)?);
        assert!(!host.process(scope, Priority::Maintenance, now)?);
        assert_eq!(host.activity.view(scope).memory.read()?.count, 1);
        Ok(())
    })?;
    consumer.exchange(&pool, Priority::Control, now, false)?;
    pool.turn(|host, scope| {
        assert!(host.process(scope, Priority::Control, now)?);
        host.reactor.view(scope).assert_drained()?;
        let state = host.activity.view(scope).memory.read()?;
        assert_eq!((state.count, state.pending, state.confirmed), (128, 0, 1));
        Ok(())
    })?;
    for sequence in 2..=128 {
        assert!(pool.turn(|host, scope| {
            host.activity
                .view(scope)
                .flush(host.reactor.view(scope), now)
        })?);
        pool.exchange(&consumer, Priority::Maintenance, now, false)?;
        assert!(consumer.turn(|host, scope| host.process(scope, Priority::Maintenance, now))?);
        consumer.exchange(&pool, Priority::Control, now, false)?;
        assert!(pool.turn(|host, scope| host.process(scope, Priority::Control, now))?);
        assert_eq!(
            pool.turn(|host, scope| Ok(host.activity.view(scope).memory.read()?.confirmed))?,
            sequence
        );
    }
    for peer in [&pool, &consumer] {
        peer.turn(|host, scope| {
            let activity = host.activity.view(scope);
            assert!(!activity.flush(host.reactor.view(scope), now)?);
            host.reactor.view(scope).assert_drained()?;
            let state = activity.memory.read()?;
            assert_eq!(state.record(128), Some(PARTIAL));
            assert_eq!(state.record(129), None);
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn origin_order_and_receipt_payload_are_bound_to_the_saved_record() -> Result<()> {
    let pool = Peer::new(1)?;
    let consumer = Peer::new(2)?;
    consumer.configure(&pool, true)?;
    let context = |sequence: u64| Context {
        peer: pool.id,
        origin: Origin {
            issuer: pool.id,
            caller: pool.id,
            operation: sequence.to_be_bytes().to_vec(),
        },
        priority: Priority::Maintenance,
        request: Some(cdk_rsx_reactor::Address {
            canister: pool.id,
            id: 7,
        }),
    };
    let changed = FillRecord {
        minimum: 55,
        ..PARTIAL
    };
    consumer.turn(|host, scope| {
        let mut state = host.activity.view(scope).memory.write()?;
        let mut forged = context(1);
        forged.origin.issuer = consumer.id;
        assert_eq!(state.accept(forged, (1, PARTIAL)), Decision::Blocked);
        assert_eq!(state.accept(context(2), (1, PARTIAL)), Decision::Blocked);
        assert_eq!(state.accept(context(2), (2, PARTIAL)), Decision::Blocked);
        for seq in [1, 2, 1] {
            let notice = (seq, PARTIAL);
            assert_eq!(state.accept(context(seq), notice), Decision::Reply(notice));
        }
        assert_eq!(state.accept(context(1), (1, changed)), Decision::Blocked);
        assert_eq!(state.count, 2);
        assert_eq!(state.record(1), Some(PARTIAL));
        assert_eq!(state.record(0), None);
        Ok(())
    })?;
    pool.turn(|host, scope| {
        let mut state = host.activity.view(scope).memory.write()?;
        state.push(PARTIAL);
        for outcome in [
            Outcome::Expired,
            Outcome::Reply(vec![]),
            Outcome::Reply(FILL.encode(&(1, changed))?),
            Outcome::Reply(FILL.encode(&(2, PARTIAL))?),
        ] {
            state.pending = 1;
            state.settle(outcome);
            assert_eq!((state.pending, state.confirmed), (0, 0));
        }
        Ok(())
    })
}

#[test]
fn batch_retries_one_frame_and_shares_the_pending_slot() -> Result<()> {
    let pool = Peer::new(1)?;
    let consumer = Peer::new(2)?;
    pool.configure(&consumer, false)?;
    consumer.configure(&pool, true)?;
    pool.turn(|host, scope| {
        let activity = host.activity.view(scope);
        let reactor = host.reactor.view(scope);
        activity.append(PARTIAL)?;
        assert_eq!(activity.flush_batch(reactor, 4, 0)?, 0);
        for _ in 1..4 {
            activity.append(PARTIAL)?;
        }
        assert_eq!(activity.flush_batch(reactor, 4, 0)?, 4);
        activity.append(PARTIAL)?;
        assert!(!activity.flush(reactor, 0)?);
        assert_eq!(activity.flush_batch(reactor, 3, 0)?, 0);
        Ok(())
    })?;
    let now = 2_000_000_000;
    let original = pool.exchange(&consumer, Priority::Maintenance, 0, true)?;
    assert_eq!(
        pool.exchange(&consumer, Priority::Maintenance, now, false)?,
        original
    );
    pool.turn(|host, scope| {
        let state = host.activity.view(scope).memory.read()?;
        assert_eq!((state.confirmed, state.pending, state.count), (0, 4, 5));
        assert!(host.reactor.view(scope).assert_drained().is_err());
        Ok(())
    })?;
    assert!(consumer.turn(|host, scope| host.process(scope, Priority::Maintenance, now))?);
    consumer.exchange(&pool, Priority::Control, now, false)?;
    pool.turn(|host, scope| {
        assert!(host.process(scope, Priority::Control, now)?);
        let activity = host.activity.view(scope);
        assert_eq!(activity.memory.read()?.confirmed, 4);
        assert!(activity.flush(host.reactor.view(scope), now)?);
        for _ in 0..3 {
            activity.append(PARTIAL)?;
        }
        assert_eq!(activity.flush_batch(host.reactor.view(scope), 4, now)?, 0);
        Ok(())
    })?;
    // The old method forwards the fifth fill. A limit of four in the next
    // call can then forward the remaining three, with no synthetic padding.
    for expected in [5, 8] {
        pool.exchange(&consumer, Priority::Maintenance, now, false)?;
        assert!(consumer.turn(|host, scope| host.process(scope, Priority::Maintenance, now))?);
        consumer.exchange(&pool, Priority::Control, now, false)?;
        assert_eq!(
            consumer.turn(|host, scope| Ok(host.activity.view(scope).memory.read()?.count))?,
            expected
        );
        pool.turn(|host, scope| {
            assert!(host.process(scope, Priority::Control, now)?);
            let activity = host.activity.view(scope);
            assert_eq!(activity.memory.read()?.confirmed, expected);
            host.reactor.view(scope).assert_drained()?;
            if expected == 5 {
                assert_eq!(activity.flush_batch(host.reactor.view(scope), 4, now)?, 3);
            }
            Ok(())
        })?;
    }
    Ok(())
}

#[test]
fn batch_checks_every_row_before_writing_and_requires_exact_receipts() -> Result<()> {
    use crate::activity::batch::Batch;
    let pool = Peer::new(1)?;
    let consumer = Peer::new(2)?;
    consumer.configure(&pool, true)?;
    let context = |batch: Batch| Context {
        peer: pool.id,
        origin: Origin {
            issuer: pool.id,
            caller: pool.id,
            operation: batch.operation().to_vec(),
        },
        priority: Priority::Maintenance,
        request: Some(cdk_rsx_reactor::Address {
            canister: pool.id,
            id: 7,
        }),
    };
    let a = PARTIAL;
    let b = FillRecord { minimum: 77, ..a };
    let pair = Batch::Two(1, [a, b]);
    let triple = Batch::Three(1, [a, b, a]);
    let four = Batch::Four(1, [a, b, a, b]);
    consumer.turn(|host, scope| {
        let mut state = host.activity.view(scope).memory.write()?;
        for invalid in [
            Batch::Four(1, [a, b, a, FillRecord::default()]),
            Batch::Two(0, [a, b]),
            Batch::Two(2, [a, b]),
            Batch::Two(u64::MAX, [a, b]),
        ] {
            assert_eq!(
                state.accept_batch(context(invalid), invalid),
                Decision::Blocked
            );
        }
        assert_eq!(state.accept_batch(context(triple), pair), Decision::Blocked);
        let mut foreign = context(pair);
        foreign.origin.caller = consumer.id;
        assert_eq!(state.accept_batch(foreign, pair), Decision::Blocked);
        assert_eq!(state.count, 0);
        assert_eq!(
            state.accept_batch(context(pair), pair),
            Decision::Reply(pair)
        );
        let conflict = Batch::Three(1, [a, a, a]);
        assert_eq!(
            state.accept_batch(context(conflict), conflict),
            Decision::Blocked
        );
        assert_eq!(state.count, 2);
        for replay in [triple, triple, pair] {
            assert_eq!(
                state.accept_batch(context(replay), replay),
                Decision::Reply(replay)
            );
            assert_eq!(state.count, 3);
        }
        Ok(())
    })?;
    pool.turn(|host, scope| {
        let mut state = host.activity.view(scope).memory.write()?;
        for row in [a, b, a, b] {
            state.push(row)
        }
        let bytes = FILLS.encode(&triple)?;
        let mut trailing = bytes.clone();
        trailing.push(0);
        for reply in [
            FILLS.encode(&pair)?,
            FILLS.encode(&four)?,
            FILLS.encode(&Batch::Three(2, [a, b, a]))?,
            FILLS.encode(&Batch::Three(1, [b, a, a]))?,
            FILL.encode(&(1, a))?,
            bytes[..bytes.len() - 1].to_vec(),
            trailing,
        ] {
            state.pending = 3;
            state.settle(Outcome::Reply(reply));
            assert_eq!((state.confirmed, state.pending), (0, 0));
        }
        state.pending = 3;
        state.settle(Outcome::Reply(bytes));
        assert_eq!((state.confirmed, state.pending), (3, 0));
        Ok(())
    })
}
