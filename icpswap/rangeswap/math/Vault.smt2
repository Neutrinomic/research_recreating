; J4/J7/J8/J17, one asset after funding. Ada has a locked trade and Bo
; may withdraw once. Either can spend unused funds any number of times.
; Atomic local steps, a fixed fee and honest final evidence are assumed.
; The peer verdict and wallet are physical facts, independent of phase.
(declare-datatype Terms ((Open (capital Int) (oldA Int) (oldB Int) (funding Int) (fee Int))))
(declare-datatype Phase ((Idle) (NoRefund) (Dust) (Reserved) (Delivered) (Released)))
(declare-datatype Verdict ((Pending) (Paid) (Rejected)))
(declare-datatype Account
  ((Book (free Int) (held Int) (gross Int) (spent Int) (phase Phase) (peer Verdict) (wallet Int))))
(declare-datatype State
  ((Vault (terms Terms) (locked Int) (fill Int) (inventory Int) (ada Account) (bo Account)
          (physical Int) (charged Int))))
(declare-datatype User ((Ada) (Bo)))
(declare-datatype Event ((Decide) (Withdraw) (Spend) (Accept) (Decline) (Resolve)))
(declare-datatype Action ((Do (who User) (event Event) (amount Int))))

(define-fun valid ((b Terms)) Bool
  (and (>= (capital b) 0) (>= (oldA b) 0) (>= (oldB b) 0) (> (funding b) (fee b)) (>= (fee b) 0)))
(define-fun opening ((b Terms)) Int (+ (capital b) (oldA b) (oldB b) (funding b)))
(define-fun Initial ((s State)) Bool
  (let ((b (terms s)))
    (and (valid b)
         (= s (Vault b (funding b) 0 (capital b)
                     (Book (oldA b) 0 0 0 Idle Pending 0)
                     (Book (oldB b) 0 0 0 Idle Pending 0) (opening b) 0)))))

; Install one account and the deltas to inventory, ledger balance and fees.
(define-fun update ((s State) (u User) (c Account) (trade Int) (debit Int) (cost Int)) State
  (Vault (terms s) (locked s) (fill s) (+ (inventory s) trade)
         (ite (= u Ada) c (ada s)) (ite (= u Bo) c (bo s))
         (- (physical s) debit) (+ (charged s) cost)))

; A fill of zero returns all funded input. Stale or invalid events stutter.
(define-fun Enabled ((s State) (a Action)) Bool true)
(define-fun Next ((s State) (a Action) (t State)) Bool
  (let ((u (who a)) (e (event a)) (n (amount a)) (f (fee (terms s))))
  (let ((c (ite (= u Ada) (ada s) (bo s))) (refund (- (locked s) n)))
  (let ((x (free c)) (r (held c)) (g (gross c)) (w (spent c)) (v (peer c))
        (pending (and (= (phase c) Reserved) (= (peer c) Pending)))
        (shortfall (ite (> n (free c)) (- n (free c)) 0)))
    (= t
       (ite (and (= e Decide) (= u Ada) (> (locked s) 0) (<= 0 n (locked s)))
            (Vault (terms s) 0 n (+ (inventory s) n)
                   (ite (> refund f)
                        (Book x refund refund w Reserved Pending 0)
                        (Book (+ x refund) 0 refund w (ite (= refund 0) NoRefund Dust) Pending 0))
                   (bo s) (physical s) (charged s))
       (ite (and (= e Withdraw) (= u Bo) (= (phase c) Idle) (> n f) (<= n x))
            (update s u (Book (- x n) n n w Reserved Pending 0) 0 0 0)
       ; Shortfall must be zero. The control lets a competing trade take it from the hold.
       (ite (and (= e Spend) (> n 0) (<= shortfall 0))
            (update s u (Book (- (+ x shortfall) n) (- r shortfall) g (+ w n)
                              (phase c) v (wallet c)) n 0 0)
       (ite (and pending (= e Accept))
            (update s u (Book x r g w Reserved Paid (- r f)) 0 r f)
       (ite (and pending (= e Decline))
            (update s u (Book x r g w Reserved Rejected 0) 0 0 0)
       (ite (and (= e Resolve) (= (phase c) Reserved) (distinct v Pending))
            (update s u (ite (= v Paid)
                             (Book x 0 g w Delivered Paid (wallet c))
                             (Book (+ x r) 0 g w Released Rejected 0)) 0 0 0)
            s)))))))))))

; Each account keeps its own cumulative entitlement even after later spends.
(define-fun attributed ((c Account) (entitlement Int) (f Int)) Bool
  (let ((p (phase c)) (v (peer c)) (g (gross c)))
    (and (>= (free c) 0) (>= (spent c) 0) (>= g 0)
         (= entitlement (+ (free c) (spent c) (held c) (ite (= p Delivered) g 0)))
         (= (held c) (ite (= p Reserved) g 0))
         (= (= g 0) (or (= p Idle) (= p NoRefund)))
         (= (= p Dust) (and (> g 0) (<= g f)))
         (=> (<= g f) (= v Pending))
         (=> (= p Released) (= v Rejected))
         (=> (= p Delivered) (= v Paid))
         (= (wallet c) (ite (= v Paid) (- g f) 0)))))
(define-fun paid ((c Account)) Int (ite (= (peer c) Paid) (gross c) 0))
(define-fun Invariant ((s State)) Bool
  (let ((b (terms s)) (a (ada s)) (d (bo s)) (f (fee (terms s))))
    (and (valid b) (>= (fill s) 0)
         (= (locked s) (ite (= (phase a) Idle) (funding b) 0))
         (= (funding b) (+ (locked s) (fill s) (gross a)))
         (= (inventory s) (+ (capital b) (fill s) (spent a) (spent d)))
         (attributed a (+ (oldA b) (gross a)) f)
         (attributed d (oldB b) f) (<= (gross d) (oldB b))
         (distinct (phase d) Dust) (distinct (phase d) NoRefund)
         (= (physical s) (- (opening b) (paid a) (paid d)))
         (= (charged s) (+ (ite (= (peer a) Paid) f 0) (ite (= (peer d) Paid) f 0))))))

