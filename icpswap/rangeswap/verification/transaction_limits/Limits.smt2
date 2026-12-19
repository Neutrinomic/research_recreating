; Linear induction checks for the J20 completion index, local Z3.
; S predicates ask for a violation (unsat), W boundaries and C controls ask
; for an example (sat). See BOUNDS.md for scope, assumptions and expected log.
(set-logic QF_LIA)

(define-fun u32 () Int 4294967295)
(define-fun limit () Int 100)
(define-fun exits () Int (* 4096 2 8))
(define-fun renewals () Int (+ (* 4096 2 8) 65536))
(define-fun cap () Int (+ 1000000 10000 exits renewals))
(define-fun records () Int (+ 4000000 (* 4 renewals)))
(define-fun record-bytes () Int 3000)
(define-fun rechain-bytes () Int 13572864000)

; N/M immutable cut sizes. n/c admitted/completed. s/i scanned/indexed.
; l unscanned old slots that settled after the cut. a acknowledgements.
; p cardinality of pending map, excluding unmapped old completions.
(declare-const N Int)
(declare-const M Int)
(declare-const n Int)
(declare-const c Int)
(declare-const s Int)
(declare-const i Int)
(declare-const l Int)
(declare-const a Int)
(declare-const p Int)
(define-fun visible ((cc Int) (ss Int) (ii Int)) Int (ite (= ss N) cc ii))
(define-fun unseen ((ss Int) (ii Int) (ll Int)) Int
  (- (- N ss) (- M ii) ll))
(define-fun other ((nn Int) (cc Int) (ss Int) (ii Int) (ll Int)) Int
  (- (+ (- ss ii) (- nn N)) (- cc M ll)))
(define-fun inv ((nn Int) (cc Int) (ss Int) (ii Int) (ll Int) (aa Int) (pp Int)) Bool
  (and (<= 0 M N nn cap) (<= M cc nn)
       (<= 0 ii ss N) (<= ii M) (<= 0 ll (- cc M))
       (>= (unseen ss ii ll) 0) (>= (other nn cc ss ii ll) 0)
       (<= 0 aa (visible cc ss ii)) (= pp (- (+ ii (- cc M)) aa))))
(define-fun v () Int (visible c s i))
(define-fun mapped () Int (+ i (- c M)))
(define-fun ready () Int (- v a))
(define-fun unindexed () Int (- M i))
(define-fun hidden () Int (- c M))
(define-fun next-ok ((nn Int) (cc Int) (ss Int) (ii Int) (ll Int) (aa Int) (pp Int)) Bool
  (and (inv nn cc ss ii ll aa pp) (<= v (visible cc ss ii))))

(echo "S01: initialization with any valid cut, including an empty installation")
(push)
(assert (<= 0 M N cap))
(assert (not (inv N M 0 0 0 0 0)))
(check-sat)
(pop)

(assert (inv n c s i l a p))

(echo "S02: physical capacity, widths, public and stored counts")
(push)
(assert (not (and (= cap 1206608) (= records 4524288)
                  (= (* record-bytes records) rechain-bytes)
                  (< (+ cap limit) u32) (< (* cap 4) u32)
                  (<= 0 v mapped c n) (<= 0 ready p mapped)
                  (= (- c a) (+ unindexed p))
                  (= (- n c) (+ (unseen s i l) (other n c s i l)))
                  (ite (= s N)
                       (and (= i M) (= l 0) (= v c) (= p ready))
                       (and (= v i) (= p (+ ready hidden)))))))
(check-sat)
(pop)

(echo "S03: direct or deferred fresh admission")
(push)
(declare-const done Int)
(assert (and (< n cap) (<= 0 done 1)))
(assert (not (next-ok (+ n 1) (+ c done) s i l a (+ p done))))
(check-sat)
(pop)

(echo "S04: first settlement of a pending slot, live sequence outside cut")
(push)
(declare-const mark Int)
(assert (or (and (= mark 1) (> (unseen s i l) 0))
            (and (= mark 0) (> (other n c s i l) 0))))
(assert (not (and (next-ok n (+ c 1) s i (+ l mark) a (+ p 1))
                  (<= 1 (+ c 1) n) (> (+ c 1) M))))
(check-sat)
(pop)

