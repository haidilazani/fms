"""Anomaly and fraud scoring for supplier bills (FR-13, thesis §6.3).

Features per bill: log-amount, deviation from the supplier's historical amount (vendor z-score),
duplicate flag, off-hours and weekend capture, hour, day of week and a round-amount flag.
Stage 1 (day one): Isolation Forest + supplier rules.  Stage 2: once reviewers have labelled
enough alerts, a gradient-boosted classifier uses the Isolation-Forest score as an extra feature
(the 'hybrid' detector of Table 6.1).  Reason codes explain every score in plain language.
"""
from __future__ import annotations

import math

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier, IsolationForest
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict

FEATURES = ["logamt", "vz", "dup", "offhrs", "wkend", "dow", "hour", "round"]
MIN_LABELS, MIN_POSITIVES = 30, 5


def _round_flag(amount: float) -> int:
    return int(amount >= 1000 and (abs(amount % 1000) < 1e-6 or abs((amount + 100) % 1000) < 1e-6 or abs(amount % 100) < 1e-6))


def _profiles(rows: list[dict]) -> dict:
    by: dict[str, list[float]] = {}
    for r in rows:
        if r.get("label") == 1:
            continue
        by.setdefault(str(r["vendor"]), []).append(math.log(max(float(r["amount"]), 1.0)))
    prof = {}
    for v, xs in by.items():
        a = np.array(xs)
        prof[v] = {"mean": float(a.mean()), "sd": float(max(a.std(), 0.15)), "n": int(len(a)), "median": float(math.exp(np.median(a)))}
    return prof


def _features(r: dict, prof: dict, glob: dict) -> list[float]:
    amt = max(float(r["amount"]), 1.0)
    la = math.log(amt)
    p = prof.get(str(r["vendor"]))
    vz = (la - p["mean"]) / p["sd"] if p and p["n"] >= 3 else (la - glob["mean"]) / glob["sd"]
    hour, dow = int(r.get("hour", 12)), int(r.get("dow", 2))     # dow: 0 = Sunday ... 6 = Saturday
    return [la, vz, int(bool(r.get("duplicate"))), int(hour < 7 or hour > 21), int(dow in (0, 6)), dow, hour, _round_flag(amt)]


def train(rows: list[dict]) -> tuple[dict, dict]:
    if len(rows) < 50:
        raise ValueError("need at least 50 historical bills")
    prof = _profiles(rows)
    logs = np.log(np.maximum([float(r["amount"]) for r in rows], 1.0))
    glob = {"mean": float(logs.mean()), "sd": float(max(logs.std(), 0.2))}
    X = np.array([_features(r, prof, glob) for r in rows])
    iso = IsolationForest(n_estimators=300, contamination=0.015, random_state=0).fit(X)
    iso_scores = -iso.score_samples(X)
    ecdf = np.sort(iso_scores)

    labelled = [(i, int(r["label"])) for i, r in enumerate(rows) if r.get("label") in (0, 1)]
    y = np.array([l for _, l in labelled])
    gbm, hybrid_metrics = None, None
    if len(labelled) >= MIN_LABELS and y.sum() >= MIN_POSITIVES and (len(y) - y.sum()) >= MIN_POSITIVES:
        idx = [i for i, _ in labelled]
        X2 = np.column_stack([X[idx], iso_scores[idx]])
        model = HistGradientBoostingClassifier(max_depth=4, learning_rate=0.08, max_iter=200, random_state=0, class_weight="balanced")
        folds = min(5, int(y.sum()), int(len(y) - y.sum()))
        cv = cross_val_predict(model, X2, y, cv=StratifiedKFold(folds, shuffle=True, random_state=0), method="predict_proba")[:, 1]
        hybrid_metrics = {"labelled": int(len(y)), "positives": int(y.sum()), "cv_pr_auc": float(average_precision_score(y, cv)),
                          "cv_roc_auc": float(roc_auc_score(y, cv))}
        gbm = model.fit(X2, y)

    unsup = np.searchsorted(ecdf, iso_scores, side="right") / len(ecdf)
    metrics = {
        "n_train": len(rows), "vendors_profiled": len(prof), "stage": "hybrid" if gbm else "unsupervised",
        "alert_rate_at_0.99": float((unsup >= 0.99).mean()), "hybrid": hybrid_metrics,
        "min_labels_for_hybrid": MIN_LABELS, "labels_available": len(labelled),
    }
    if labelled:
        idx = [i for i, _ in labelled]
        if 0 < y.sum() < len(y):
            metrics["unsupervised_pr_auc_on_labels"] = float(average_precision_score(y, unsup[idx]))
    return {"iso": iso, "ecdf": ecdf, "profiles": prof, "global": glob, "gbm": gbm}, metrics


def _money(x: float) -> str:
    return f"RM {x:,.2f}"


def score(artefact: dict, items: list[dict]) -> list[dict]:
    prof, glob, iso, ecdf, gbm = artefact["profiles"], artefact["global"], artefact["iso"], artefact["ecdf"], artefact["gbm"]
    out = []
    for r in items:
        f = _features(r, prof, glob)
        s = float(-iso.score_samples(np.array([f]))[0])
        unsup = float(np.searchsorted(ecdf, s, side="right") / len(ecdf))
        risk = float(gbm.predict_proba(np.array([f + [s]]))[0, 1]) if gbm is not None else unsup
        p = prof.get(str(r["vendor"]))
        reasons = []
        vz = f[1]
        if p and p["n"] >= 3 and vz >= 2.5:
            reasons.append({"code": "VENDOR_ZSCORE", "weight": round(vz, 2),
                            "text": f"Amount is {vz:.1f} standard deviations above this supplier's norm (typical {_money(p['median'])})"})
            risk = max(risk, min(0.97, 0.75 + 0.05 * vz))
        if not p or p["n"] < 3:
            reasons.append({"code": "NEW_VENDOR", "weight": 0.5, "text": "Supplier has little or no billing history"})
        if f[2]:
            dup = r.get("duplicate_of")
            reasons.append({"code": "DUPLICATE", "weight": 1.0,
                            "text": f"Same supplier and amount as {dup}" if dup else "Same supplier and amount as an earlier bill"})
            risk = max(risk, 0.92)
        if f[3]:
            reasons.append({"code": "OFF_HOURS", "weight": 0.6, "text": f"Captured outside business hours ({int(f[6]):02d}:00)"})
        if f[4]:
            reasons.append({"code": "WEEKEND", "weight": 0.5, "text": "Captured on a weekend"})
        limit = r.get("approval_limit")
        amt = float(r["amount"])
        if limit and 0.97 * float(limit) <= amt < float(limit):
            reasons.append({"code": "BELOW_LIMIT", "weight": 0.8, "text": f"Just below the {_money(float(limit))} approval limit"})
            risk = max(risk, 0.85)
        elif f[7] and amt >= 10000:
            reasons.append({"code": "ROUND_AMOUNT", "weight": 0.3, "text": "Large round amount"})
        if f[3] and f[4]:
            risk = max(risk, 0.88)
        if unsup >= 0.98 and not reasons:
            reasons.append({"code": "UNUSUAL_PATTERN", "weight": round(unsup, 3), "text": "Unusual combination of amount, timing and supplier compared with history"})
        reasons.sort(key=lambda x: -(x["weight"] or 0))
        out.append({"id": r["id"], "risk": round(min(max(risk, 0.0), 1.0), 4), "isolation_percentile": round(unsup, 4),
                    "stage": "hybrid" if gbm is not None else "unsupervised", "reasons": reasons[:4],
                    "features": dict(zip(FEATURES, [round(x, 4) for x in f]))})
    return out
