"""Generate decimal-string outcomes from unmodified Motoko modules in a scratch tree."""

from pathlib import Path
import subprocess

UNIT = 100_000_000


def spot(name, book, quantity=UNIT, price=101 * UNIT, *, kind="limit", side="buy",
         maker=None, taker=None, levels=(0, 0), slippage=5_000_000):
    seller = 250 * UNIT, 3 * UNIT
    buyer = 250 * UNIT, 0
    maker = maker or (seller if side == "buy" else buyer)
    taker = taker or (buyer if side == "buy" else seller)

    def wallet(pair, level):
        return dict(cash=str(pair[0]), sol=str(pair[1]), level=level)

    data = dict(name=name, kind=kind, side=side, quantity=str(quantity), price=str(price),
                slippage=str(slippage), maker=wallet(maker, levels[0]), taker=wallet(taker, levels[1]),
                book=[dict(price=str(p), quantity=str(q)) for p, q in book])
    args = [f"#{kind}", f"#{side}", quantity, price, slippage, *maker, levels[0], *taker,
            levels[1], "[" + ",".join(f"({p},{q})" for p, q in book) + "]"]
    return data, args


def cases():
    u = UNIT
    one = [(100*u, u)]
    thin = [(101*u, u), (100*u, u)]
    fractional = [(999_000_000, 3_333_333_333)]
    sell = dict(side="sell", price=999_000_000, quantity=3_333_333_333,
                taker=(0, 3_333_333_333))
    # Prices in the market and FOK cases are absolute caps or floors.
    for row in [
        spot("worked-trade", one, 2*u, maker=(250*u, u)),
        spot("empty", []),
        spot("non-crossing-limit", [(102*u, u)]),
        spot("sell-at-resting-bid", one, side="sell", price=99*u),
        spot("better-price-first", thin, 150_000_000),
        spot("fifo-within-level", one + one, 150_000_000),
        spot("limit-residual", thin, 2*u, price=100*u),
        spot("per-fill-rounding", [(100*u + 1, 50_000_101), (100*u + 3, 50_000_103)], u+204),
        spot("mixed-levels", one, levels=(1, 3)),
        spot("maker-top-tier", one, levels=(4, 4)),
        spot("market-partial", one, 2*u, kind="market"),
        spot("market-price-cap", thin, 2*u, price=100*u, kind="market"),
        spot("market-slippage", thin, 2*u, slippage=0, kind="market"),
        spot("fok-thin", one, 2*u, kind="fok"),
        spot("fok-full", thin, 2*u, kind="fok"),
        spot("fok-out-of-band", thin, 2*u, slippage=0, kind="fok"),
        spot("fok-buyer-exact", one, kind="fok", taker=(10_010_000_000, 0)),
        spot("fok-buyer-short", one, kind="fok", taker=(10_009_999_999, 0)),
        spot("maker-floor-exact", fractional, kind="fok", maker=(33_316_649_995, 0), **sell),
        spot("maker-floor-short", fractional, kind="fok", maker=(33_316_649_994, 0), **sell),
        spot("unfunded-maker", fractional, kind="market", maker=(33_316_649_994, 0), **sell),
    ]:
        yield "spot", *row
    for name, asset, side, price, collateral, debt in [
        ("btc-long", "BTC", "buy", 100*u, 50*u, 0),
        ("eth-short", "ETH", "sell", 100*u, 50*u, 0),
        ("icp-long", "ICP", "buy", 100*u, 50*u, 0),
        ("sol-long", "SOL", "buy", 100*u, 50*u, 0),
        ("sol-short", "SOL", "sell", 100*u, 50*u, 0),
        ("at-initial", "SOL", "buy", 101*u, 125*u, 100*u),
        ("at-maintenance", "SOL", "sell", 99*u, 115*u, 100*u),
        ("impaired", "SOL", "buy", 101*u, 110*u, 100*u),
        ("underwater", "SOL", "buy", 101*u, 80*u, 100*u),
        ("rounding", "SOL", "buy", 100*u+1, 150*u, 100*u+1),
        ("delta-nonnegative", "SOL", "buy", 60*u, 50*u, 0),
    ]:
        data = dict(name=name, asset=asset, side=side, oracle=str(100*u), price=str(price),
                    collateral=str(collateral), debt=str(debt))
        yield "margin", data, [f'"{asset}"', f"#{side}", 100*u, price, collateral, debt]
    for name, balance, lock, supply, locked, held, nav in [
        ("fully-liquid", 100*u, 0, 500*u, 0, 500*u, 500*u),
        ("loan-outstanding", 100*u, 0, 500*u, 0, 300*u, 500*u),
        ("after-max-exit", 40*u, 40*u, 440*u, 40*u, 240*u+24_000_000, 440*u+24_000_000),
        ("another-holder", 100*u, 0, 440*u, 40*u, 240*u+24_000_000, 440*u+24_000_000),
        ("arrears", 100*u, 0, 500*u, 0, 500*u, 475*u),
        ("nonintegral", 100*u+1, 3*u+7, 500*u, 30*u, 312*u+2, 502*u+3),
    ]:
        data = dict(name=name, balance=str(balance), lock=str(lock), supply=str(supply),
                    totalLocked=str(locked), held=str(held), nav=str(nav), keepBps=9960)
        yield "vault", data, [balance, lock, supply, locked, held, nav, 9960]
    for name, value, supply, nav, weight in [
        ("first-mint", 50*u, 0, 0, 0),
        ("underweight", 50*u, 500*u, 550*u, 10_000_000),
        ("target", 50*u, 500*u, 550*u, 20_000_000),
        ("overweight", 50*u+1, 500*u, 550*u, 28_000_007),
        ("fee-cap", 50*u, 500*u, 550*u, 60_000_000),
    ]:
        data = dict(name=name, value=str(value), supply=str(supply), nav=str(nav),
                    weight=str(weight), target="20000000")
        yield "deposit", data, [value, supply, nav, weight, 20_000_000]


