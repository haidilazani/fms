"""Scored fuzzy bank reconciliation (FR-11, thesis §6.5 and Appendix C).

Candidates: same sign, amount equal (+-0.005) or bank amount lower by up to the fee tolerance
(bank charges), date lag within [-1, +4] days.
score = 0.5 * amount + 0.2 * date proximity + 0.3 * description similarity (sequence-matcher ratio);
one-to-one greedy assignment in descending score with a minimum score of 0.62.
"""
from __future__ import annotations

import difflib
import re
from datetime import date

NOISE = re.compile(r"\b(DUITNOW|IBG|FPX|GIRO|INSTANT|RENTAS|TRF|TRANSFER|CR|DR|DEBIT|CREDIT|PYMT|PAYMENT|RECEIPT|FROM|TO|SETTLE|"
                   r"SDN|BHD|BERHAD|PLT|ENT|ENTERPRISE|INV|BILL|REF\w*)\b")


def _norm(s: str) -> str:
    s = NOISE.sub(" ", (s or "").upper())
    return re.sub(r"[^A-Z]", "", s)


def match(bank: list[dict], ledger: list[dict], min_score: float = 0.62, fee_tolerance: float = 3.0,
          lag_min: int = -1, lag_max: int = 4) -> dict:
    led = sorted(ledger, key=lambda x: abs(float(x["amount"])))
    led_amounts = [abs(float(x["amount"])) for x in led]
    cands = []
    import bisect
    for b in bank:
        ba, bd = float(b["amount"]), date.fromisoformat(b["date"])
        lo = bisect.bisect_left(led_amounts, abs(ba) - 0.01)
        hi = bisect.bisect_right(led_amounts, abs(ba) + fee_tolerance + 0.01)
        bdesc = _norm(b["description"])
        for l in led[lo:hi]:
            la = float(l["amount"])
            if (la > 0) != (ba > 0):
                continue
            lag = (bd - date.fromisoformat(l["date"])).days
            if lag < lag_min or lag > lag_max:
                continue
            diff = abs(la) - abs(ba)                         # positive when the bank deducted a fee
            amt_s = 1.0 if abs(diff) < 0.005 else (0.75 if 0 < diff <= fee_tolerance else 0.0)
            if amt_s == 0:
                continue
            ldesc = _norm(l["description"])
            sim = difflib.SequenceMatcher(None, bdesc, ldesc[: max(len(bdesc), 1)]).ratio() if bdesc and ldesc else 0.0
            if bdesc and ldesc and (bdesc in ldesc or ldesc in bdesc):
                sim = max(sim, 0.9)
            date_s = 1 - abs(lag) / max(abs(lag_min), lag_max)
            sc = 0.5 * amt_s + 0.2 * date_s + 0.3 * sim
            cands.append((sc, b["id"], l["id"], {"amount": amt_s, "date": round(date_s, 3), "description": round(sim, 3),
                                                  "amount_difference": round(diff, 2), "lag_days": lag}))
    cands.sort(key=lambda c: -c[0])
    used_b, used_l, matches = set(), set(), []
    n_cands = {}
    for c in cands:
        n_cands[c[1]] = n_cands.get(c[1], 0) + 1
    for sc, bid, lid, comp in cands:
        if sc < min_score or bid in used_b or lid in used_l:
            continue
        used_b.add(bid); used_l.add(lid)
        matches.append({"bank_id": bid, "ledger_id": lid, "score": round(sc, 4), "components": {**comp, "candidates": n_cands[bid]}})
    return {"matches": matches, "unmatched_bank": [b["id"] for b in bank if b["id"] not in used_b],
            "params": {"min_score": min_score, "fee_tolerance": fee_tolerance, "lag_window": [lag_min, lag_max],
                       "weights": {"amount": 0.5, "date": 0.2, "description": 0.3}}}
