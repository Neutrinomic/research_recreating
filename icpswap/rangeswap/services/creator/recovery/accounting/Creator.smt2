; Creator registry J15/J16. Integer atoms, all owners, one manager ledger.
; Check a single arbitrary transition under an inductive global invariant.
; Columns in inv and step are in the same order. See README for the mapping.
(set-logic QF_LIA)
(define-fun limit () Int 32768)
(define-fun cap () Int 1000000000000)
(define-fun maxFee () Int 1000000000)
(define-fun u64 () Int 18446744073709551615)
(define-fun word ((x Int)) Bool (<= 0 x u64))

; n = count of staging and allowance admissions including refusals.
; v = physical registry default account. u = unrelated incoming surplus.
; f = free. r = ready rights. h = held rights. e = gross earned.
; i = uncommitted funding net. c = committed funding awaiting credit.
; w = unpaid creator reservations. d = paid but awaiting registry confirmation.
; x = gross creator withdrawals confirmed since initialization.
; a = unpaid treasury. b = treasury committed on ledger, unconfirmed locally.
; p = confirmed gross treasury spend.
(define-fun inv ((n Int) (v Int) (u Int) (f Int) (r Int) (h Int) (e Int)
                 (i Int) (c Int) (w Int) (d Int) (x Int) (a Int) (b Int) (p Int)) Bool
  (and (<= 0 n limit) (<= 0 u) (<= 0 v)
       (word f) (word r) (word h) (word e) (word i) (word c) (word w)
       (word d) (word x) (word a) (word b) (word p)
       ; No reuse of an atom already discharged or awaiting credit.
       (<= (+ f r h e i c w d x) (* cap n))
       (<= (+ a b p) e)
       ; Only ledger movements change the physical balance.
       (= v (- (+ u f r h e c w) b p))))

(declare-const n Int)
(declare-const v Int)
(declare-const u Int)
(declare-const f Int)
(declare-const r Int)
(declare-const h Int)
(declare-const e Int)
(declare-const i Int)
(declare-const c Int)
(declare-const w Int)
(declare-const d Int)
(declare-const x Int)
(declare-const a Int)
(declare-const b Int)
(declare-const p Int)
(define-fun pre () Bool (inv n v u f r h e i c w d x a b p))
(define-fun step ((dn Int) (dv Int) (du Int) (df Int) (dr Int) (dh Int) (de Int)
                  (di Int) (dc Int) (dw Int) (dd Int) (dx Int) (da Int) (db Int) (dp Int)) Bool
  (inv (+ n dn) (+ v dv) (+ u du) (+ f df) (+ r dr) (+ h dh) (+ e de)
       (+ i di) (+ c dc) (+ w dw) (+ d dd) (+ x dx) (+ a da) (+ b db) (+ p dp)))

(declare-const gross Int)
(declare-const fee Int)
(declare-const price Int)
(declare-const today Int)
(define-fun net () Int (- gross fee))
(define-fun feeOK () Bool (<= 0 fee maxFee))
(define-fun positive () Bool (and feeOK (> gross fee)))
(define-fun staged () Bool (and positive (< n limit) (<= gross cap)))
(define-fun pulled () Bool (and positive (< n limit) (<= net cap)))
(define-fun outgoing () Bool (and positive (word gross)))
(define-fun priced () Bool (and (<= 1 price cap) (<= 1 today cap)))
(define-fun idle () Bool (= (+ i c w d a b) 0))
(define-fun spend () Bool
  (and idle outgoing (word v) (<= gross (- e p)) (>= (- v gross) (+ f r h))))
(define-fun empty () Bool (= (+ n v u f r h e i c w d x a b p) 0))

; Proofs negate the property. Witnesses and controls require an example.
(echo "proof base")
(push)
(assert (not (inv 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0)))
(check-sat)
(pop)
(assert pre)

; Deltas in order: n v u f r h e i c w d x a b p.

(define-fun stage-ok () Bool (step 1 0 0 0 0 0 0 net 0 0 0 0 0 0 0))

(echo "proof stage")
(push)
(assert (and staged (not stage-ok)))
(check-sat)
(pop)

(echo "witness stage")
(push)
(assert (and staged stage-ok (and empty (= gross 14) (= fee 2) (= net 12))))
(check-sat)
(pop)

