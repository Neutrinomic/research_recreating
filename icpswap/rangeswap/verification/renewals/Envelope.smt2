; RangeSwap pool. Z3, quantifier-free linear integer arithmetic.
; S01..S11 seek violations of sufficient bounds (expect unsat).
; W01..W03 exhibit attainable arithmetic boundaries (expect sat).
; C01..C12 deliberately break one obligation at a time (expect sat).
; See BOUNDS.md for the transition assumptions and output order.
(set-logic QF_LIA)

(define-fun owners () Int 4096)
(define-fun assets () Int 2)
(define-fun groups () Int (* owners assets))
(define-fun protected () Int 8)
(define-fun shared () Int 65536)
(define-fun extra () Int (+ (* groups protected) shared))
(define-fun original-rights () Int (* groups 8))
(define-fun prefix () Int 32768)
(define-fun ordinary () Int 1000000)
(define-fun live () Int 10000)
(define-fun legacy () Int 64)
(define-fun old-rows () Int (+ ordinary live original-rights))
(define-fun physical-rows () Int 1206608)
(define-fun history () Int 4000000)
(define-fun physical-history () Int 4524288)
(define-fun physical-bytes () Int 13572864000)
(define-fun bytes () Int 3000)
(define-fun epochs () Int 1024)
(define-fun payments () Int 384)
(define-fun turns () Int 150000)
(define-fun background () Int (+ (* epochs (+ 1 (* 2 payments))) (* 2 turns) 1))
(define-fun leg () Int (+ (* 3 4) 1))
(define-fun row () Int 30)
(define-fun withdrawal () Int 14)
(define-fun renewal () Int 4)
(define-fun reserve ((cap Int)) Int
  (+ background (* row cap) (* withdrawal original-rights)))
(define-fun cost ((n Int)) Int (* renewal n))
(define-fun u32 () Int 4294967295)
(define-fun u64 () Int 18446744073709551615)

; S01. Capacities and representation. Packed (slot << 2) | leg uses
; two low bits. The two extra requests entries store total and shared usage.
(push)
(assert (or (distinct groups 8192) (distinct extra 131072)
            (distinct background 1087457) (distinct (reserve legacy) 2006881)
            (distinct (reserve live) 2304961)
            (distinct row (+ 1 2 (* 2 leg) 1)) (distinct withdrawal (+ 1 leg))
            (distinct renewal (+ 1 1 1 1)) (distinct bytes (+ 2048 952))
            (> (+ 640 255 97 4) epochs)
            (> (+ old-rows extra) physical-rows)
            (> (+ history (cost extra)) physical-history)
            (> (* bytes physical-history) physical-bytes)
            (> (+ (* 4 (- physical-rows 1)) 3) u32)
            (> (+ physical-rows 2) u32)
            (> (+ shared protected) u32)
            (> (* 3 physical-rows) u32)
            (> physical-bytes u64)
            (>= (+ (* ordinary 1000000000000) 2996) u64)))
(check-sat)
(pop)

; S02. With no successful post-prefix extension, the prefix plus
; every old tail right and every renewal fit, even at full occupancy.
(define-fun base-prefix () Int (+ (* row prefix) (reserve live)))
(push)
(assert (or (> base-prefix history)
            (> (+ base-prefix (cost extra)) physical-history)
            (> (+ prefix live original-rights extra) physical-rows)
            (> (+ live 16) (- 98368 prefix))))
(check-sat)
(pop)

; One selected owner/asset pair. Other aggregates refer to the 8191
; unselected pairs. A protected use never consumes a shared use.
(declare-const seq Int)
(declare-const other-own Int)
(declare-const other-shared Int)
(define-fun own ((n Int)) Int (ite (< n protected) n protected))
(define-fun spill ((n Int)) Int (- n (own n)))
(define-fun used ((n Int)) Int (+ other-shared (spill n)))
(define-fun total ((n Int)) Int (+ other-own (own n) (used n)))
(define-fun quota ((n Int)) Bool (or (< n protected) (< (used n) shared)))
(define-fun next () Int (+ seq 1))
(assert (and (>= seq 0) (>= other-own 0) (>= other-shared 0)
             (<= other-own (* (- groups 1) protected)) (<= (used seq) shared)))

; S03. Inductive accounting for a successful, fresh renewal. Replay and
; settlement do not change seq or the global counter.
(push)
(assert (quota seq))
(assert (or (> next (+ protected shared)) (> (used next) shared)
            (> (total next) extra) (distinct (total next) (+ (total seq) 1))
            (distinct (used next) (+ (used seq) (ite (< seq protected) 0 1)))))
(check-sat)
(pop)

; S04. An individual entitlement cannot be consumed by other owners,
; including when all shared attempts are gone.
(push)
(assert (< seq protected))
(assert (or (not (quota seq)) (>= (total seq) extra)
            (distinct (used next) (used seq))))