def parse(domain, case, raw):
    if domain != "spot":
        keys = {
            "margin": ("ltv", "deltaPerUnit", "headroom", "fillRoom", "healthRoom", "expectedLoss"),
            "vault": ("capLp", "capUsd", "payoutAtCap", "lockAfterExit"),
            "deposit": ("multiplier", "effective", "minted"),
        }
        return dict(zip(keys[domain], raw, strict=True))
    mc, ms, mf, tc, ts, tf, vault, treasury, filled, remaining, book, prints = raw
    trades = [dict(zip(("quantity", "price"), item.split(":"), strict=True))
              for item in prints.split(",") if item]
    book = book.split(",") if book else []
    checks = [
        int(mc)+int(tc)+int(vault)+int(treasury) == int(case["maker"]["cash"])+int(case["taker"]["cash"]),
        int(ms)+int(ts) == int(case["maker"]["sol"])+int(case["taker"]["sol"]),
        int(vault)+int(treasury) == int(mf)+int(tf),
        int(filled) == sum(int(t["quantity"]) for t in trades),
        int(filled)+int(remaining) == int(case["quantity"]),
        len(book) == len(case["book"]),
        case["kind"] != "fok" or not (int(filled) and int(remaining)),
    ]
    if not all(checks):
        raise ValueError(f"{case['name']} failed consistency checks {checks}")
    return dict(maker=dict(cash=mc, sol=ms, fee=mf), taker=dict(cash=tc, sol=ts, fee=tf),
                vault=vault, treasury=treasury, filled=filled, remaining=remaining, book=book, trades=trades)


def generate(tree, moc_cmd, revision):
    # The source commit is fixed by the caller. Lift actor function bodies verbatim,
    # dropping only the actor-specific storage modifier on three constants.
    actor = (tree / "src/backend/main.mo").read_text().splitlines()
    fees = actor[1216:1218] + actor[7374:7386] + actor[7396:7412]
    template = Path(__file__).with_name("Fixture.mo.in").read_text()
    script = template.replace("// INSERT_ACTOR_FEES", "\n".join(fees).replace("transient let", "let"))
    calls = []
    inputs = {}
    for domain, data, args in cases():
        name = data["name"]
        if name in inputs:
            raise ValueError(f"duplicate vector {name}")
        inputs[name] = (domain, data)
        calls.append(f'{domain}("{name}", {", ".join(map(str,args))});')
    (tree / "tests/Fixture.mo").write_text(script.replace("// INSERT_CASES", "\n".join(calls)))
    run = subprocess.run([*moc_cmd, "-r", "tests/Fixture.mo"], cwd=tree, text=True, stdout=subprocess.PIPE, check=True)
    results = dict(revision=revision, unit=str(UNIT))
    for line in run.stdout.splitlines():
        name, *raw = line.split("\t")
        domain, data = inputs.pop(name)
        data["expected"] = parse(domain, data, raw)
        results.setdefault(domain, []).append(data)
    if inputs:
        raise ValueError(f"missing vectors {list(inputs)}")
    return results