(define-fun pull-ok () Bool (step 1 0 0 0 0 0 0 net 0 0 0 0 0 0 0))

(echo "proof pull")
(push)
(assert (and pulled (not pull-ok)))
(check-sat)
(pop)

(echo "witness pull")
(push)
(assert (and pulled pull-ok (and empty (= gross 15) (= fee 3) (= net 12))))
(check-sat)
(pop)

(define-fun fund-refuse-ok () Bool (step 0 0 0 0 0 0 0 (- net) 0 0 0 0 0 0 0))

(echo "proof fund-refuse")
(push)
(assert (and (<= 1 net i) (not fund-refuse-ok)))
(check-sat)
(pop)

(echo "witness fund-refuse")
(push)
(assert (and (<= 1 net i) fund-refuse-ok true))
(check-sat)
(pop)

(define-fun fund-commit-ok () Bool (step 0 net 0 0 0 0 0 (- net) net 0 0 0 0 0 0))

(echo "proof fund-commit")
(push)
(assert (and (<= 1 net i) (not fund-commit-ok)))
(check-sat)
(pop)

(echo "witness fund-commit")
(push)
(assert (and (<= 1 net i) fund-commit-ok (and (= net 12) (= v 0) (= n 1) (= i 12))))
(check-sat)
(pop)

(define-fun fund-confirm-ok () Bool (step 0 0 0 net 0 0 0 0 (- net) 0 0 0 0 0 0))

(echo "proof fund-confirm")
(push)
(assert (and (<= 1 net c) (not fund-confirm-ok)))
(check-sat)
(pop)

(echo "witness fund-confirm")
(push)
(assert (and (<= 1 net c) fund-confirm-ok (and (= net 12) (= c 12) (= f 0) (= v 12))))
(check-sat)
(pop)

(define-fun issue-ok () Bool (step 0 0 0 (- price) price 0 0 0 0 0 0 0 0 0 0))

(echo "proof issue")
(push)
(assert (and (and priced (= price today) (<= price f)) (not issue-ok)))
(check-sat)
(pop)

(echo "witness issue")
(push)
(assert (and (and priced (= price today) (<= price f)) issue-ok (and (= price 12) (= f 12) (= r 0))))
(check-sat)
(pop)

(define-fun return-ok () Bool (step 0 0 0 price (- price) 0 0 0 0 0 0 0 0 0 0))

(echo "proof return")
(push)
(assert (and (and priced (<= price r)) (not return-ok)))
(check-sat)
(pop)

(echo "witness return")
(push)
(assert (and (and priced (<= price r)) return-ok (and (= price 12) (= today 17) (= r 12) (= f 0))))
(check-sat)
(pop)

(define-fun activate-ok () Bool (step 0 0 0 0 (- price) price 0 0 0 0 0 0 0 0 0))

(echo "proof activate")
(push)
(assert (and (and priced (<= price r)) (not activate-ok)))
(check-sat)
(pop)

(echo "witness activate")
(push)
(assert (and (and priced (<= price r)) activate-ok true))
(check-sat)
(pop)

(define-fun activate-refuse-ok () Bool (step 0 0 0 0 price (- price) 0 0 0 0 0 0 0 0 0))

(echo "proof activate-refuse")
(push)
(assert (and (and priced (<= price h)) (not activate-refuse-ok)))
(check-sat)
(pop)

(echo "witness activate-refuse")
(push)
(assert (and (and priced (<= price h)) activate-refuse-ok true))
(check-sat)
(pop)

(define-fun activate-confirm-ok () Bool (step 0 0 0 0 0 (- price) price 0 0 0 0 0 0 0 0))

(echo "proof activate-confirm")
(push)
(assert (and (and priced (<= price h)) (not activate-confirm-ok)))
(check-sat)
(pop)

(echo "witness activate-confirm")
(push)
(assert (and (and priced (<= price h)) activate-confirm-ok (and (= price 17) (= h 17) (= e 0) (= v 17))))
(check-sat)
(pop)

(define-fun withdraw-ok () Bool (step 0 0 0 (- gross) 0 0 0 0 0 gross 0 0 0 0 0))

(echo "proof withdraw")
(push)
(assert (and (and outgoing (<= gross f)) (not withdraw-ok)))
(check-sat)
(pop)

