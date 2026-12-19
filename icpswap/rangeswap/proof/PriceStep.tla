----------------------------- MODULE PriceStep -----------------------------
EXTENDS Integers, ICRules
CONSTANT RoundOutputUp
VARIABLES zeroForOne, start, liquidity, gross, minimum, outcome, book
vars == <<zeroForOne, start, liquidity, gross, minimum, outcome, book>>

\* A single exact-input step, with the target also the end of liquidity.
\* Small scales keep every intermediate within TLC's integer range.
Q == 16
Base == 10
Rate == 1
Target == IF zeroForOne THEN start - 4 ELSE start + 4
Ceil(n,d) == (n + d - 1) \div d
Usable == (gross * (Base - Rate)) \div Base
Distance(x) == IF zeroForOne THEN start - x ELSE x - start

Cost(x) ==
    IF zeroForOne THEN Ceil(liquidity * Q * Distance(x), start * x)
    ELSE Ceil(liquidity * Distance(x), Q)
Output(n,d) == IF RoundOutputUp THEN Ceil(n,d) ELSE n \div d
Proceeds(x) ==
    IF zeroForOne THEN Output(liquidity * Distance(x), Q)
    ELSE Output(liquidity * Q * Distance(x), start * x)
NextPrice ==
    IF Usable >= Cost(Target) THEN Target
    ELSE IF zeroForOne THEN Ceil(liquidity * Q * start, liquidity * Q + Usable * start)
    ELSE start + (Usable * Q) \div liquidity
Quote ==
    LET x == NextPrice
        input == IF Cost(x) > gross THEN gross ELSE Cost(x)
        fee == IF x = Target THEN Ceil(input * Rate, Base - Rate) ELSE gross - input
    IN [price |-> x, curve |-> input, fee |-> fee, output |-> Proceeds(x)]

Original == [price |-> start, curve |-> 0, fee |-> 0, output |-> 0]
Init ==
    /\ zeroForOne \in BOOLEAN /\ start \in {14, 16, 18}
    /\ liquidity \in {9, 12, 16} /\ gross \in 1..10 /\ minimum \in {0, 2, 4}
    /\ outcome = "Preview" /\ book = Original
Execute ==
    /\ outcome = "Preview"
    /\ outcome' = IF Quote.output = 0 THEN "Zero"
                  ELSE IF Quote.output < minimum THEN "Slippage" ELSE "Filled"
    /\ book' = Commit(book, Quote, outcome' = "Filled", TRUE)
    /\ UNCHANGED <<zeroForOne, start, liquidity, gross, minimum>>
Next == Execute \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Compare amounts to exact rational deltas without using division or Ceil.
RoundedUp(value,n,d) == (value - 1) * d < n /\ n <= value * d
RoundedDown(value,n,d) == value * d <= n /\ n < (value + 1) * d
Affordable(x) ==
    IF zeroForOne THEN liquidity * Q * (start - x) <= Usable * start * x
    ELSE liquidity * (x - start) <= Usable * Q
CheckedStep ==
    LET r == Quote
        x == r.price
        delta == liquidity * Distance(x)
        step == IF zeroForOne THEN -1 ELSE 1
    IN /\ Distance(x) \in 0..4
       /\ Affordable(x) /\ (x = Target \/ ~Affordable(x + step))
       /\ RoundedDown(Usable, gross * (Base - Rate), Base)
       /\ IF zeroForOne
          THEN RoundedUp(r.curve, delta * Q, start * x) /\ RoundedDown(r.output, delta, Q)
          ELSE RoundedUp(r.curve, delta, Q) /\ RoundedDown(r.output, delta * Q, start * x)
       /\ r.curve + r.fee <= gross /\ r.fee >= 0
       /\ IF x = Target THEN RoundedUp(r.fee, r.curve * Rate, Base - Rate)
          ELSE r.curve + r.fee = gross
       /\ IF outcome = "Filled"
          THEN book = r /\ book.output > 0 /\ book.output >= minimum
          ELSE book = Original /\ (r.output = 0 \/ r.output < minimum)

SafePriceStep == IF outcome = "Preview" THEN book = Original ELSE CheckedStep

NeverToken0Partial == ~(outcome = "Filled" /\ zeroForOne /\ book.price # Target)
NeverToken1Partial == ~(outcome = "Filled" /\ ~zeroForOne /\ book.price # Target)
NeverCrossed == ~(outcome = "Filled" /\ book.price = Target /\ book.curve + book.fee < gross)
NeverZeroRefusal == ~(outcome = "Zero" /\ NextPrice # start /\ minimum = 0)
NeverSlippageRefusal == ~(outcome = "Slippage" /\ Quote.output > 0 /\ book = Original)
=============================================================================
