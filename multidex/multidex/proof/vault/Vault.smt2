; MULTIDEX §7.3. All values are integers in atomic units.
(set-logic QF_NIA)
(declare-const S Int) ; LP supply
(declare-const K Int) ; aggregate lock
(declare-const b Int) ; owner's LP balance
(declare-const l Int) ; owner's lock
(declare-const N Int) ; NAV
(declare-const H Int) ; marked holdings
(declare-const q Int) ; held quantity of one arbitrary token
(declare-const x Int) ; LP burn
(define-fun U () Int (- S K))
(define-fun u () Int (- b l))
(define-fun D () Int (* S H))
(define-fun rate () Int (* N U))
(define-fun domain () Bool
  (and (> S 0) (<= 0 K) (< K S) (<= 0 l) (<= l b) (<= b S)
       (<= u U) (> N 0) (> H 0) (>= q 0) (> x 0)))

(define-fun minimum ((a Int) (z Int)) Int (ite (< a z) a z))
(define-fun ceilDiv ((a Int) (z Int)) Int (div (+ a (- z 1)) z))
(define-fun accepted () Bool (and (<= x u) (<= (* x rate) (* u D))))
(define-fun limit () Int (minimum u (div (* u D) rate)))
(define-fun exactLimit () Bool (= accepted (<= x limit)))

; VaultMath.redeemLeg with the fee applied once, before flooring.
(define-fun net () Int (* q x N 9960))
(define-fun payout () Int (div net (* D 10000)))
(define-fun withinShare ((p Int)) Bool
  (and (<= 0 p) (<= p q) (<= (* p U 10000) (* q u 9960))))

; VaultLock.lockAfterExit. Charge is total unlocked LP consumed, burn included.
(define-fun charge () Int (ceilDiv (* x rate) D))
(define-fun lockAfter ((c Int)) Int
  (minimum (- b x) (+ l (ite (> c x) (- c x) 0))))
(define-fun left ((c Int)) Int (- b x (lockAfter c)))
(define-fun debit ((c Int)) Int (- u (left c)))
(define-fun lockedSafely ((c Int)) Bool
  (and (<= l (lockAfter c)) (<= (lockAfter c) (- b x))
       (<= (* x rate) (* (debit c) D))
       (=> (= (* x rate) (* u D)) (= (left c) 0))))
(define-fun preservesOthers ((p Int) (c Int)) Bool
  (>= (* (- q p) U) (* q (- U (debit c)))))

; A second exit by the same caller with unchanged other owners' free LP.
; d is the first debit. The second payout need only respect its new pro rata
; bound. This allows different marks and NAV between the two decisions.
(declare-const d Int)
(declare-const p1 Int)
(declare-const p2 Int)
(define-fun twoExits () Bool
  (and (<= 0 d) (<= d u) (< d U)
       (<= 0 p1) (<= p1 q) (<= 0 p2)
       (>= (* (- q p1) U) (* q (- U d)))
       (<= (* p2 (- U d)) (* (- q p1) (- u d)))))
(define-fun combinedBound () Bool (<= (* (+ p1 p2) U) (* q u)))

; One index write and immediately following read, at unchanged positive scale.
(define-fun unit () Int 1000000000000000000000000)
(declare-const sc Int)
(define-fun indexDomain () Bool (and (> sc 0) (<= sc unit)))
(define-fun rawFor ((amount Int)) Int (ceilDiv (* amount unit) sc))
(define-fun lockOf ((raw Int)) Int (minimum (- b x) (ceilDiv (* raw sc) unit)))
(define-fun requested () Int (lockAfter charge))
(define-fun readBack () Int (lockOf (rawFor requested)))
(define-fun noUnderLock () Bool
  (and (<= requested readBack) (<= readBack (+ requested 1))
       (<= readBack (- b x))))

; Interior cash repayment in VaultLock.settle, following any pre-clamp.
; H and N here are the post-repayment values.
(declare-const R Int)
(define-fun repayment () Bool
  (and (> R 0) (< R H) (< H N) (<= (* K N) (* S (+ (- N H) R)))))
(define-fun numerator () Int (* S (- H R) (- N H)))
(define-fun denominator () Int (- (* H S (+ (- N H) R)) (* K R N)))
(define-fun scaleShrinks () Bool
  (and (> numerator 0) (< numerator denominator)
       (<= 0 (div (* sc numerator) denominator))
       (< (div (* sc numerator) denominator) sc)))
