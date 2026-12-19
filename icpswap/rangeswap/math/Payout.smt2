; One gross obligation in one asset. All values are mathematical integers.
; The phase records the pool's knowledge. The ledger can be ahead of it.
(declare-datatype Phase ((Reserved) (InFlight) (Unknown) (Delivered) (Released) (Dust)))
(declare-datatype Verdict ((Pending) (Paid) (Rejected)))
(declare-datatype Action ((Send) (Accept) (Decline) (Timeout) (Evidence)))
(declare-datatype State
  ((Leg (gross Int) (fee Int) (phase Phase) (peer Verdict)
        (held Int) (credited Int) (net Int) (charged Int) (calls Int))))

(define-fun Initial ((s State)) Bool
  (let ((g (gross s)) (f (fee s)))
    (and (>= g 0) (>= f 0)
         (= s (ite (> g f)
                   (Leg g f Reserved Pending g 0 0 0 0)
                   (Leg g f Dust Pending 0 g 0 0 0))))))
(define-fun outstanding ((s State)) Bool
  (or (= (phase s) InFlight) (= (phase s) Unknown)))

; All inputs are admitted. Stale and out-of-order events are harmless.
(define-fun Enabled ((s State) (a Action)) Bool true)
(define-fun Next ((s State) (a Action) (t State)) Bool
  (let ((g (gross s)) (f (fee s)) (p (phase s)) (v (peer s)))
    (= t
       (ite (and (= p Reserved) (= a Send))
            (Leg g f InFlight Pending g 0 0 0 (+ 1 (calls s)))
       (ite (and (= p InFlight) (= a Timeout))
            (Leg g f Unknown v g 0 0 0 1)
       (ite (and (outstanding s) (= v Pending) (or (= a Accept) (= a Decline)))
            (Leg g f p (ite (= a Accept) Paid Rejected) g 0 0 0 1)
       (ite (and (outstanding s) (= a Evidence) (= v Paid))
            (Leg g f Delivered Paid 0 0 (- g f) f 1)
       (ite (and (outstanding s) (= a Evidence) (= v Rejected))
            (Leg g f Released Rejected 0 g 0 0 1)
            s))))))))

(define-fun Invariant ((s State)) Bool
  (let ((g (gross s)) (f (fee s)) (p (phase s)) (v (peer s)))
    (and (>= g 0) (>= f 0)
         (= (= p Dust) (<= g f))
         (= (calls s) (ite (or (= p Dust) (= p Reserved)) 0 1))
         (=> (= (calls s) 0) (= v Pending))
         (=> (= p Released) (= v Rejected))
         (=> (= p Delivered) (= v Paid))
         (= (held s) (ite (or (= p Reserved) (outstanding s)) g 0))
         (= (credited s) (ite (or (= p Dust) (= p Released)) g 0))
         (= (net s) (ite (= p Delivered) (- g f) 0))
         (= (charged s) (ite (= p Delivered) f 0)))))
(define-fun Safety ((s State)) Bool
  (and (= (gross s) (+ (held s) (credited s) (net s) (charged s)))
       (>= (net s) 0) (>= (credited s) 0) (>= (held s) 0) (>= (charged s) 0)
       (<= 0 (calls s) 1)
       (=> (= (peer s) Paid) (= (credited s) 0))
       (=> (= (phase s) Unknown) (= (held s) (gross s)))
       (=> (<= (gross s) (fee s)) (and (= (credited s) (gross s)) (= (calls s) 0)))))
(define-fun Immutable ((s State) (a Action) (t State)) Bool
  (and (= (gross s) (gross t)) (= (fee s) (fee t))
       (=> (or (= (phase s) Dust) (= (phase s) Released) (= (phase s) Delivered)) (= t s))))

; Each predicate constrains a step on a single path from Initial.
(define-fun AtFee ((s State) (a Action) (t State)) Bool
  (and (= (gross s) (fee s)) (> (fee s) 0) (= a Send) (= (phase t) Dust)))
(define-fun FreeLedger ((s State) (a Action) (t State)) Bool
  (and (= (fee s) 0) (= (phase t) InFlight)))
; Exercise the partial-fill refund from A4 + A8 in the path witnesses only.
(define-fun Sent ((s State) (a Action) (t State)) Bool
  (and (= (gross s) 985) (= (fee s) 2) (= (phase t) InFlight)))
(define-fun Lost ((s State) (a Action) (t State)) Bool (= a Timeout))
(define-fun Landed ((s State) (a Action) (t State)) Bool (and (= a Accept) (= (peer t) Paid)))
(define-fun Denied ((s State) (a Action) (t State)) Bool (and (= a Decline) (= (peer t) Rejected)))
(define-fun Confirmed ((s State) (a Action) (t State)) Bool
  (and (= a Evidence) (= (phase t) Delivered) (> (net t) 0)))
(define-fun Restored ((s State) (a Action) (t State)) Bool
  (and (= a Evidence) (= (phase t) Released) (= (credited t) (gross s))))
(define-fun Replay ((s State) (a Action) (t State)) Bool (and (= a Evidence) (= s t)))
