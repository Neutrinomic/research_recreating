"""Independent expected refusal codes and the public-state projection."""
ABSTRACTIONS = [
    "One configured registry, factory role, two uploaders, approver and controller. Controller guard is trusted at configuration.",
    "First session is a two-page image. Later sessions use one page. Length and header checks are direct test assertions.",
    "Digest labels 1 and 2 mean matching and wrong. The raw bytes are verified separately. Hash computation is outside the relation.",
    "The induction watches first and active sessions. Native and installed readers separately verify every retained version.",
    "One synchronous update per step. No reinstallation, asynchronous delivery, maintenance pause or network failure is inferred.",
]

NAMES = ["Setup", "Start", "Append", "Seal", "Clear", "Publish"]


def pages(session):
    return 2 if session == 1 else 1


def value(name, values):
    if any(type(x) is not int or x < 0 for x in values):
        raise ValueError("invalid scalar observation")
    return "(" + name + " " + " ".join(map(str, values)) + ")"


def state(view):
    ready, high, owner, claim, seen, sealed, active, version, cleared, first = view
    count = pages(high) if owner else 0
    return value("Book", [ready, high, owner, claim, count, seen, sealed, active, version, cleared, first])


def request(command):
    op, session, actor, arg = command
    count = pages(session)
    digest = arg if op in (1, 2) else 1
    index = 1 if op == 2 else 0
    if op == 4:
        index = 1 if arg == 1 else count
    return value("Request", [op, session, actor, digest, count, index,
                             int(op == 4 and arg == 3), arg if op == 5 else 0])


def expected(before, action):
    op, session, actor, arg = action
    ready, high, owner, claim, seen, sealed, _, version, _, _ = before
    if op == 0:
        return 2 if ready else 0
    if not ready:
        return 3
    if op in (1, 2):
        if not owner:
            return 0 if op == 1 and session == high + 1 else 2
        if actor != owner:
            return 3
        return 0 if (session == high and not sealed and seen == op - 1 and claim == arg) else 2
    if not owner:
        return 2
    if op == 3:
        if actor != owner:
            return 3
        if session != high or sealed:
            return 2
        if seen != pages(high):
            return 4
        return 5 if claim != 1 else 0
    if op == 4:
        if actor not in (owner, 3):
            return 3
        return 0 if session == high and arg == (3 if sealed else seen) else 2
    if op == 5:
        if actor != 3:
            return 3
        if session != high or arg != version + 1:
            return 2
        return 0 if sealed else 4
    raise ValueError("unrecognized operation")


def project(row):
    op = NAMES[row["action"][0]]
    code = expected(row["before"], row["action"])
    return dict(projection="approved-and-staged", operation=op, reply=[code],
                before=state(row["before"]), after=state(row["after"]),
                actions=[request(row["action"])], cases=["Reject" if code else op])
