; Independent structural check of build 13 routes. Numbers are image labels
; from DigestRotation.tla, not values computed from digests. The management
; canister provides a contiguous, truthful history. n counts upgrades strictly
; between registration and the proposed upgrade. Middle is newest first.
(set-logic QF_LIA)
(declare-const origin Int)
(declare-const prior Int)
(declare-const target Int)
(declare-const m0 Int)
(declare-const m1 Int)
(declare-const n Int)
(assert (and (>= n 0) (<= n 3)))
(assert (and (> origin 0) (> prior 0) (> target 0) (> m0 0) (> m1 0)))

; The exact reviewed inverse of a pair of deployments.
(define-fun anchor ((p Int) (q Int)) Int
 (ite (and (= p 5) (= q 8)) 3
 (ite (and (= p 7) (= q 13)) 6
 (ite (and (= p 8) (= q 14)) 5
 (ite (and (= p 12) (= q 17)) 9
 (ite (and (= p 13) (= q 18)) 7
 (ite (and (= p 14) (= q 19)) 8 0)))))))
(define-fun live () Bool
 (or (and (= prior 15) (= target 16)) (and (= prior 12) (= target 17))
     (and (= prior 13) (= target 18)) (and (= prior 14) (= target 19))))
(define-fun accept ((skip Bool)) Bool
 (and live
   (=> (= n 0) (= origin prior))
   (=> (= n 1) (= origin (anchor prior target)))
   (=> (> n 1) (= m0 (anchor prior target)))
   (=> (= n 2) (= origin (anchor m0 prior)))
   (=> (= n 3) (and (or skip (= m1 (anchor m0 prior))) (= origin (anchor m1 m0))))))

; Independently enumerate the ten allowed routes. The fourth route can
; start at registration with any of its four historical images.
(define-fun approved () Bool
 (or
  (and (= target 16) (= prior 15) (= n 0) (= origin 15))
  (and (= target 17) (= prior 12)
    (or (and (= n 0) (= origin 12)) (and (= n 1) (= origin 9))))
  (and (= target 18) (= prior 13)
    (or (and (= n 0) (= origin 13)) (and (= n 1) (= origin 7))
        (and (= n 2) (= origin 6) (= m0 7))))
  (and (= target 19) (= prior 14)
    (or (and (= n 0) (= origin 14)) (and (= n 1) (= origin 8))
        (and (= n 2) (= origin 5) (= m0 8))
        (and (= n 3) (= origin 3) (= m0 8) (= m1 5))))))
(push)
(assert (xor (accept false) approved))
(check-sat)
(pop)
; Removing only m1's direct hash comparison should still be safe because
; the same digest is a key to the independent anchor check.
(push)
(assert (xor (accept true) approved))
(check-sat)
(pop)
; Removing the initial anchor check must expose a wrong admission.
(push)
(assert (and live (= n 3) (= m0 (anchor prior target)) (= m1 (anchor m0 prior)) (not approved)))
(check-sat)
(pop)

; Integer order constraints used by the pure four-deployment reducer.
(declare-const admitted Int)
(declare-const first Int)
(declare-const oldest Int)
(declare-const newest Int)
(declare-const previous Int)
(declare-const updated Int)
(assert (and (< first admitted) (< admitted previous) (< previous updated)))
(assert (and (< admitted newest) (< newest previous) (< admitted oldest)))
(define-fun bad () Bool
 (or (>= first oldest) (>= first newest) (>= oldest newest)
     (>= oldest previous) (>= newest updated)))
(push)
(assert (and (< oldest newest) bad))
(check-sat)
(pop)
; Losing strict comparison can admit an ambiguous clock order.
(push)
(assert (and (<= oldest newest) bad))
(check-sat)
(pop)
(exit)
