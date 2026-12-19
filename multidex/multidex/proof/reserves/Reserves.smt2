; Native, noninterchangeable ledger atoms. No machine integer bounds.
; Quantifier-free integer arithmetic with immutable account records.
(set-logic ALL)
(declare-datatypes () ((Book (book
  (custody Int) (unposted Int) (available Int) (held Int) (receiver Int)
  (vault Int) (treasury Int) (pending Int) (debited Int) (other Int)))))
; The active account spends on this ledger. Its counterparty receives.
; Other obligations and any segregated surplus are unchanged in this step.
; debited is a ghost amount already paid on unresolved withdrawals.
(define-fun covered ((a Book)) Int
  (+ (unposted a) (available a) (held a) (receiver a)
     (vault a) (treasury a) (other a)))
(define-fun gap ((a Book)) Int
  (- (+ (custody a) (debited a)) (+ (covered a) (pending a))))
(define-fun solvent ((a Book)) Bool
  (and (>= (unposted a) 0) (>= (available a) 0) (>= (held a) 0)
       (>= (receiver a) 0) (>= (vault a) 0) (>= (treasury a) 0)
       (>= (other a) 0) (<= 0 (debited a)) (<= (debited a) (pending a))
       (= (gap a) 0) (>= (custody a) (covered a))))
(define-fun emptyBook () Book (book 0 0 0 0 0 0 0 0 0 0))
(declare-const base Book)
(declare-const quote Book)
(declare-const baseId Int)
(declare-const quoteId Int)
(define-fun domain () Bool
  (and (distinct baseId quoteId) (solvent base) (solvent quote)))

; External deposits. The custody receipt is for the exact net amount that
; arrived. The payer's additional fee is never included in the venue credit.
(declare-const inbound Int)
(declare-const evidenceLedger Int)
(declare-const matches Bool)
(declare-const used Bool)
(define-fun receive ((a Book) (x Int)) Book
  (book (+ (custody a) x) (+ (unposted a) x) (available a) (held a)
        (receiver a) (vault a) (treasury a) (pending a) (debited a) (other a)))
(define-fun credit ((a Book) (x Int) (seen Bool) (bound Bool)) Book
  (ite (and (not seen) bound (> x 0) (<= x (unposted a)))
       (book (custody a) (- (unposted a) x) (+ (available a) x) (held a)
             (receiver a) (vault a) (treasury a) (pending a) (debited a) (other a))
       a))
(define-fun arrived () Book (receive quote inbound))
(define-fun credited () Book
  (credit arrived inbound used (and matches (= evidenceLedger quoteId))))
(define-fun newCredit () Bool (and matches (= evidenceLedger quoteId) (not used)))

; Price is quoted in 10^-8 whole quote tokens per whole base token.
; B and Q are atoms per whole base and whole quote token respectively.
(declare-const B Int)
(declare-const Q Int)
(declare-const qty Int)
(declare-const fill Int)
(declare-const px Int)
(declare-const limitPx Int)
(define-fun units () Bool
  (and (> B 0) (> Q 0) (> fill 0) (<= fill qty) (> px 0) (<= px limitPx)))
(define-fun D () Int (* B 100000000))
(define-fun priced ((q Int) (p Int)) Int (* q p Q))
(define-fun cap ((q Int)) Int (div (+ (priced q limitPx) (- D 1)) D))
(define-fun grossAtoms () Int (div (priced fill px) D))
(define-fun remaining () Int (- qty fill))
(define-fun capFits () Bool
  (and (>= grossAtoms 0) (>= (cap remaining) 0)
       (<= (+ grossAtoms (cap remaining)) (cap qty))))

; Bridge the price and fee lemmas by selecting g=grossAtoms, c=cap(qty),
; r=cap(remaining). Independent variables make the second lemma stronger.
(declare-const g Int)
(declare-const c Int)
(declare-const r Int)
(declare-const buyerRate Int)
(declare-const sellerRate Int)
(define-fun rates () Bool
  (and (<= 0 buyerRate) (<= buyerRate 100) (<= 0 sellerRate) (<= sellerRate 100)))
(define-fun fee ((rate Int)) Int (div (* g rate) 100000))
(define-fun pay () Int (+ g (fee buyerRate)))
(define-fun proceeds () Int (- g (fee sellerRate)))
(define-fun fees () Int (+ (fee buyerRate) (fee sellerRate)))
(define-fun lp () Int (div fees 2))
(define-fun protocol () Int (- fees lp))
(define-fun hold ((cost Int)) Int (+ cost (div (+ cost 999) 1000)))
(define-fun budget () Bool
  (and (> g 0) (>= r 0) (<= (+ g r) c) rates))
(define-fun fits () Bool
  (and (> pay 0) (> proceeds 0) (>= (hold r) 0)
       (<= (+ pay (hold r)) (hold c))))