(echo "witness withdraw")
(push)
(assert (and (and outgoing (<= gross f)) withdraw-ok (and (= f 12) (= gross 12) (= fee 2) (= w 0))))
(check-sat)
(pop)

(define-fun withdraw-refuse-ok () Bool (step 0 0 0 gross 0 0 0 0 0 (- gross) 0 0 0 0 0))

(echo "proof withdraw-refuse")
(push)
(assert (and (and outgoing (<= gross w)) (not withdraw-refuse-ok)))
(check-sat)
(pop)

(echo "witness withdraw-refuse")
(push)
(assert (and (and outgoing (<= gross w)) withdraw-refuse-ok true))
(check-sat)
(pop)

(define-fun withdraw-commit-ok () Bool (step 0 (- gross) 0 0 0 0 0 0 0 (- gross) gross 0 0 0 0))

(echo "proof withdraw-commit")
(push)
(assert (and (and outgoing (<= gross w)) (not withdraw-commit-ok)))
(check-sat)
(pop)

(echo "witness withdraw-commit")
(push)
(assert (and (and outgoing (<= gross w)) withdraw-commit-ok (and (= w 12) (= v 12) (= gross 12) (= fee 2) (= net 10))))
(check-sat)
(pop)

(define-fun withdraw-confirm-ok () Bool (step 0 0 0 0 0 0 0 0 0 0 (- gross) gross 0 0 0))

(echo "proof withdraw-confirm")
(push)
(assert (and (and outgoing (<= gross d)) (not withdraw-confirm-ok)))
(check-sat)
(pop)

(echo "witness withdraw-confirm")
(push)
(assert (and (and outgoing (<= gross d)) withdraw-confirm-ok (and (= gross 12) (= d 12) (= v 0) (= x 0))))
(check-sat)
(pop)

(define-fun treasury-admit-ok () Bool (step 0 0 0 0 0 0 0 0 0 0 0 0 gross 0 0))

(echo "proof treasury-admit")
(push)
(assert (and spend (not treasury-admit-ok)))
(check-sat)
(pop)

(echo "witness treasury-admit")
(push)
(assert (and spend treasury-admit-ok (and (= r 12) (= h 17) (= f 9) (= e 17) (= v 55) (= gross 17) (= fee 2))))
(check-sat)
(pop)

(define-fun treasury-refuse-ok () Bool (step 0 0 0 0 0 0 0 0 0 0 0 0 (- gross) 0 0))

(echo "proof treasury-refuse")
(push)
(assert (and (and outgoing (<= gross a)) (not treasury-refuse-ok)))
(check-sat)
(pop)

(echo "witness treasury-refuse")
(push)
(assert (and (and outgoing (<= gross a)) treasury-refuse-ok true))
(check-sat)
(pop)

(define-fun treasury-commit-ok () Bool (step 0 (- gross) 0 0 0 0 0 0 0 0 0 0 (- gross) gross 0))

(echo "proof treasury-commit")
(push)
(assert (and (and outgoing (<= gross a)) (not treasury-commit-ok)))
(check-sat)
(pop)

(echo "witness treasury-commit")
(push)
(assert (and (and outgoing (<= gross a)) treasury-commit-ok true))
(check-sat)
(pop)

(define-fun treasury-confirm-ok () Bool (step 0 0 0 0 0 0 0 0 0 0 0 0 0 (- gross) gross))

(echo "proof treasury-confirm")
(push)
(assert (and (and outgoing (<= gross b)) (not treasury-confirm-ok)))
(check-sat)
(pop)

(echo "witness treasury-confirm")
(push)
(assert (and (and outgoing (<= gross b)) treasury-confirm-ok true))
(check-sat)
(pop)

(define-fun donation-ok () Bool (step 0 gross gross 0 0 0 0 0 0 0 0 0 0 0 0))

(echo "proof donation")
(push)
(assert (and (> gross 0) (not donation-ok)))
(check-sat)
(pop)

(echo "witness donation")
(push)
(assert (and (> gross 0) donation-ok true))
(check-sat)
(pop)

(define-fun loss-inspection-replay-ok () Bool (step 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0))

(echo "proof loss-inspection-replay")
(push)
(assert (and true (not loss-inspection-replay-ok)))
(check-sat)
(pop)

