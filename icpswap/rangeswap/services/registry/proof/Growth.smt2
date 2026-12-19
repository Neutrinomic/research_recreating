; Upper bounds for supported V2, V1 and both pending transfer directions.
(set-logic QF_LIA)
(define-fun limit () Int 131072)
(define-fun cash () Int 1000000000000)
(define-fun walletRows () Int (+ 32768 1024 (* 1024 4)))
; A registry row appends once, completes at most once.
; 4096 policy edits include failed retirement replies, each with a start.
; Additional active retirements cost two actions per pool over their lifetime.
; Each provisioning job has at most eight chunks and 4 other events.
; A batch appends start, 8 sends, 8 single outcomes and at most one skip.
; Every treasury row has one outcome.
(define-fun side () Int (+ (* 2 4096) (* 2 128) (* 20 128) (* 18 16) (* 2 16)))
(push)
(assert (or (>= walletRows 65536) (> (+ side (* 2 37888)) limit)
            (> (* 3000 131072) 393216000)
            (> (* 32768 1000000000000) 18446744073709551615)))
(check-sat)
(pop)
(declare-const rights Int)
(declare-const tries Int)
(declare-const rows Int)
(assert (and (>= rights 0) (>= tries 0) (>= rows 0)))
(push)
(assert (and (<= rights 1024) (<= tries 4096) (<= rows 32768)))
(assert (> (+ rows rights tries) walletRows))
(check-sat)
(pop)
; A missing protected withdrawal must be observable.
(push)
(assert (and (<= rights 1024) (<= tries 4096) (<= rows 32768)))
(assert (> (+ rows rights tries) (- walletRows 1)))
(check-sat)
(pop)
; Live migrations of V1 high request numbers keep all prior terminal rights.
; V1 allotted two withdrawals per owner. The new two added withdrawal attempts
; may not fit if an older owner deliberately spent every high number.
(push)
(assert (and (<= rights 64) (<= tries 2) (<= rows 128)))
(assert (> (+ rows rights tries) 256))
(check-sat)
(pop)
(exit)
