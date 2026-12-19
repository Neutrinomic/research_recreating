; QF_LIA projection used at every new continuation, expressed in chain records.
; A leg has <=4 attempts (assign/send/finish) plus one manual return.
; Epoch invalidation consumes an assignment and a no-send completion instead.
(set-logic QF_LIA)
(define-fun limit () Int 4000000)
; Literal multipliers keep Z3 in linear integer logic.
(define-fun leg () Int (+ (* 4 3) 1))
(define-fun ordinary () Int (+ 3 (* 2 leg) 1))
(define-fun terminal () Int (+ 1 leg))
(define-fun exits () Int (* 2 4096 8))
(define-fun positions () Int 64)
(define-fun background () Int (+ (* 1024 (+ 1 (* 2 384))) (* 2 150000) 1))
(define-fun reserve () Int (+ background (* 30 positions) (* 14 exits)))
(define-fun hard () Int (+ 1000000 positions exits))
(declare-const used Int)
(declare-const rows Int)
(declare-const pending Int)
(declare-const remaining Int)
(declare-const due Int)
(declare-const held Int)
(assert (and (>= used 0) (>= rows 0) (>= pending 0) (<= pending rows)
             (>= remaining 0) (<= remaining exits) (>= held 0) (<= held positions)
             (>= due 0) (<= due background)))
; Legacy prefix, including all its worst-case effects and terminal exits.
(push)
(assert (or (distinct 30 ordinary) (distinct 14 terminal) (> (+ reserve (* 30 32768)) limit)
            (> (* 4000000 (+ 2048 952)) 12000000000)
            (>= (* 1000000 1000000000000) 18446744073709551616)
            (>= hard 1073741824)))
(check-sat)
(pop)
; Take a cut immediately before the last continued ordinary admission.
; All further slots/writes are covered, irrespective of how long the old
; obligations have been open. A future ordinary admission takes a new cut.
(push)
(assert (< rows 1000000))
(assert (<= (+ used reserve (* 30 (+ pending 1))) limit))
(assert (or (> (+ used (* 30 (+ 1 pending held)) (* 14 remaining) due) limit)
            (> (+ rows 1 held remaining) hard)))
(check-sat)
(pop)
; A control with the pending term removed must be satisfiable.
(push)
(assert (and (>= rows 32768) (< rows 1000000) (>= used rows) (> pending 0)))
(assert (<= (+ used reserve ordinary) limit))
(assert (> (+ used (* 30 (+ 1 pending held)) (* 14 remaining) due) limit))
(check-sat)
(pop)
; A historical tail consumes one withdrawal right or removes one position
; per slot. The original maximum accepted ID retains enough space for every
; remaining obligation, even for an account which owns all the positions.
(push)
(assert (>= rows 32768))
(assert (<= (+ rows held remaining) (+ 32768 positions exits)))
(assert (> (+ held remaining) (- (+ 32768 positions exits) rows)))
(check-sat)
(pop)
; An admitted ordinary ID leaves headroom for all 64 positions and both
; eight-attempt tails. One close consumes one ID and removes one obligation.
(declare-const high Int)
(declare-const ownerRights Int)
(assert (and (>= high 0) (>= ownerRights 0) (<= ownerRights 16)))
(push)
(assert (and (<= high (- 18446744073709551615 80))
             (> (+ high held ownerRights) 18446744073709551615)))
(check-sat)
(pop)
(push)
(assert (and (> held 0) (<= (+ high held ownerRights) 18446744073709551615)
             (> (+ high 1 (- held 1) ownerRights) 18446744073709551615)))
(check-sat)
(pop)