(echo "witness loss-inspection-replay")
(push)
(assert (and true loss-inspection-replay-ok (and (> d 0) (> c 0) (> b 0))))
(check-sat)
(pop)

; Bounds and consequences at every reachable state.

(echo "proof custody-floor")
(push)
(assert (< v (+ u f r h w c a)))
(check-sat)
(pop)

(echo "proof escrow-word")
(push)
(assert (not (word (+ r h))))
(check-sat)
(pop)

(echo "proof liabilities-word")
(push)
(assert (not (word (+ f r h w d c))))
(check-sat)
(pop)

(echo "proof funding-limit")
(push)
(assert (> (* cap limit) u64))
(check-sat)
(pop)

(echo "proof stage-pull-conversion")
(push)
(assert (and (or staged pulled) (or (not (word gross)) (not (word net)) (< net 1) (> net cap))))
(check-sat)
(pop)

(echo "proof outgoing-net")
(push)
(assert (and outgoing (or (not (word net)) (< net 1))))
(check-sat)
(pop)

(echo "proof treasury-floor")
(push)
(assert (and spend (< (- v gross) (+ u f r h))))
(check-sat)
(pop)

(echo "proof treasury-earnings")
(push)
(assert (and spend (or (not (word (+ p gross))) (> (+ p gross) e))))
(check-sat)
(pop)

(echo "proof post-commit-reserve")
(push)
(assert (and outgoing (<= gross w) (< (- v gross) (+ f r h))))
(check-sat)
(pop)

; Deliberate incorrect deltas or missing admission guards.

(echo "control credit-gross")
(push)
(assert (and (and (= c 12) (= gross 14) (= fee 2)) (not (step 0 0 0 gross 0 0 0 0 (- net) 0 0 0 0 0 0))))
(check-sat)
(pop)

(echo "control duplicate-credit")
(push)
(assert (and (and (= net 12) (= c 0) (= f 12)) (not (step 0 0 0 net 0 0 0 0 0 0 0 0 0 0 0))))
(check-sat)
(pop)

(echo "control release-after-pay")
(push)
(assert (and (and (= gross 12) (= d 12) (= v 0)) (not (step 0 0 0 gross 0 0 0 0 0 0 (- gross) 0 0 0 0))))
(check-sat)
(pop)

(echo "control hold-net-only")
(push)
(assert (and (and (= gross 12) (= fee 2) (= f 12)) (not (step 0 0 0 (- net) 0 0 0 0 0 gross 0 0 0 0 0))))
(check-sat)
(pop)

(echo "control refund-new-price")
(push)
(assert (and (and (= price 12) (= today 17) (= r 12)) (not (step 0 0 0 today (- price) 0 0 0 0 0 0 0 0 0 0))))
(check-sat)
(pop)

(echo "control double-disposition")
(push)
(assert (and (and (= price 17) (= h 17)) (not (step 0 0 0 price 0 (- price) price 0 0 0 0 0 0 0 0))))
(check-sat)
(pop)

(echo "control revenue-from-funding")
(push)
(assert (and (and (= net 12) (= c 12)) (not (step 0 0 0 net 0 0 net 0 (- net) 0 0 0 0 0 0))))
(check-sat)
(pop)

(echo "control premature-treasury")
(push)
(assert (and (and idle (= e 0) (= f 12) (= v 12) (= gross 12)) (not (step 0 0 0 0 0 0 0 0 0 0 0 0 gross 0 0))))
(check-sat)
(pop)

(echo "control spend-donation")
(push)
(assert (and (and idle (= v 17) (= u 17) (= gross 17)) (not (step 0 0 0 0 0 0 0 0 0 0 0 0 gross 0 0))))
(check-sat)
(pop)

(echo "control reuse-pending")
(push)
(assert (and (and (= a 17) (= e 17) (= gross 17)) (not (step 0 0 0 0 0 0 0 0 0 0 0 0 gross 0 0))))
(check-sat)
(pop)

(echo "control overflow-funding")
(push)
(assert (and (and (= n limit) (= f (* n cap)) (= net 1)) (not (step 0 0 0 0 0 0 0 net 0 0 0 0 0 0 0))))
(check-sat)
(pop)

(exit)
