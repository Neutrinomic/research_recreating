; One critical proposal bound to revision zero and two owners. The mathematical
; relation allows an arbitrary finite string of retries, votes and refusals.
(declare-datatype State ((Book (members Int) (live Int) (longer Int) (phase Int)
    (basis Int) (vote Int) (total Int) (yes Int) (no Int) (fans Int) (fee Int)
    (rev Int) (held Int) (lost Int) (written Int) (due Int))))
(declare-datatype Action (Join Start File Extend Scan Support Oppose Outsider Deadline Early Execute Stale))
(define-fun Initial ((s State)) Bool (= s (Book 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0)))
(define-fun wins ((s State)) Bool
  (and (>= (* 100 (yes s)) (* 20 (total s))) (>= (fans s) 2)
       (> (* 100 (yes s)) (* 67 (+ (yes s) (no s))))))
; Reserve the publication, other voter's seat, finalization and fee change.
; A successful decision retains one slot for the already authorized fee.
(define-fun Need ((p Int) (v Int)) Int
  (ite (= p 1) 4 (ite (= p 2) (ite (= v 0) 3 2) (ite (= p 3) 1 0))))
(define-fun Invariant ((s State)) Bool
  (and (<= 0 (members s) 2) (<= 0 (live s) 1) (<= 0 (longer s) (live s))
       (=> (= (live s) 1) (= (members s) 2)) (=> (= (live s) 0) (= (phase s) 0))
       (<= 0 (phase s) 5) (<= 0 (vote s) 2) (>= (written s) 0)
       (ite (= (phase s) 0) (= (basis s) 0) (<= 9 (basis s) (+ 9 (longer s))))
       (=> (< (phase s) 2) (= (vote s) 0))
       (= (total s) (ite (< (phase s) 2) 0 (+ 9 (basis s))))
       (= (yes s) (ite (< (phase s) 2) 0 (ite (= (vote s) 1) (total s) 9)))
       (= (no s) (ite (= (vote s) 2) (basis s) 0))
       (= (fans s) (ite (< (phase s) 2) 0 (ite (= (vote s) 1) 2 1)))
       (=> (>= (phase s) 3) (= (wins s) (distinct (phase s) 4)))
       (= (rev s) (ite (= (phase s) 5) 1 0)) (= (fee s) (+ 1 (rev s)))
       (= (held s) (ite (<= 1 (phase s) 2) 1 0))
       (= (lost s) (ite (= (phase s) 4) 1 0))
       (= (due s) (Need (phase s) (vote s)))))
(define-fun Safety ((s State)) Bool
  (and (<= (+ (yes s) (no s)) (total s))
       (=> (= (rev s) 1) (and (= (live s) 1) (= (fans s) 2) (wins s)))
       (=> (= (phase s) 2) (>= (due s) 2))
       (=> (= (phase s) 3) (= (due s) 1))))
(define-fun Enroll ((s State) (a Action) (t State)) Bool (and (= a Join) (< (members s) 2)))
(define-fun Activate ((s State) (a Action) (t State)) Bool (and (= a Start) (= (members s) 2) (= (live s) 0)))
(define-fun Propose ((s State) (a Action) (t State)) Bool (and (= a File) (= (phase s) 0) (= (live s) 1)))
(define-fun Relock ((s State) (a Action) (t State)) Bool (and (= a Extend) (= (live s) 1) (= (longer s) 0)))
(define-fun Publish ((s State) (a Action) (t State)) Bool (and (= a Scan) (= (phase s) 1)))
(define-fun Cast ((s State) (a Action) (t State)) Bool
  (and (or (= a Support) (= a Oppose)) (= (phase s) 2) (= (vote s) 0)))
(define-fun Decide ((s State) (a Action) (t State)) Bool (and (= a Deadline) (= (phase s) 2)))
(define-fun Change ((s State) (a Action) (t State)) Bool (and (= a Execute) (= (phase s) 3) (= (rev s) 0)))
(define-fun Refuse ((s State) (a Action) (t State)) Bool
  (not (or (Enroll s a t) (Activate s a t) (Propose s a t) (Relock s a t)
           (Publish s a t) (Cast s a t) (Decide s a t) (Change s a t))))
(define-fun Enabled ((s State) (a Action)) Bool true)
(define-fun Next ((s State) (a Action) (t State)) Bool
  (let ((m (members s)) (l (live s)) (x (longer s)) (p (phase s)) (b (basis s)) (v (vote s))
        (w (total s)) (y (yes s)) (n (no s)) (f (fans s)) (j (+ 1 (written s))))
    (= t
      (ite (Enroll s a t) (Book (+ 1 m) 0 0 0 0 0 0 0 0 0 1 0 0 0 j 0)
      (ite (Activate s a t) (Book 2 1 0 0 0 0 0 0 0 0 1 0 0 0 j 0)
      (ite (Propose s a t) (Book m l x 1 (+ 9 x) 0 0 0 0 0 1 0 1 0 j 4)
      (ite (Relock s a t) (Book m l 1 p b v w y n f (fee s) (rev s) (held s) (lost s) j (due s))
      (ite (Publish s a t) (Book m l x 2 b 0 (+ 9 b) 9 0 1 1 0 1 0 j (- (due s) 1))
      (ite (Cast s a t) (ite (= a Support) (Book m l x p b 1 w (+ y b) n 2 1 0 1 0 j (- (due s) 1))
                                            (Book m l x p b 2 w y b f 1 0 1 0 j (- (due s) 1)))
      (ite (Decide s a t) (Book m l x (ite (wins s) 3 4) b v w y n f 1 0 0 (ite (wins s) 0 1) j (ite (wins s) 1 0))
      (ite (Change s a t) (Book m l x 5 b v w y n f 2 1 0 0 j (- (due s) 1))
           s)))))))))))
(define-fun RollSafe ((s State) (a Action) (t State)) Bool
  (and (=> (>= (phase s) 1) (= (basis t) (basis s)))
       (=> (Publish s a t) (and (= (total t) (+ 9 (basis s))) (= (yes t) 9)))))
(define-fun BallotSafe ((s State) (a Action) (t State)) Bool
  (and (=> (distinct (vote s) (vote t)) (and (Cast s a t) (= (vote s) 0)
      (= (+ (yes t) (no t)) (+ (yes s) (no s) (basis s)))))
       (=> (Decide s a t) (= (= (phase t) 3) (and (wins s) (= (vote s) 1))))))
(define-fun PolicySafe ((s State) (a Action) (t State)) Bool
  (=> (or (distinct (rev s) (rev t)) (distinct (fee s) (fee t)))
      (and (= a Execute) (= (phase s) 3) (wins s) (= (live s) 1)
           (= (rev s) 0) (= (rev t) 1) (= (fee t) 2))))
(define-fun VoteRoom ((s State) (a Action) (t State)) Bool
  (and (= (due t) (Need (phase t) (vote t)))
       (= (written t) (+ (written s) (ite (Refuse s a t) 0 1)))
       (=> (and (<= 1 (phase s) 3) (not (Relock s a t)))
           (<= (+ (written t) (due t)) (+ (written s) (due s))))))
(define-fun RefusalFrame ((s State) (a Action) (t State)) Bool (=> (Refuse s a t) (= s t)))
