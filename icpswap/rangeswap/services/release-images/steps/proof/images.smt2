; Scalar projection of immutable release slots and one upload session.
; A declared hash is 1 for the matching image or 2 for another image.
; The page count is 1..8. For each page the host enforces its exact length.
(declare-datatype State
 ((Book (ready Int) (high Int) (holder Int) (claim Int) (pages Int) (seen Int)
        (seal Int) (current Int) (version Int) (cleared Int) (first Int))))
(declare-datatype Action
 ((Request (kind Int) (id Int) (actor Int) (hash Int) (total Int)
           (index Int) (flag Int) (number Int))))

(define-fun Empty () State (Book 0 0 0 0 0 0 0 0 0 0 0))
(define-fun Open () State (Book 1 0 0 0 0 0 0 0 0 0 0))
(define-fun Initial ((s State)) Bool (= s Empty))
(define-fun Max () Int 18446744073709551615)
(define-fun Live ((s State)) Bool (> (holder s) 0))
(define-fun Invariant ((s State)) Bool
 (and (or (= s Empty) (= (ready s) 1))
      (<= 0 (high s) Max)
      (<= 0 (cleared s) (high s))
      (<= 0 (version s) 16)
      (<= (version s) (current s) (high s))
      (<= 0 (first s) (current s))
      (= (= (first s) 0) (= (version s) 0))
      (= (= (current s) 0) (= (version s) 0))
      (=> (> (cleared s) 0) (and (distinct (cleared s) (first s)) (distinct (cleared s) (current s))))
      (ite (Live s)
        (and (<= 1 (holder s) 2) (<= 1 (claim s) 2)
             (<= 1 (seen s) (pages s) 8) (<= 0 (seal s) 1)
             (< (version s) 16)
             (< (cleared s) (high s)) (< (current s) (high s)))
        (and (= 0 (holder s)) (= 0 (claim s)) (= 0 (pages s))
             (= 0 (seen s)) (= 0 (seal s))))))
(define-fun Complete ((s State)) Bool
 (=> (= (seal s) 1) (and (= (claim s) 1) (= (seen s) (pages s)) (Live s))))
(define-fun Safety ((s State)) Bool
 (and (Complete s)
      (=> (Live s) (> (high s) (current s)))
      (=> (> (cleared s) 0) (distinct (cleared s) (current s)))
      (=> (> (version s) 0) (> (first s) 0))))

(define-fun Enabled ((s State) (a Action)) Bool true)
(define-fun Setup ((s State) (a Action) (t State)) Bool
 (and (= (kind a) 0) (= (actor a) 4) (= (ready s) 0)))
(define-fun Start ((s State) (a Action) (t State)) Bool
 (and (= (ready s) 1) (= (kind a) 1) (not (Live s))
      (< (version s) 16) (<= 1 (actor a) 2) (<= 1 (hash a) 2)
      (<= 1 (total a) 8) (= (index a) 0)
      (= (id a) (+ (high s) 1)) (<= (id a) Max)))
(define-fun Bound ((s State) (a Action)) Bool
 (and (Live s) (= (high s) (id a)) (= (holder s) (actor a)) (= (seal s) 0)))
(define-fun Append ((s State) (a Action) (t State)) Bool
 (and (= (kind a) 2) (Bound s a) (= (hash a) (claim s))
      (= (total a) (pages s)) (= (index a) (seen s)) (< (seen s) (pages s))))
(define-fun Seal ((s State) (a Action) (t State)) Bool
 (and (= (kind a) 3) (Bound s a) (= (claim s) 1) (= (pages s) (seen s))))
(define-fun Clear ((s State) (a Action) (t State)) Bool
 (and (= (kind a) 4) (Live s) (= (id a) (high s))
      (or (= (actor a) 3) (= (actor a) (holder s)))
      (= (index a) (seen s)) (= (flag a) (seal s))))
(define-fun Publish ((s State) (a Action) (t State)) Bool
 (and (= (kind a) 5) (= (seal s) 1) (= (actor a) 3) (= (id a) (high s))
      (= (hash a) (claim s)) (= (number a) (+ (version s) 1))))
