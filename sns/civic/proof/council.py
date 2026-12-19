"""Map every native edge and each fresh-installed update to one Council step."""
ABSTRACTIONS = [
    "One fee proposal at fixed ID 1, two funded seats and room for one scan, one vote, closure and fee execution.",
    "The observed reserved count includes the fee execution until rejection or execution. Expiry and external effects are separate.",
    "Registration and activation use trusted swap and treasury inputs. The installed run checks balances on two ledgers.",
    "Deadline and Execute denote sampled instants at expiry and one day later. The early action is at expiry.",
    "Clocks, callback interleaving, cursor pages beyond the first and other proposals are checked separately.",
    "The public title notes the second weight at submission. The adapters check both published seats independently.",
    "The native reducer accepts commands for one specific ID. Idempotent public wrappers are exercised separately.",
]
OPS = ("Join", "Start", "File", "Extend", "Scan", "Support", "Oppose",
       "Outsider", "Deadline", "Early", "Execute", "Stale")
CASES = ("Enroll", "Activate", "Propose", "Relock", "Publish", "Cast", "Cast",
         "Refuse", "Decide", "Refuse", "Change", "Refuse")


def book(row):
    if len(row) != 16 or min(row) < 0:
        raise ValueError("unexpected council observation")
    return "(Book " + " ".join(map(str, row)) + ")"


def project(row):
    op, = row["action"]
    if not 1 <= op <= len(OPS):
        raise ValueError("unknown council action")
    n, live, longer, phase, _, vote, _, _, _, _, _, revision, *_ = row["before"]
    can_vote = phase == 2 and vote == 0
    accepted = (n < 2, n == 2 and not live, live and phase == 0, live and not longer,
                phase == 1, can_vote, can_vote, False, phase == 2, False,
                phase == 3 and revision == 0, False)[op - 1]
    case = CASES[op - 1] if accepted else "Refuse"
    return dict(projection="council", operation=OPS[op-1], reply=[int(accepted)],
                before=book(row["before"]), after=book(row["after"]),
                actions=[OPS[op-1]], cases=[case])