; Width = old settlements + marked settlements + unresolved slots.
(declare-const b Int)
(declare-const m Int)
(declare-const u Int)
(define-fun width () Int (+ b m u))
(define-fun scan () Bool
  (and (<= 0 b unindexed) (<= 0 m l) (<= 0 u (unseen s i l))
       (<= 0 width limit)))
(echo "S05: mixed historical batch including zero and final reveal")
(push)
(assert scan)
(assert (not (and (next-ok n c (+ s width) (+ i b) (- l m) a (+ p b))
                  (<= (+ s width) N)
                  (=> (> b 0) (<= 1 (+ i 1) (+ i b) M)))))
(check-sat)
(pop)

; Duplicate echoes and retries consume only their new distinct visible IDs.
(declare-const echoes Int)
(declare-const fresh Int)
(define-fun ack () Bool
  (and (<= 0 echoes limit) (<= 0 fresh echoes) (<= fresh ready)))
(echo "S06: sparse ACK count, including no-op, duplicate and replay")
(push)
(assert ack)
(assert (not (and (next-ok n c s i l (+ a fresh) (- p fresh))
                  (= (- p ready) (- (- p fresh) (- ready fresh)))
                  (<= 0 (+ a fresh) v))))
(check-sat)
(pop)

; An ordinal k at pending rank r can move left by exactly the number
; of distinct lower pending IDs removed. It cannot change its sequence.
(declare-const k Int)
(declare-const r Int)
(declare-const below Int)
(define-fun survivor () Bool
  (and ack (<= 1 k v) (<= 1 r ready) (<= r k) (<= (- ready r) (- v k))
       (<= 0 below (- r 1)) (<= 0 (- fresh below) (- ready r))))
(echo "S07: any surviving sparse pending ID retains a valid rank")
(push)
(assert survivor)
(assert (not (and (<= 1 (- r below) (- ready fresh)) (<= (- r below) k)
                  (<= (- (- ready fresh) (- r below)) (- v k))
                  (=> (= r 1) (= (- r below) 1)))))
(check-sat)
(pop)

(declare-const after Int)
(declare-const requested Int)
(define-fun take () Int (ite (< requested limit) requested limit))
(define-fun end () Int (ite (< (+ s take) N) (+ s take) N))
(echo "S08: arbitrary u32 cursor and clamped reads and physical scans")
(push)
(assert (and (<= 0 after u32) (<= 0 requested u32)))
(assert (not (and (<= 0 take limit) (<= s end N) (<= (- end s) limit)
                  (<= (+ s take) u32)
                  (=> (< after v) (<= 1 (+ after 1) v))
                  (=> (and (< s N) (> requested 0)) (> end s))
                  (=> (= requested 0) (= end s))
                  (<= (* 12066 limit) (- cap 1)) (<= cap (* 12067 limit)))))
(check-sat)
(pop)

; Payload in stored map keys and values only. Excludes B-tree nodes,
; pointers, alignment between arrays, free capacity and allocator overhead.
(declare-const market-rows Int)
(declare-const lp-rows Int)
(define-fun payload () Int
  (+ (* 8 mapped) (* 8 p) (* 5 l) (* 68 market-rows) (* 116 lp-rows)))
(echo "S09: conservative payload bound even with all tail rows unacknowledged")
(push)
(assert (and (<= 0 market-rows n) (<= 0 lp-rows n)))
(assert (not (and (<= 0 payload (* 205 n)) (<= payload 247354640))))
(check-sat)
(pop)

; Fixed-width DTOs via serde Postcard, each option present, all integers
; use their widest encodings, vector counts < 128, empty extension block.
; Typed endpoints use evolve::encode_payload, not named-method frames.
(define-fun head () Int 1)
(define-fun principal () Int (+ 1 29))
(define-fun leg () Int (+ 3 (* 6 10) 1 1 24))
(define-fun market () Int (+ (* 3 5) 1 (* 3 10) 1 (* 2 10)))
(define-fun pair () Int (* 2 10))
(define-fun lp-commit () Int
  (+ principal (* 3 5) (* 2 (+ 1 (* 2 10))) 1 (* 8 10) (* 2 (+ 1 pair))))
(define-fun lp () Int
  (+ 2 1 (* 3 5) (* 7 10) principal 1 (* 2 10) 1 lp-commit))
