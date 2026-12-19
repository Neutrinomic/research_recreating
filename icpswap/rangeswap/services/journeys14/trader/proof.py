"""Check the inductive balance rules and concrete partial-fill cases offline."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
MODEL = HERE / "Balance.smt2"
CASES = HERE / "threshold.json"


def pin(file, expected):
    digest = sha256(file.read_bytes()).hexdigest()
    if digest != expected:
        raise ValueError(f"review changed input {file}")
    return digest


def observed(name, row):
    values = [row[k] for k in ("residual", "fee", "available", "reserved", "refund",
                              "outputReserved", "outputNet", "inputNet")]
    if not all(type(v) is int and v >= 0 for v in values):
        raise ValueError(name)
    residual, fee, dust, held, refund, promised, net, spent = values
    return f"""
(push)
(assert (= g {residual}))
(assert (= f {fee}))
(define-fun output () State (start 2995 2))
(define-fun heldOut () State (step output 2995 2 RefuseFee 3))
(define-fun heldIn () State (step (start g f) g f RefuseFee 4))
(define-fun restored () State (step heldOut 2995 2 Resume 2))
(define-fun pending () State (step restored 2995 2 Deliver 0))
(define-fun back () State (step (step (step heldIn g f Resume f) g f Deliver 0) g f Match 0))
(define-fun topped () State (step back g f Add 10))
(define-fun withdrawn () State (step topped g f Spend (+ 10 {dust})))
(define-fun confirmed () State (step pending 2995 2 Match 0))
(push)
(assert (and (= (available heldIn) {dust}) (= (held heldIn) {held})
             (= (held heldOut) {promised}) (= (paid heldOut) 0)
             (= (step heldOut 2995 2 Spend 2995) heldOut)
             (= (step heldOut 2995 2 Resume 3) heldOut)
             (= (paid back) {refund}) (= (held back) 0)
             (= (paid pending) {net}) (= (held pending) {promised})
             (= (step pending 2995 2 Wait 0) pending)
             (= (available withdrawn) 0)
             (= (+ (paid withdrawn) (- (spent withdrawn) f)) {spent})
             (= (held confirmed) 0) (= (paid confirmed) {net})
             (= (step confirmed 2995 2 Match 0) confirmed)))
(echo "{name}")
(check-sat)
(pop)
(push)
(assert (or (distinct (available heldIn) {dust}) (distinct (held heldIn) {held})
            (distinct (paid back) {refund}) (distinct (held pending) {promised})
            (distinct (transfers confirmed) 1) (distinct (paid confirmed) {net})
            (distinct (+ (paid withdrawn) (- (spent withdrawn) f)) {spent})))
(echo "{name} changed")
(check-sat)
(pop)
(pop)
"""


def check():
    solver = Path(shutil.which("z3")).resolve()
    pins = dict(model=pin(MODEL, "b9955ba20c63f18858dff39c0fc2e9727c897add5d57f11ddc56b2cbe912a226"),
                receipts=pin(CASES, "03a5d06f5fc1ebf11485bf0a8d1cd48ae1c3fb3cc09c98094236a22928281f52"),
                solver=pin(solver, "83c45d593a796f35d053a2e6830e8f56f6068e2b9311ca933d423a05eb372037"))
    cases = json.loads(CASES.read_bytes())["outcomes"]
    program = MODEL.read_text()
    expected = ["unsat"] * 10 + ["sat"] * 5
    for name in ("below", "equal", "above"):
        program += observed(name, cases[name])
        expected.extend(("sat", "unsat"))
    result = subprocess.run([solver, "-in", "-smt2"], input=program, text=True, timeout=30,
                            check=True, capture_output=True)
    lines = result.stdout.splitlines()
    labels = lines[::2]
    if result.stderr or lines[1::2] != expected or len(set(labels)) != len(labels):
        raise ValueError((lines, result.stderr))
    return dict(scope="Ordinary swap payment, ideal integer amounts and truthful ledger verdicts",
                pins=pins, program=sha256(program.encode()).hexdigest(),
                results=dict(zip(labels, expected, strict=True)))


if __name__ == "__main__":
    print(json.dumps(check(), indent=2))