(define-fun Reject ((s State) (a Action) (t State)) Bool
 (not (or (Setup s a t) (Start s a t) (Append s a t) (Seal s a t) (Clear s a t) (Publish s a t))))
(define-fun Begin ((s State) (a Action)) State
 (Book 1 (id a) (actor a) (hash a) (total a) 1 0 (current s) (version s) (cleared s) (first s)))
(define-fun Progress ((s State) (n Int) (f Int)) State
 (Book 1 (high s) (holder s) (claim s) (pages s) n f (current s) (version s) (cleared s) (first s)))
(define-fun Discard ((s State)) State
 (Book 1 (high s) 0 0 0 0 0 (current s) (version s) (high s) (first s)))
(define-fun Promote ((s State)) State
 (Book 1 (high s) 0 0 0 0 0 (high s) (+ (version s) 1) (cleared s)
       (ite (= (version s) 0) (high s) (first s))))
(define-fun Next ((s State) (a Action) (t State)) Bool
 (= t (ite (Setup s a t) Open
      (ite (Start s a t) (Begin s a)
      (ite (Append s a t) (Progress s (+ (seen s) 1) 0)
      (ite (Seal s a t) (Progress s (seen s) 1)
      (ite (Clear s a t) (Discard s)
      (ite (Publish s a t) (Promote s) s))))))))

; A separate dispatch tree rejects stale identities before operation guards.
(define-fun Expected ((s State) (a Action)) State
 (ite (= (kind a) 0)
   (ite (and (= (actor a) 4) (= s Empty)) Open s)
 (ite (= (ready s) 0) s
 (ite (not (Live s))
   (ite (and (= (kind a) 1) (= (index a) 0) (<= 1 (actor a) 2) (< (high s) Max)
             (<= 1 (hash a) 2) (<= 1 (total a) 8) (< (version s) 16)
             (= (id a) (+ 1 (high s)))) (Begin s a) s)
 (ite (not (= (high s) (id a))) s
 (ite (= (kind a) 4)
   (ite (and (or (= (actor a) (holder s)) (= (actor a) 3))
             (= (seal s) (flag a)) (= (index a) (seen s))) (Discard s) s)
 (ite (= (seal s) 1)
   (ite (and (= (kind a) 5) (= (actor a) 3) (= (hash a) 1)
             (= (number a) (+ 1 (version s)))) (Promote s) s)
 (ite (distinct (actor a) (holder s)) s
 (ite (= (pages s) (seen s))
   (ite (and (= (kind a) 3) (= (claim s) 1)) (Progress s (seen s) 1) s)
   (ite (and (= (kind a) 2) (= (claim s) (hash a)) (= (total a) (pages s))
             (= (index a) (seen s))) (Progress s (+ 1 (seen s)) 0) s))))))))))

(define-fun ExactApproval ((s State) (a Action) (t State)) Bool
 (=> (distinct (current t) (current s))
     (and (= (actor a) 3) (= (kind a) 5) (= (id a) (high s)) (= (hash a) 1)
          (= (current t) (high s)) (= (number a) (version t)) (= (seal s) 1)
          (= (seen s) (pages s)) (= (version t) (+ 1 (version s))))))
(define-fun KeepApprovals ((s State) (a Action) (t State)) Bool
 (and (>= (high t) (high s)) (>= (current t) (current s)) (>= (version t) (version s))
      (=> (> (version s) 0) (= (first t) (first s)))
      (=> (Clear s a t) (and (= (current t) (current s)) (= (version t) (version s))
                              (= (cleared t) (id a)) (not (Live t)) (= (seal t) 0)))))
(define-fun OwnerBound ((s State) (a Action) (t State)) Bool
 (=> (and (Live s) (Live t) (distinct s t))
     (and (= (high s) (id a)) (= (holder s) (actor a)) (= (holder s) (holder t))
          (= (claim s) (claim t)) (<= (seen s) (seen t)))))
(define-fun RefusalFrame ((s State) (a Action) (t State)) Bool
 (=> (Reject s a t) (= s t)))