(check-sat)
(pop)

; S05. At any cut, all reserved future attempts plus unused shared
; attempts equal the physical renewal envelope exactly.
(define-fun future () Int
  (+ (- (* groups protected) (+ other-own (own seq))) (- shared (used seq))))
(push)
(assert (or (< future 0) (distinct (+ (total seq) future) extra)))
(check-sat)
(pop)

; All stale assignments, old and new, compete for one payment engine.
; A post-cut stale assignment and its NO_SEND are charged to the first
; intervening invalidating epoch. Pre-cut tasks are priced in pending.
(declare-const changes Int)
(declare-const stale-base Int)
(declare-const stale-extra Int)
(declare-const admitted Int)
(declare-const assigned Int)
(declare-const sent Int)
(declare-const finished Int)
(declare-const cancelled Int)
(declare-const prior-turns Int)
(declare-const active Int)
(declare-const begins Int)
(declare-const executes Int)
(declare-const collect Int)
(assert (and (<= 0 changes epochs) (>= stale-base 0) (>= stale-extra 0)
             (<= (+ stale-base stale-extra) (* payments changes))
             (<= 0 admitted extra) (<= 0 assigned (+ admitted stale-extra))
             (<= 0 sent admitted) (<= sent assigned) (<= 0 finished sent)
             (<= 0 cancelled stale-extra) (<= (+ sent cancelled) assigned)
             (<= 0 prior-turns turns) (<= 0 active 1) (<= active prior-turns)
             (<= 0 begins (- turns prior-turns)) (<= 0 executes (+ begins active))
             (<= 0 collect 1)))
(define-fun outlay () Int (+ admitted assigned sent finished cancelled))
(define-fun jobs () Int (+ changes (* 2 stale-base) outlay begins executes collect))

; S06. Includes a worker ticket already active at the cut.
(push)
(assert (> jobs (+ background (cost admitted))))
(check-sat)
(pop)

; S07. Each old unsettled row can pay for an already-stale Finish per
; outbound leg at the cut in addition to the complete remaining attempts.
; A renewal already pending at the cut is included among these old rows.
(push)
(assert (or (> (+ 2 (* 2 leg) 2) row) (> (+ 1 renewal) row)))
(check-sat)
(pop)

; The last successful extension in a trace. h, n, p are observed before
; its append. Continuations still see any earlier renewal records/rows.
; All quantities below are arbitrary integers in the stated bounds.
(declare-const inherited Bool)
(declare-const h Int)
(declare-const n Int)
(declare-const p Int)
(declare-const closes Int)
(declare-const withdrawals Int)
(declare-const before-extra Int)
(declare-const stored Int)
(define-fun cap () Int (ite inherited legacy live))
(define-fun cut ((bound Int) (debt Int) (cap-at-cut Int)) Bool
  (<= (+ h (* row (+ debt 1)) (reserve cap-at-cut)) bound))
(define-fun allowed () Bool (cut history p cap))
(define-fun ordinary-debt () Int
  (+ (* row (+ p 1 closes)) (* withdrawal withdrawals)))
(define-fun post () Int (+ ordinary-debt background (cost admitted)))
(define-fun final-h () Int (+ h post))
(define-fun final-n () Int (+ n 1 closes withdrawals admitted))
(assert (and (<= prefix n) (< n ordinary) (<= n h history)
             (<= 0 p n) (<= 0 closes cap) (<= 0 withdrawals original-rights)
             (<= 0 before-extra n) (<= (+ before-extra admitted) extra)
             (<= 0 stored (* h bytes))))

; S08. Old rules bind the *whole* pre-append height, so record and row
; safety holds irrespective of the accepted extension generation.
(push)
(assert allowed)
(assert (or (> final-h physical-history) (> final-n physical-rows)
            (> (+ h ordinary-debt jobs) physical-history)))
(check-sat)
(pop)

; S09. Identity records including header and opening. No pruning credit.
(push)
(assert allowed)
(assert (> (+ stored (* bytes post)) physical-bytes))
(check-sat)
(pop)

; S10. Ordinary key = user << 64 | id. A renewal also has bit 127
; and asset bit 80. The last two keys are the counters. Addition
; matches OR because the source fields occupy disjoint bit ranges.
(declare-const high Int)
(declare-const own-close Int)
(declare-const rights Int)
(declare-const normal-user Int)
(declare-const retry-user Int)
(declare-const retry-asset Int)
(declare-const other-user Int)
(declare-const other-asset Int)
(declare-const other-seq Int)
(define-fun counter () Int 340282366920938463463374607431768211455)
(define-fun key ((tag Int) (id Int)) Int (+ (* 18446744073709551616 tag) id))
(define-fun retry-key ((user Int) (asset Int) (id Int)) Int
  (+ 170141183460469231731687303715884105728
     (* 1208925819614629174706176 asset) (key user id)))