; A ledger debit may precede the local receipt. Add it back exactly while
; the pool still counts that obligation. The physical equation needs no adjustment.
(define-fun awaiting ((c Account)) Int (ite (= (phase c) Reserved) (paid c) 0))
(define-fun balanced ((s State)) Bool
  (let ((a (ada s)) (d (bo s)))
    (and (= (+ (physical s) (awaiting a) (awaiting d))
            (+ (inventory s) (locked s) (free a) (held a) (free d) (held d)))
         (= (opening (terms s)) (+ (physical s) (wallet a) (wallet d) (charged s))))))
(define-fun outstanding ((c Account)) Int (ite (= (peer c) Paid) 0 (held c)))
(define-fun Safety ((s State)) Bool
  (let ((a (ada s)) (d (bo s)) (b (terms s)))
    (and (balanced s)
         (>= (physical s) (+ (outstanding a) (outstanding d)))
         (>= (wallet a) 0) (>= (wallet d) 0)
         (= (+ (free a) (spent a))
            (+ (oldA b) (ite (or (= (phase a) Dust) (= (phase a) Released)) (gross a) 0)))
         (= (+ (free d) (spent d))
            (- (oldB b) (ite (or (= (phase d) Reserved) (= (phase d) Delivered)) (gross d) 0))))))

; Later trades may spend restored funds. They cannot change a past disposition.
(define-fun stable ((c Account) (next Account)) Bool
  (and (>= (spent next) (spent c))
       (=> (distinct (phase c) Idle) (= (gross c) (gross next)))
       (=> (distinct (peer c) Pending) (= (peer c) (peer next)))
       (=> (and (distinct (phase c) Idle) (distinct (phase c) Reserved))
           (= (phase c) (phase next)))))

; Check totals independently on every successor, including in the faulty model.
(define-fun Frame ((s State) (a Action) (t State)) Bool
  (and (= (terms s) (terms t)) (balanced t)
       (stable (ada s) (ada t)) (stable (bo s) (bo t))
       (ite (= (who a) Ada) (= (bo s) (bo t)) (= (ada s) (ada t)))))

; Contiguous witnesses from Initial. Numbers below constrain paths only.
(define-fun OldOnly ((s State) (a Action) (t State)) Bool
  (and (= (terms s) (Open 5 4 9 4000 2)) (= a (Do Ada Spend 4))
       (= (locked t) 4000) (= (free (ada t)) 0)))
(define-fun Partial ((s State) (a Action) (t State)) Bool
  (and (= (funding (terms s)) 4000) (= (fee (terms s)) 2) (= a (Do Ada Decide 3015))
       (= (held (ada t)) 985) (= (free (ada t)) 0)))
(define-fun Other ((s State) (a Action) (t State)) Bool
  (and (= a (Do Bo Withdraw 7)) (= (held (bo t)) 7) (= (free (bo t)) 2)))
(define-fun PaidA ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Accept 0)) (= (awaiting (ada t)) 985) (= (wallet (ada t)) 983)))
(define-fun PaidB ((s State) (a Action) (t State)) Bool
  (and (= a (Do Bo Accept 0)) (= (awaiting (bo t)) 7) (= (wallet (bo t)) 5)))
(define-fun ConfirmB ((s State) (a Action) (t State)) Bool
  (and (= a (Do Bo Resolve 0)) (= (phase (bo t)) Delivered) (= (awaiting (ada t)) 985)))
(define-fun ConfirmA ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Resolve 0)) (= (phase (ada t)) Delivered) (= (charged t) 4)))
(define-fun Refuse ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Decline 0)) (= (peer (ada t)) Rejected) (= (held (ada t)) 985)))
(define-fun Release ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Resolve 0)) (= (phase (ada t)) Released) (= (free (ada t)) 985)))
(define-fun Replay ((s State) (a Action) (t State)) Bool (and (= a (Do Ada Resolve 0)) (= s t)))
(define-fun AtFee ((s State) (a Action) (t State)) Bool
  (and (= (funding (terms s)) 3017) (= (fee (terms s)) 2) (= (free (ada s)) 0)
       (= a (Do Ada Decide 3015)) (= (phase (ada t)) Dust) (= (free (ada t)) 2)))
(define-fun FullRefund ((s State) (a Action) (t State)) Bool
  (and (= (funding (terms s)) 4000) (= (fee (terms s)) 2) (= a (Do Ada Decide 0))
       (= (held (ada t)) 4000) (= (inventory s) (inventory t))))
(define-fun PayAll ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Accept 0)) (= (wallet (ada t)) 3998)))
(define-fun FullFill ((s State) (a Action) (t State)) Bool
  (and (= (fee (terms s)) 0) (= a (Do Ada Decide (locked s))) (= (phase (ada t)) NoRefund)))
(define-fun UseCredit ((s State) (a Action) (t State)) Bool
  (and (> (free (ada s)) 0) (= a (Do Ada Spend (free (ada s)))) (= (free (ada t)) 0)))
(define-fun Blocked ((s State) (a Action) (t State)) Bool (and (= a (Do Ada Spend 1)) (= s t)))
(define-fun Raid ((s State) (a Action) (t State)) Bool
  (and (= a (Do Ada Spend 1)) (= (held (ada t)) 984) (balanced t) (not (Safety t))))