(define-fun splitOK ((v Int) (t Int)) Bool
  (and (<= 0 v) (<= v t) (<= t (+ v 1)) (= (+ v t) fees)
       (= pay (+ proceeds v t))))

; Stage, cancel, or fill a pair of fully reserved spot orders.
; An order-specific reservation is added to any unrelated existing holds.
(define-fun lock ((a Book) (x Int)) Book
  (book (custody a) (unposted a) (- (available a) x) (+ (held a) x)
        (receiver a) (vault a) (treasury a) (pending a) (debited a) (other a)))
(define-fun unlock ((a Book) (x Int)) Book (lock a (- x)))
(define-fun canStage () Bool
  (and (> qty 0) (> c 0) (>= (available base) qty) (>= (available quote) (hold c))))
(define-fun baseHeld () Book (lock base qty))
(define-fun quoteHeld () Book (lock quote (hold c)))
(define-fun settle ((a Book) (old Int) (keep Int) (spend Int)
                    (gain Int) (v Int) (t Int)) Book
  (book (custody a) (unposted a) (+ (available a) (- old keep spend))
        (+ (- (held a) old) keep) (+ (receiver a) gain)
        (+ (vault a) v) (+ (treasury a) t) (pending a) (debited a) (other a)))
(define-fun sold () Book (settle baseHeld qty remaining fill fill 0 0))
(define-fun bought () Book
  (settle quoteHeld (hold c) (hold r) pay proceeds lp protocol))
(define-fun fundedFill () Bool
  (and canStage (> fill 0) (<= fill qty) budget))
; No valid slice or a trapped dispatch leaves both books at the pre-fill image.
(declare-const admitted Bool)
(declare-const trapped Bool)
(define-fun commit () Bool (and fundedFill admitted (not trapped)))
(define-fun baseOut () Book (ite commit sold baseHeld))
(define-fun quoteOut () Book (ite commit bought quoteHeld))
(define-fun filledCorrectly ((b Book) (q Book)) Bool
  (and (solvent b) (solvent q)
       (= (custody b) (custody base)) (= (custody q) (custody quote))
       (= (held b) (+ (held base) remaining))
       (= (held q) (+ (held quote) (hold r)))
       (= (available b) (- (available base) qty))
       (= (available q) (- (available quote) pay (hold r)))
       (= (receiver b) (+ (receiver base) fill))
       (= (receiver q) (+ (receiver quote) proceeds))
       (= (vault b) (vault base)) (= (treasury b) (treasury base))
       (splitOK (- (vault q) (vault quote)) (- (treasury q) (treasury quote)))
       (= (pending b) (pending base)) (= (pending q) (pending quote))))

; Withdrawal from the active account on an arbitrary ledger, including
; the exact external fee. Protocol fees from trading are separate.
(declare-const amount Int)
(declare-const ledgerFee Int)
(declare-const paid Bool)
(define-fun debit () Int (+ amount ledgerFee))
(define-fun canSend ((a Book)) Bool
  (and (> amount 0) (>= ledgerFee 0) (<= debit (available a))))
(define-fun request ((a Book)) Book
  (ite (canSend a)
       (book (custody a) (unposted a) (- (available a) debit) (held a)
             (receiver a) (vault a) (treasury a) (+ (pending a) debit)
             (debited a) (other a))
       a))
; Physical debit can occur while the outcome is still unknown locally.
(define-fun external ((a Book) (x Int)) Book
  (book (- (custody a) x) (unposted a) (available a) (held a) (receiver a)
        (vault a) (treasury a) (pending a) (+ (debited a) x) (other a)))
(define-fun ambiguous ((a Book) (sent Bool)) Book
  (external (request a) (ite sent debit 0)))
(define-fun resolve ((a Book) (success Bool)) Book
  (book (custody a) (unposted a) (+ (available a) (ite success 0 debit))
        (held a) (receiver a) (vault a) (treasury a) (- (pending a) debit)
        (- (debited a) (ite success debit 0)) (other a)))
(define-fun quarantined ((before Book) (after Book)) Bool
  (and (solvent after)
       (= (available after) (- (available before) debit))
       (= (pending after) (+ (pending before) debit))
       (= (held after) (held before))))
(define-fun outstanding () Book (ambiguous quote paid))
(define-fun success () Book (resolve (ambiguous quote true) true))
(define-fun refused () Book (resolve (ambiguous quote false) false))
(define-fun paidOnce ((a Book) (b Book)) Bool
  (and (solvent b) (= (custody b) (- (custody a) debit))
       (= (available b) (- (available a) debit))
       (= (held b) (held a)) (= (pending b) (pending a))
       (= (debited b) (debited a)) (= (unposted b) (unposted a))
       (= (other b) (other a)) (= (receiver b) (receiver a))
       (= (vault b) (vault a)) (= (treasury b) (treasury a))))