(assert (and (<= 0 high u64) (<= 0 own-close cap) (<= 0 rights 16)
             (<= (+ high own-close rights) u64)
             (<= 0 normal-user) (< normal-user owners)
             (<= 0 retry-user) (< retry-user owners)
             (<= 0 other-user) (< other-user owners)
             (<= 0 retry-asset 1) (<= 0 other-asset 1) (<= 1 other-seq u64)))
(push)
(assert (quota seq))
(assert (or (> next u32)
            (<= (retry-key retry-user retry-asset 1)
                (key normal-user (+ high own-close rights)))
            (>= (retry-key retry-user retry-asset u64) (- counter 1))
            (and (or (distinct retry-user other-user) (distinct retry-asset other-asset)
                     (distinct next other-seq))
                 (= (retry-key other-user other-asset other-seq)
                    (retry-key retry-user retry-asset next)))))
(check-sat)
(pop)

; S11. Ordinary terminal row checks subtract the retained TOTAL only.
; Each remaining allocation fits in the combined physical space even
; when additions from both namespaces interleave in arbitrary order.
(declare-const regular-used Int)
(assert (<= 0 regular-used old-rows))
(define-fun occupied () Int (+ regular-used (total seq)))
(define-fun regular-full () Bool
  (and (>= occupied old-rows) (>= (- occupied (total seq)) old-rows)))
(push)
(assert (or (distinct regular-full (= regular-used old-rows))
            (> (total seq) occupied)
            (> (+ occupied (- old-rows regular-used) future) physical-rows)
            (and (or (not regular-full) (quota seq)) (>= occupied physical-rows))))
(check-sat)
(pop)

; W01. Exact simultaneous worst-case arithmetic edge. This is a
; synthetic budget witness, not a claim about a reachable pool history.
(push)
(assert (and allowed (= final-h physical-history) (= final-n physical-rows)
             (= (+ stored (* bytes post)) physical-bytes)))
(check-sat)
(pop)
; W02. One owner/asset receives all shared uses and has no ordinary IDs.
(push)
(assert (and (= high u64) (quota seq) (= next 65544)))
(check-sat)
(pop)
; W03. The final protected use still fits after others exhaust the share.
(push)
(assert (and (= seq 7) (= (used seq) shared) (quota seq) (= (total next) extra)))
(check-sat)
(pop)

; C01. Allow a shared admission at equality.
(push)
(assert (and (>= seq protected) (<= (used seq) shared) (> (total next) extra)))
(check-sat)
(pop)
; C02. A shared counter or per-asset sequence cannot be u16.
(push)
(assert (and (quota seq) (> next 65535) (> (used next) 65535)))
(check-sat)
(pop)
; C03. Price a renewal at three records, forgetting its terminal Finish.
(push)
(assert (and (= admitted 1) (= stale-extra 0) (> outlay (* 3 admitted))))
(check-sat)
(pop)
; C04. Resending once on BadFee consumes three unpriced records.
(push)
(assert (and (= admitted 1) (= stale-extra 0) (= sent 1) (= finished 1)
             (> (+ outlay 3) (cost admitted))))
(check-sat)
(pop)
; C05. Budget just one write per stale assignment and cancellation.
(push)
(assert (> jobs (+ (* epochs (+ 1 payments)) (* 2 turns) 1 (cost admitted))))
(check-sat)
(pop)
; C06. Ordinary extension incorrectly uses the larger physical history.
(push)
(assert (and (cut physical-history p cap) (not allowed) (> final-h physical-history)))
(check-sat)
(pop)
; C07. Ignore pending rows at the last ordinary admission.
(push)
(assert (and (= p 1) (cut history 0 cap) (not allowed) (> final-h physical-history)))
(check-sat)
(pop)
; C08. Keep the old physical row ceiling.
(push)
(assert (and allowed (> final-n old-rows)))
(check-sat)
(pop)
; C09. Keep the old local byte ceiling.
(push)
(assert (and allowed (> (+ stored (* bytes post)) 12000000000)))
(check-sat)
(pop)
; C10. Use the legacy 64-position reserve after expansion.
(push)
(assert (and (not inherited) (cut history p legacy) (not allowed)
             (> final-h physical-history)))
(check-sat)
(pop)
; C11. Treat the renewal as an ordinary high-water increment.
(push)
(assert (and (quota seq) (> (+ high 1 own-close rights) u64)))
(check-sat)
(pop)
; C12. A raw total-row guard would steal an ordinary protected slot.
(push)
(assert (and (= regular-used (- old-rows 1)) (>= occupied old-rows)
             (not regular-full) (< occupied physical-rows)))
(check-sat)
(pop)
(exit)
