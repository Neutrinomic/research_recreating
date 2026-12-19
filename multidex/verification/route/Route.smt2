; Quantifier-free integer equations. All amounts are native ledger atoms.
(set-logic ALL)
(define-fun denom ((baseScale Int)) Int (* baseScale 100000000))
(define-fun priced ((q Int) (p Int) (quoteScale Int)) Int (* q p quoteScale))
(define-fun cost ((q Int) (p Int) (b Int) (u Int)) Int
  (div (priced q p u) (denom b)))
(define-fun ceiling ((q Int) (p Int) (b Int) (u Int)) Int
  (div (+ (priced q p u) (- (denom b) 1)) (denom b)))
(define-fun reserve ((g Int)) Int (+ g (div (+ g 999) 1000)))
(define-fun maker ((g Int)) Int (div g 2000))
(define-fun taker ((g Int)) Int (div g 1000))
(define-fun pool ((g Int)) Int (div (+ (maker g) (taker g)) 2))
(define-fun treasury ((g Int)) Int (- (+ (maker g) (taker g)) (pool g)))

; Independent checks on a single native-unit resting bid.
(declare-const baseScale Int)
(declare-const quoteScale Int)
(declare-const amount Int)
(declare-const part Int)
(declare-const price Int)
(define-fun sized () Bool
  (and (> baseScale 0) (> quoteScale 0) (> price 0) (> part 0) (<= part amount)))
(define-fun sliceCost () Int (cost part price baseScale quoteScale))
(define-fun oldCap () Int (ceiling amount price baseScale quoteScale))
(define-fun keepCap () Int (ceiling (- amount part) price baseScale quoteScale))
(declare-const c Int)
(declare-const k Int)
(declare-const g Int)
(define-fun feesExact ((x Int) (m Int) (t Int) (v Int) (r Int)) Bool
  (and (<= (* m 2000) x) (< x (* (+ m 1) 2000))
       (<= (* t 1000) x) (< x (* (+ t 1) 1000))
       (<= 0 v) (<= v r) (<= r (+ v 1)) (= (+ m t) (+ v r))))

; Fold a maker list. A failing slice invalidates the plan permanently.
; crossOK includes the signed price limit, freshness and non-self checks.
(declare-datatypes () ((Leg (leg (size Int) (gross Int) (mf Int) (tf Int)
                                 (lp Int) (tr Int) (count Int) (eligible Bool)))))
(define-fun emptyLeg () Leg (leg 0 0 0 0 0 0 0 true))
(define-fun appendFill ((l Leg) (q Int) (v Int) (crossOK Bool)) Leg
  (leg (+ (size l) q) (+ (gross l) v) (+ (mf l) (maker v)) (+ (tf l) (taker v))
       (+ (lp l) (pool v)) (+ (tr l) (treasury v)) (+ (count l) 1)
       (and (eligible l) crossOK (> v 0))))
(define-fun valid ((l Leg)) Bool
  (and (<= 0 (count l)) (<= (count l) (size l)) (<= 0 (gross l))
       (=> (= (count l) 0) (and (= (size l) 0) (= (gross l) 0)))
       (=> (eligible l) (<= (count l) (gross l)))
       (<= 0 (mf l)) (<= (* 2000 (mf l)) (gross l))
       (<= 0 (tf l)) (<= (* 1000 (tf l)) (gross l))
       (<= 0 (lp l)) (<= (lp l) (tr l)) (<= (tr l) (+ (lp l) (count l)))
       (= (+ (mf l) (tf l)) (+ (lp l) (tr l)))))
(declare-const prefix Leg)
(declare-const crossOK Bool)
(define-fun extended () Leg (appendFill prefix part g crossOK))
(define-fun feeDeltaOK () Bool
  (feesExact g (- (mf extended) (mf prefix)) (- (tf extended) (tf prefix))
               (- (lp extended) (lp prefix)) (- (tr extended) (tr prefix))))

; One immutable set of affected claims per ledger. The owner is the taker.
; Bid and ask fields aggregate the respective maker groups. Unaffected
; obligations, custody, pending transfers and unassigned receipts are fixed.
(declare-datatypes () ((Book (book (free Int) (held Int) (locked Int)
                                    (bidFree Int) (bidHold Int) (askFree Int)
                                    (askHold Int) (vault Int) (fees Int)))))
(define-fun safe ((b Book)) Bool
  (and (>= (free b) 0) (>= (held b) 0) (>= (locked b) 0)
       (>= (bidFree b) 0) (>= (bidHold b) 0) (>= (askFree b) 0)
       (>= (askHold b) 0) (>= (vault b) 0) (>= (fees b) 0)))
(define-fun total ((b Book)) Int
  (+ (free b) (held b) (locked b) (bidFree b) (bidHold b) (askFree b)
     (askHold b) (vault b) (fees b)))
