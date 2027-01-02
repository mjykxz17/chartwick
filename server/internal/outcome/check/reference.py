#!/usr/bin/env python3
"""Scores made-up marks a second time, in another way than the Go code, and writes cases.json.

    python3 reference.py            writes cases.json beside this file
    go test ./internal/outcome -run Reference -v    compares and prints the largest error

Written from docs/OUTCOMES.md. What is done differently: numbers are fractions; every mark looks through all days one by one; weights are
whole seconds, so nothing is rounded before the end; what overlaps is found by comparing each mark with all that were scored before it.
"""
import json
import math
import random
from fractions import Fraction as F
from pathlib import Path

DAY = 86400


def days(rng, n, first, swing, coin):
    """Bars of weekdays from 14:30 to 21:00 UTC, or of whole days."""
    out, p, d = [], first, 0
    while len(out) < n:
        if coin or d % 7 < 5:
            start = 1_700_438_400 + d * DAY + (0 if coin else 52200)
            end = start + (DAY if coin else 23400)
            o = p if coin else p * math.exp(rng.gauss(0, swing / 2))
            walk = [o]
            for _ in range(6):
                walk.append(walk[-1] * math.exp(rng.gauss(0, swing / 2.5)))
            p = walk[-1]
            bar = [round(x, 2) for x in (o, max(walk), min(walk), p)]
            out.append([start, end, *bar])
        d += 1
    return out


def make(rng, name, symbols, count, now_at):
    marks = []
    for i in range(count):
        sym = rng.choice(sorted(symbols))
        s = symbols[sym]
        k = rng.randrange(40, len(s["days"]))
        d = s["days"][k]
        # within the session, after it, or, now and then, at its very start
        at = d[0] + rng.choice([0, rng.randrange(1, d[1] - d[0]), rng.randrange(1, d[1] - d[0]), d[1] - d[0] + 1800])
        price = rng.uniform(d[4], d[3])
        for t, new, old in s["splits"]:
            if t > at:
                price *= new / old
        if i % 17 == 5:
            price *= 2  # no price of that day
        marks.append([f"m{i}", sym, at, round(price, 4)])
    first = symbols[sorted(symbols)[0]]["days"]
    return dict(name=name, symbols=symbols, marks=marks, now=first[now_at][1] - 60)


def quantile(pairs, q):
    """The smallest value with at least the share q of the weight at or under it."""
    total = sum(w for _, w in pairs)
    return min(v for v, w in pairs if w > 0 and sum(y for x, y in pairs if x <= v) >= q * total)


def score(case, n):
    done, results, usual_rows = [], [], []
    for id_, sym, at, price in sorted(case["marks"], key=lambda m: (m[2], m[1], m[0])):
        s = case["symbols"][sym]
        bars = [[b[0], b[1], *(F(str(x)) for x in b[2:])] for b in s["days"]]
        row = dict(id=id_, status="")
        results.append(row)
        before = [k for k, b in enumerate(bars) if b[0] <= at]
        if not before or at - bars[before[-1]][1] > 14 * DAY:
            row["status"] = "no_days"
            continue
        i = before[-1]
        start, end, _, high, low, _ = bars[i]
        p = F(str(price))
        for t, new, old in s["splits"]:
            if t > at:
                p = p * old / new
        if p * F(13, 10) < low or p > high * F(13, 10):
            row["status"] = "price"
            continue
        if any(o["sym"] == sym and at < o["until"] for o in done):
            row["status"] = "overlap"
            continue
        gone = min(at - start, end - start)
        left = end - start - gone
        windows = [k for k in range(len(bars)) if k + n < i][-250:]
        if len(windows) < 60:
            row["status"] = "no_days"
            continue
        if i + n >= len(bars) or bars[i + n][1] > case["now"]:
            row["status"] = "pending"
            continue
        usual = [(bars[k + n][5] / bars[k][2] - 1, left) for k in windows] + [(bars[k + n][5] / bars[k][5] - 1, gone) for k in windows]
        whole = F(sum(w for _, w in usual))
        move = bars[i + n][5] / p - 1
        rank = sum(w * (F(1) if abs(v) < abs(move) else F(1, 2) if abs(v) == abs(move) else 0) for v, w in usual) / whole
        row.update(status="scored", until=bars[i + n][1], move=float(move), rank=float(rank))
        done.append(dict(sym=sym, at=at, until=bars[i + n][1], move=move, rank=rank))
        usual_rows.append((sum(w for v, w in usual if v > 0) / whole, quantile([(abs(v), w) for v, w in usual], F(1, 2)),
                           quantile(usual, F(1, 4)), quantile(usual, F(3, 4))))
    groups = []
    for o in done:
        if not groups or o["at"] >= groups[-1][0]["until"]:
            groups.append([])
        groups[-1].append(o)
    k = len(groups)
    out = dict(days=n, results=results, scored=len(done), moments=k, verdict="too_early", rank=0, bar=0)
    if k:
        mean = sum(sum(o["rank"] for o in g) / len(g) for g in groups) / k
        # the normal quantile, by bisection of the error function
        lo, hi = 0.0, 5.0
        for _ in range(100):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if math.erfc(mid / math.sqrt(2)) / 2 > 0.05 else (lo, mid)
        bar = 0.5 + lo * math.sqrt(1 / 12 / k)
        if k >= 10:
            out["verdict"] = "stands_out" if mean > bar else "no_different"
        sizes = sorted(abs(o["move"]) for o in done)
        m = len(sizes)
        typical = sizes[m // 2] if m % 2 else (sizes[m // 2 - 1] + sizes[m // 2]) / 2
        up, size, low, high = (float(sum(r[j] for r in usual_rows) / m) for j in range(4))
        out.update(rank=float(mean), bar=bar, up=sum(o["move"] > 0 for o in done), typical=float(typical), usualUp=up, usualSize=size,
                   usualLow=low, usualHigh=high)
    return out


def main():
    rng = random.Random(7)
    share = dict(days=days(rng, 330, 200, 0.015, False), splits=[])
    share["splits"] = [[share["days"][250][0], 4, 1], [share["days"][300][0], 1, 2]]
    cases = [
        make(rng, "a share that was split twice", {"US:AAA": share}, 60, 326),
        make(rng, "a coin", {"XYZUSDT": dict(days=days(rng, 400, 3, 0.05, True), splits=[])}, 60, 399),
        make(rng, "a list", {f"US:B{i}": dict(days=days(rng, 200, 50 + i, 0.02, False), splits=[]) for i in range(4)}, 70, 198),
    ]
    for c in cases:
        c["cards"] = [score(c, n) for n in (1, 5, 21)]
    text = json.dumps(cases, separators=(",", ":"))
    Path(__file__).with_name("cases.json").write_text(text + "\n")


main()
