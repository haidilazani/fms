"""FMS machine-learning sidecar (thesis §5.2, Figure 5.1 layer 4).

Stateless with respect to the ledger: it holds no database credentials and receives only the
minimum fields it needs from the API (thesis §5.6). Bound to 127.0.0.1 and protected by a shared
service token. Model artefacts are versioned files; the registry itself lives in PostgreSQL.
"""
from __future__ import annotations

import hmac
import os
import time

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from pydantic import BaseModel, Field

from . import anomaly, categoriser, extract, forecast, reconcile, store

TOKEN = os.environ.get("ML_SERVICE_TOKEN", "")
app = FastAPI(title="FMS ML service", version="1.0.0", docs_url="/docs")


def auth(x_ml_token: str = Header(default="")):
    if not TOKEN or not hmac.compare_digest(x_ml_token, TOKEN):
        raise HTTPException(status_code=401, detail="invalid service token")


class Sample(BaseModel):
    text: str
    label: str


class TrainCategoriser(BaseModel):
    org_id: int
    version: int
    samples: list[Sample] = Field(min_length=20)


class Item(BaseModel):
    id: int | str
    text: str


class PredictCategoriser(BaseModel):
    org_id: int
    version: int
    items: list[Item]
    k: int = 3


class BillRow(BaseModel):
    id: int | str
    vendor: int | str
    amount: float
    hour: int = 12
    dow: int = 2
    duplicate: bool = False
    duplicate_of: str | None = None
    approval_limit: float | None = None
    label: int | None = None


class TrainAnomaly(BaseModel):
    org_id: int
    version: int
    rows: list[BillRow]


class ScoreAnomaly(BaseModel):
    org_id: int
    version: int
    items: list[BillRow]


class ForecastReq(BaseModel):
    series: dict[str, list[float]]
    horizon: int = Field(default=13, ge=1, le=52)
    season: int = 52


class Line(BaseModel):
    id: int | str
    date: str
    amount: float
    description: str = ""


class MatchReq(BaseModel):
    bank: list[Line]
    ledger: list[Line]
    min_score: float = 0.62
    fee_tolerance: float = 3.0


def timed(fn, *a, **kw):
    t = time.perf_counter()
    res = fn(*a, **kw)
    return res, round((time.perf_counter() - t) * 1000, 1)


@app.get("/health")
def health():
    return {"status": "ok", "models_dir": str(store.ROOT), "components": ["categoriser", "anomaly", "forecast", "reconcile", "extract"]}


@app.post("/categoriser/train", dependencies=[Depends(auth)])
def categoriser_train(req: TrainCategoriser):
    try:
        (art, metrics), ms = timed(categoriser.train, [s.model_dump() for s in req.samples])
    except ValueError as e:
        raise HTTPException(422, str(e))
    saved = store.save(req.org_id, "categoriser", req.version, art)
    return {"artifact": saved, "metrics": {**metrics, "train_ms": ms}, "params": categoriser.PARAMS,
            "algorithm": "TF-IDF char n-grams (2-5) + logistic regression"}


@app.post("/categoriser/predict", dependencies=[Depends(auth)])
def categoriser_predict(req: PredictCategoriser):
    try:
        art = store.load(req.org_id, "categoriser", req.version)
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    preds, ms = timed(categoriser.predict, art, [i.model_dump() for i in req.items], req.k)
    return {"predictions": preds, "latency_ms": ms}


@app.post("/anomaly/train", dependencies=[Depends(auth)])
def anomaly_train(req: TrainAnomaly):
    try:
        (art, metrics), ms = timed(anomaly.train, [r.model_dump() for r in req.rows])
    except ValueError as e:
        raise HTTPException(422, str(e))
    saved = store.save(req.org_id, "anomaly", req.version, art)
    algo = "Isolation Forest + supplier rules" + (" + gradient boosting on analyst labels (hybrid)" if art["gbm"] is not None else "")
    return {"artifact": saved, "metrics": {**metrics, "train_ms": ms}, "algorithm": algo,
            "params": {"n_estimators": 300, "contamination": 0.015, "features": anomaly.FEATURES}}


@app.post("/anomaly/score", dependencies=[Depends(auth)])
def anomaly_score(req: ScoreAnomaly):
    try:
        art = store.load(req.org_id, "anomaly", req.version)
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))
    res, ms = timed(anomaly.score, art, [r.model_dump() for r in req.items])
    return {"scores": res, "latency_ms": ms}


@app.post("/forecast", dependencies=[Depends(auth)])
def forecast_endpoint(req: ForecastReq):
    out = {}
    for name, values in req.series.items():
        try:
            out[name] = forecast.forecast_series(values, req.horizon, req.season)
        except ValueError as e:
            raise HTTPException(422, f"{name}: {e}")
    return {"series": out}


@app.post("/reconcile/match", dependencies=[Depends(auth)])
def reconcile_match(req: MatchReq):
    res, ms = timed(reconcile.match, [b.model_dump() for b in req.bank], [l.model_dump() for l in req.ledger],
                    req.min_score, req.fee_tolerance)
    return {**res, "latency_ms": ms}


@app.post("/extract", dependencies=[Depends(auth)])
async def extract_endpoint(file: UploadFile = File(...), mime: str = Form("")):
    data = await file.read()
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(413, "file too large")
    try:
        return extract.extract(data, mime or file.content_type or "", file.filename or "")
    except Exception as e:  # malformed PDFs must not take the service down
        return {"status": "failed", "reason": f"could not read document: {type(e).__name__}"}