(define-fun detail () Int
  (+ principal (* 11 10) 4 5 1 32 (* 3 leg) 1 market 1 lp))
(define-fun txn () Int (+ (* 2 5) detail))
(define-fun state () Int (+ (* 3 principal) 10 (* 7 5) 1))
; Explicit numeral keeps QF_LIA linear in count. S10 checks this width.
(define-fun row-width () Int 878)
(define-fun ack-bytes ((count Int)) Int (+ head principal 10 1 (* row-width count)))
(define-fun page-bytes ((count Int)) Int (+ head state 1 (* row-width count)))
(define-fun bytes-allowance () Int (* 96 1024))
(echo "S10: wire envelope through 100 rows plus a maximum-width 101-row echo")
(push)
(assert (<= 0 echoes limit))
(assert (not (and (= txn row-width) (= state 136) (<= (page-bytes echoes) 87938)
                  (<= (ack-bytes echoes) 87842) (= (ack-bytes 101) 88720)
                  (= (ack-bytes 112) 98378) (< (ack-bytes 111) bytes-allowance (ack-bytes 112))
                  (< (page-bytes 101) bytes-allowance 2097152))))
(check-sat)
(pop)

; Non-root nodes have at least five entries at quiescence. The root
; is allowed to be empty. A non-leaf root has at least two children,
; other internal nodes at least six. A tree has total-1 edges.
(declare-const entries Int)
(declare-const total Int)
(declare-const internal Int)
(define-fun nodes-max () Int 241322)
(define-fun internal-max () Int 40220)
(echo "S11: uniform B-tree occupancy bounds, including an empty leaf")
(push)
(assert (and (<= 0 entries n) (<= 0 internal total)
             (<= (* 5 (- total 1)) entries)
             (=> (> internal 0) (<= (+ 2 (* 6 (- internal 1))) (- total 1)))))
(assert (not (and (<= total nodes-max) (<= internal internal-max))))
(check-sat)
(pop)

; Apply S11 separately to each map. Class strides include unfilled keys
; within nodes. Span costs charge a whole slab to each node, even when
; many nodes actually occupy the same slab.
(declare-const t1 Int)
(declare-const t2 Int)
(declare-const t3 Int)
(declare-const t4 Int)
(declare-const t5 Int)
(declare-const j1 Int)
(declare-const j2 Int)
(declare-const j3 Int)
(declare-const j4 Int)
(declare-const j5 Int)
(define-fun bound ((t Int) (j Int)) Bool
  (and (<= 0 j t nodes-max) (<= j internal-max)))
(define-fun class-live () Int
  (+ (* 104 (+ t1 t2)) (* 104 (+ j1 j2))
     (* 72 t3) (* 104 j3)
     (* 768 t4) (* 128 j4) (* 1408 t5)))
(define-fun span-live () Int
  (+ (* 256 (+ t1 t2 t3)) (* 256 (+ j1 j2 j3))
     (* 2048 t4) (* 4096 t5)))
(echo "S12: maximum live size-class charge and slab spans under the pinned geometry")
(push)
(assert (and (bound t1 j1) (bound t2 j2) (bound t3 j3)
             (bound t4 j4) (bound t5 j5)))
(assert (not (and (<= 0 class-live 610383632)
                  (<= class-live span-live 1698906624))))
(check-sat)
(pop)

; Data::project_pending only refreshes on a changed leg state. Decision 0
; is a fresh empty slot. In a retained admitted row, PENDING (1) requires
; unresolved funding. State 3 is a presentation status, never persisted.
(declare-const d0 Int)
(declare-const f0 Int)
(declare-const o0 Int)
(declare-const r0 Int)
(declare-const d1 Int)
(declare-const f1 Int)
(declare-const o1 Int)
(declare-const r1 Int)
(define-fun stored ((x Int)) Bool (and (<= 0 x 8) (distinct x 3)))
(define-fun open ((x Int)) Bool (or (= x 1) (= x 2) (= x 7) (= x 8)))
(define-fun unresolved ((d Int) (f Int) (o Int) (r Int)) Bool
  (or (<= d 1) (open f) (open o) (open r)))
(define-fun old () Bool
  (and (<= 0 d0 7) (stored f0) (stored o0) (stored r0)
       (=> (= d0 0) (= f0 o0 r0 0)) (=> (= d0 1) (open f0))))
