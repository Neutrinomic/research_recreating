; One market. All monetary values are mathematical integers at 10^8 scale.
; The matching engine supplies the already floored quote cost of each slice.
(declare-datatype State
  ((Book (quoteSupply Int) (baseSupply Int)
         (buyerCash Int) (sellerCash Int) (vault Int) (treasury Int)
         (buyerBase Int) (sellerBase Int))))
(declare-datatype Action ((Fill (qty Int) (gross Int) (buyerTakes Bool))))

(define-fun Initial ((s State)) Bool
  (and (>= (quoteSupply s) 0) (>= (baseSupply s) 0)
       (= s (Book (quoteSupply s) (baseSupply s)
                  (quoteSupply s) 0 0 0 0 (baseSupply s)))))

(define-fun Invariant ((s State)) Bool
  (and (>= (buyerCash s) 0) (>= (sellerCash s) 0) (>= (vault s) 0)
       (>= (treasury s) 0) (>= (buyerBase s) 0) (>= (sellerBase s) 0)
       (= (quoteSupply s) (+ (buyerCash s) (sellerCash s) (vault s) (treasury s)))
       (= (baseSupply s) (+ (buyerBase s) (sellerBase s)))))

(define-fun Safety ((s State)) Bool
  (and (<= (+ (sellerCash s) (vault s) (treasury s)) (quoteSupply s))
       (<= (buyerBase s) (baseSupply s))))

; Candidate L0 transition. A refusal leaves the whole book untouched.
(define-fun fee ((g Int) (taker Bool)) Int
  (div (ite taker (* g 100) (* g 50)) 100000))
(define-fun Next ((s State) (a Action) (t State)) Bool
  (let ((n (qty a)) (g (gross a))
        (b (fee (gross a) (buyerTakes a)))
        (m (fee (gross a) (not (buyerTakes a)))))
    (let ((v (vaultShare (+ b m))))
      (= t (ite (and (> n 0) (> g 0) (<= n (sellerBase s))
                     (<= (+ g b) (buyerCash s)))
                (Book (quoteSupply s) (baseSupply s)
                      (- (buyerCash s) (+ g b)) (+ (sellerCash s) (- g m))
                      (+ (vault s) v) (+ (treasury s) (- (+ b m) v))
                      (+ (buyerBase s) n) (- (sellerBase s) n))
                s)))))

; Independent reference uses reduced rates, tested on every integer input,
; including invalid quantities, zero-cost slices and underfunded orders.
(define-fun Enabled ((s State) (a Action)) Bool true)
(define-fun Expected ((s State) (a Action)) State
  (let ((n (qty a)) (g (gross a))
        (maker (div (gross a) 2000)) (taker (div (gross a) 1000)))
    (let ((cost (+ g (ite (buyerTakes a) taker maker)))
          (proceeds (- g (ite (buyerTakes a) maker taker)))
          (fees (+ maker taker)))
      (ite (or (<= n 0) (<= g 0) (< (sellerBase s) n) (< (buyerCash s) cost))
           s
           (Book (quoteSupply s) (baseSupply s)
                 (- (buyerCash s) cost) (+ (sellerCash s) proceeds)
                 (+ (vault s) (div fees 2)) (+ (treasury s) (div (+ fees 1) 2))
                 (+ (buyerBase s) n) (- (sellerBase s) n))))))

(define-fun ExactAllocation ((s State) (a Action) (t State)) Bool
  (= t (Expected s a)))
(define-fun RefusalFrame ((s State) (a Action) (t State)) Bool
  (=> (= s (Expected s a)) (= s t)))

; Required initial transitions and consecutive fills from the spec.
(define-fun Worked ((s State) (a Action) (t State)) Bool
  (and (= (quoteSupply s) 25000000000) (= (baseSupply s) 100000000)
       (= a (Fill 100000000 10000000000 true))
       (= t (Book 25000000000 100000000 14990000000 9995000000
                  7500000 7500000 100000000 0))))
(define-fun ShortByOne ((s State) (a Action) (t State)) Bool
  (and (= a (Fill 100000000 10000000000 true))
       (= (buyerCash s) 10009999999) (= (sellerBase s) 100000000) (= t s)))
(define-fun SellTaker ((s State) (a Action) (t State)) Bool
  (and (= a (Fill 100000000 10000000000 false)) (distinct t s)))
(define-fun Odd ((s State) (a Action) (t State)) Bool
  (and (= a (Fill 10000010 1000001000 true))
       (= (- (buyerCash s) (buyerCash t)) 1001001001)
       (= (- (sellerCash t) (sellerCash s)) 999501000)
       (= (- (vault t) (vault s)) 750000)
       (= (- (treasury t) (treasury s)) 750001)))
