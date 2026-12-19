; Proposed new simulated insurance tranche. Each quantity is in atoms.
; All exits in one round share the same cash, liability and supply cut.
(set-logic QF_NIA)
(declare-const B Int)
(declare-const A Int)
(declare-const I Int)
(declare-const x Int)
(declare-const y Int)
(declare-const minCash Int)
(declare-const deposit Int)
(define-fun domain () Bool
  (and (>= B 0) (>= A 0) (> I 0) (> x 0) (>= y 0) (<= (+ x y) I)
       (> minCash 0) (> deposit 0)))
(define-fun pay ((shares Int)) Int (div (* shares B) I))
(define-fun accepted () Bool (>= (pay x) minCash))
(define-fun credit () Int (ite accepted (pay x) 0))
(define-fun burn () Int (ite accepted x 0))
(define-fun aggregate () Int (+ (pay x) (pay y)))
(define-fun nav () Int (+ B A))
(define-fun minted () Int (ite (> nav 0) (div (* deposit I) nav) 0))
; No other operations, earnings, losses or mark changes between mint and exit.
(define-fun returnCash () Int (div (* minted (+ B deposit)) (+ I minted)))
; Reference formula with its real one-token virtual offsets for comparisons.
(define-fun reference ((b Int) (s Int) (z Int)) Int
  (let ((q (div (* z (+ b 100000000)) (+ s 100000000))))
    (ite (> q b) b q)))