(define-fun newer () Bool
  (and (<= 1 d1 7) (stored f1) (stored o1) (stored r1)))
(define-fun changed () Bool
  (or (distinct f0 f1) (distinct o0 o1) (distinct r0 r1)))
(define-fun open-before () Bool (and (> d0 0) (unresolved d0 f0 o0 r0)))
(define-fun open-after () Bool (unresolved d1 f1 o1 r1))
(define-fun index-after () Bool (ite changed open-after open-before))
(echo "S13: pending index equivalence for first insert and retained row updates")
(push)
(assert (and old newer (=> (= d1 1) (open f1))))
(assert (distinct index-after open-after))
(check-sat)
(pop)

(echo "W01: sequence 3 survives 100 echoes after one lower ID already acknowledged")
(push)
(assert (and (= s N) (= n 3) (= c 3) (= a 1) (= k 3) (= r 2)
             (= fresh 1) (= below 1) (= echoes 100) survivor))
(check-sat)
(pop)

(echo "W02: last full scan batch with all three slot classes at capacity")
(push)
(assert (and (= n cap) (= N cap) (= s (- N 100)) (= b 98) (= m 1) (= u 1)
             (= c (- cap 1)) scan))
(check-sat)
(pop)

(echo "W03: all current slots visible and 100 fresh ACKs")
(push)
(assert (and (= n cap) (= v cap) (= fresh 100) ack))
(check-sat)
(pop)

(echo "W04: a fee hold remains unresolved next to a released leg")
(push)
(assert (and old newer (= d1 7) (= f1 0) (= o1 7) (= r1 5) index-after))
(check-sat)
(pop)

(echo "W05: funding denied and released leaves the pending index")
(push)
(assert (and old newer (= d0 1) (= f0 2) (= o0 r0 0) open-before
             (= d1 4) (= f1 5) (= o1 r1 0) (not index-after)))
(check-sat)
(pop)

(echo "C01: replacing the reserved cut with the indexed count collides")
(push)
(assert (and (< i M) (< c n) (<= (+ i 1) M)))
(check-sat)
(pop)

(echo "C02: using pending map length as public pending misses a cut row")
(push)
(assert (and (= s 0) (= c n) (= p 0) (> (- c a) 0)))
(check-sat)
(pop)

(echo "C03: duplicate echoes charged twice breach the count invariant")
(push)
(assert (and ack (= v 1) (= fresh 1) (= echoes 2)
             (not (inv n c s i l (+ a echoes) (- p echoes)))))
(check-sat)
(pop)

(echo "C04: omitting a late marker can make scanned/new count negative")
(push)
(assert (and (> (unseen s i l) 0)
             (not (inv n (+ c 1) s i l a (+ p 1)))))
(check-sat)
(pop)

(echo "C05: counting a marked slot in the historical prefix can overfill it")
(push)
(assert (and scan (> m 0)
             (not (inv n c (+ s width) (+ i b m) (- l m) a (+ p b m)))))
(check-sat)
(pop)

(echo "C06: a single additional Rechain record at the budget edge overflows")
(push)
(assert (and (= n cap) (= v cap) (= a 0) (> (* record-bytes (+ records 1)) rechain-bytes)))
(check-sat)
(pop)

(echo "C07: 101 exact echoes can fit the byte envelope while exceeding the row limit")
(push)
(assert (and (= echoes 101) (= fresh 101) (<= fresh ready) (not ack)
             (< (ack-bytes echoes) bytes-allowance)))
(check-sat)
(pop)

(echo "C08: computing start before checking an arbitrary cursor can wrap")
(push)
(assert (and (<= 0 after u32) (>= after v) (> (+ after 1) u32)))
(check-sat)
(pop)
(echo "C09: pending funding without a live funding leg bypasses the index")
(push)
(assert (and old newer (= d0 0) (= d1 1) (distinct index-after open-after)))
(check-sat)
(pop)

(echo "C10: ignoring a disputed payout exposes a premature terminal row")
(push)
(assert (and old newer (= d1 2) (= f1 4) (= o1 8) (= r1 5) index-after
             (not (or (<= d1 1) (open f1) (<= 1 o1 2) (= o1 7) (open r1)))))
(check-sat)
(pop)
(exit)