(declare-const src Book)
(declare-const dst Book)
(declare-const usd Book)
(declare-const sell Leg)
(declare-const buy Leg)
(declare-const saleQty Int)
(declare-const purchaseQty Int)
; Refund of excess quote from a resized bid. Released destination dust
; from a retired ask. Neither is available to the route owner.
(declare-const bidRefund Int)
(declare-const askRefund Int)
(declare-const admitted Bool)
(declare-const trapped Bool)
(define-fun domain () Bool
  (and (safe src) (safe dst) (safe usd) (valid sell) (valid buy)
       (> saleQty 0) (> purchaseQty 0) (>= bidRefund 0) (>= askRefund 0)))
(define-fun net ((l Leg)) Int (- (gross l) (tf l)))
(define-fun spend ((l Leg)) Int (+ (gross l) (tf l)))
(define-fun bidCost ((l Leg)) Int (+ (gross l) (mf l)))
(define-fun askGain ((l Leg)) Int (- (gross l) (mf l)))
(define-fun funded () Bool
  (and (>= (free src) saleQty) (>= (bidHold usd) (+ (bidCost sell) bidRefund))
       (>= (askHold dst) (+ (size buy) askRefund))))
(define-fun fullPlan () Bool
  (and (eligible sell) (eligible buy) (= (size sell) saleQty) (= (size buy) purchaseQty)))
(define-fun residual () Int (- (net sell) (spend buy)))
(define-fun execute () Bool (and admitted funded fullPlan (>= residual 0) (not trapped)))

(define-fun transferSource ((b Book) (n Int)) Book
  (book (- (free b) n) (held b) (locked b) (+ (bidFree b) n) (bidHold b)
        (askFree b) (askHold b) (vault b) (fees b)))
(define-fun transferTarget ((b Book) (n Int) (released Int)) Book
  (book (+ (free b) n) (held b) (locked b) (bidFree b) (bidHold b)
        (+ (askFree b) released) (- (askHold b) n released) (vault b) (fees b)))
(define-fun settleQuote ((b Book) (s Leg) (d Leg)) Book
  (book (- (+ (free b) (net s)) (spend d)) (held b) (locked b)
        (+ (bidFree b) bidRefund) (- (bidHold b) (bidCost s) bidRefund)
        (+ (askFree b) (askGain d)) (askHold b)
        (+ (vault b) (lp s) (lp d)) (+ (fees b) (tr s) (tr d))))

; The economic image excludes immutable killed receipts. Slice count here
; denotes newly published trades, not the size of the historical tape.
(declare-datatypes () ((Result (result (source Book) (target Book) (cash Book) (published Int)))))
(define-fun before () Result (result src dst usd 0))
(define-fun proposal () Result
  (result (transferSource src (size sell)) (transferTarget dst (size buy) askRefund)
          (settleQuote usd sell buy) (+ (count sell) (count buy))))
(define-fun after () Result (ite execute proposal before))
(define-fun conserves ((r Result)) Bool
  (and (= (total src) (total (source r))) (= (total dst) (total (target r)))
       (= (total usd) (total (cash r)))))
(define-fun protected ((old Book) (new Book)) Bool
  (and (= (held old) (held new)) (= (locked old) (locked new))))
(define-fun exactTaker ((r Result)) Bool
  (and (= (- (free src) (free (source r))) saleQty)
       (= (- (free (target r)) (free dst)) purchaseQty)
       (>= (free (cash r)) (free usd))
       (= (+ (free (cash r)) (gross buy) (tf buy) (tf sell)) (+ (free usd) (gross sell)))
       (protected src (source r)) (protected dst (target r)) (protected usd (cash r))))
(define-fun exactMakers ((r Result)) Bool
  (and (= (- (bidFree (source r)) (bidFree src)) saleQty)
       (= (- (bidHold usd) (bidHold (cash r)))
          (+ (gross sell) (mf sell) (- (bidFree (cash r)) (bidFree usd))))
       (= (- (bidFree (cash r)) (bidFree usd)) bidRefund)
       (= (- (askHold dst) (askHold (target r))) (+ purchaseQty askRefund))
       (= (- (askFree (target r)) (askFree dst)) askRefund)
       (= (+ (askFree (cash r)) (mf buy)) (+ (askFree usd) (gross buy)))
       (= (- (vault (cash r)) (vault usd)) (+ (lp sell) (lp buy)))
       (= (- (fees (cash r)) (fees usd)) (+ (tr sell) (tr buy)))))

; One universally chosen ledger. All unmodeled obligations remain fixed.
; An already-paid but unresolved outbound transfer is a ghost fact, never
; a field in the branch deciding whether the exchange may spend.
(declare-const externalBalance Int)
(declare-const movedUnknown Int)
(declare-const otherClaims Int)
(define-fun backed ((b Book)) Bool
  (and (>= otherClaims 0) (<= 0 movedUnknown) (<= movedUnknown (locked b))
       (= (+ externalBalance movedUnknown) (+ (total b) otherClaims))
       (>= externalBalance (+ (- (total b) (locked b)) otherClaims))))
(define-fun losesBacking ((old Book) (new Book)) Bool
  (and (backed old) (not (backed new))))
