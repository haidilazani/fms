"""Transaction categorisation (FR-12, thesis §6.2).

Character n-gram (2-5) TF-IDF + multinomial logistic regression, as benchmarked in the thesis.
Explanations: the n-grams that contributed most to the predicted class (mapped back to highlighted
spans of the input) and the most similar labelled transactions from the tenant's history.
"""
from __future__ import annotations

import re
from collections import Counter

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split

PARAMS = {"analyzer": "char_wb", "ngram_range": [2, 5], "sublinear_tf": True, "C": 20, "max_iter": 2000}


def normalise(text: str) -> str:
    t = (text or "").upper()
    t = re.sub(r"\d+", " ", t)              # store numbers, references and dates carry no category signal
    t = re.sub(r"[^A-Z&.' ]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def _fit(texts: list[str], labels: list[str]):
    vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), sublinear_tf=True, min_df=1)
    X = vec.fit_transform(texts)
    clf = LogisticRegression(C=PARAMS["C"], max_iter=PARAMS["max_iter"])
    clf.fit(X, labels)
    return vec, clf, X


def train(samples: list[dict]) -> tuple[dict, dict]:
    texts = [normalise(s["text"]) for s in samples]
    labels = [str(s["label"]) for s in samples]
    keep = [i for i, t in enumerate(texts) if t]
    texts, labels = [texts[i] for i in keep], [labels[i] for i in keep]
    counts = Counter(labels)
    if len(counts) < 2 or len(texts) < 20:
        raise ValueError("need at least 20 labelled transactions in 2+ categories")

    # hold-out evaluation (stratified where every class has >= 2 examples)
    strat = labels if min(counts.values()) >= 2 else None
    tr_x, te_x, tr_y, te_y = train_test_split(texts, labels, test_size=0.2, random_state=7, stratify=strat)
    vec, clf, _ = _fit(tr_x, tr_y)
    proba = clf.predict_proba(vec.transform(te_x))
    pred = clf.classes_[proba.argmax(1)]
    conf = proba.max(1)
    te_y_arr = np.array(te_y)
    acc = float((pred == te_y_arr).mean())
    majority = Counter(tr_y).most_common(1)[0][0]
    baseline = float((te_y_arr == majority).mean())
    top3 = np.argsort(-proba, axis=1)[:, :3]
    top3_acc = float(np.mean([te_y_arr[i] in clf.classes_[top3[i]] for i in range(len(te_y_arr))]))

    curve, suggested = [], None
    for th in np.round(np.arange(0.30, 0.99, 0.05), 2):
        m = conf >= th
        if not m.any():
            continue
        a = float((pred[m] == te_y_arr[m]).mean())
        curve.append({"threshold": float(th), "coverage": float(m.mean()), "accuracy": a})
        if suggested is None and a >= 0.95:
            suggested = float(th)

    # production model is refit on all labelled data
    vec, clf, X = _fit(texts, labels)
    artefact = {"vec": vec, "clf": clf, "X": X, "texts": texts, "labels": labels}
    metrics = {
        "accuracy": acc, "top3_accuracy": top3_acc, "majority_baseline_accuracy": baseline,
        "n_train": len(tr_x), "n_test": len(te_x), "n_total": len(texts), "n_classes": len(counts),
        "coverage_curve": curve, "suggested_threshold": suggested,
        "class_counts": dict(counts.most_common()),
    }
    return artefact, metrics


def _spans(original: str, weighted: list[tuple[float, str]]) -> list[dict]:
    """Maps contributing n-grams back to merged character spans of the original text."""
    up = original.upper()
    raw = []
    for w, g in weighted:
        g = g.strip().upper()
        if len(g) < 3 or w <= 0:
            continue
        for m in re.finditer(re.escape(g), up):
            raw.append([m.start(), m.end(), w])
    raw.sort()
    merged: list[list] = []
    for a, b, w in raw:
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
            merged[-1][2] += w
        else:
            merged.append([a, b, w])
    return [{"start": a, "end": b, "weight": round(w, 3), "text": original[a:b]} for a, b, w in merged]


def predict(artefact: dict, items: list[dict], k: int = 3) -> list[dict]:
    vec, clf, X = artefact["vec"], artefact["clf"], artefact["X"]
    texts = [normalise(i["text"]) for i in items]
    Q = vec.transform(texts)
    proba = clf.predict_proba(Q)
    vocab = np.array(vec.get_feature_names_out())
    sims = (Q @ X.T).toarray() if X.shape[0] else np.zeros((len(items), 0))
    out = []
    for i, item in enumerate(items):
        order = np.argsort(-proba[i])[:k]
        top = [{"label": str(clf.classes_[j]), "probability": float(proba[i, j])} for j in order]
        cls = order[0]
        row = Q[i].tocoo()
        coef = clf.coef_[cls] if clf.coef_.shape[0] > 1 else (clf.coef_[0] if cls == 1 else -clf.coef_[0])
        contrib = sorted(((float(v * coef[c]), vocab[c]) for c, v in zip(row.col, row.data)), reverse=True)[:12]
        spans = _spans(item["text"], contrib)
        reasons = [{"text": f"\u201c{sp['text'].strip()}\u201d is associated with this account", "weight": sp["weight"]}
                   for sp in sorted(spans, key=lambda x: -x["weight"])[:2] if sp["text"].strip()]
        seen, similar = set(), []
        for j in (np.argsort(-sims[i])[:10] if sims.shape[1] else []):
            t = artefact["texts"][j]
            if sims[i, j] > 0.2 and t not in seen:
                seen.add(t)
                similar.append({"text": t, "label": artefact["labels"][j], "similarity": round(float(sims[i, j]), 3)})
            if len(similar) == 3:
                break
        same = sum(1 for s_ in similar if s_["label"] == top[0]["label"])
        if similar:
            reasons.append({"text": f"{same} of the {len(similar)} most similar past transactions were booked to this account", "weight": None})
        out.append({"id": item["id"], "top": top, "reasons": reasons, "highlights": [[x["start"], x["end"]] for x in spans], "similar": similar})
    return out
