"""Cash-flow forecasting with backtest-driven model selection (FR-14, thesis §6.4).

Candidates: seasonal naive, Holt-Winters (additive trend + season), ARIMA(1,1,1) with Fourier
terms, and gradient boosting on lag features. Each series is evaluated by rolling-origin backtest;
the champion is the model with the lowest mean absolute error. Prediction intervals are
empirical: quantiles of the champion's backtest errors at each horizon step (and of cumulative
errors for balance projections), so they reflect how wrong the model actually was on this data.
"""
from __future__ import annotations

import warnings

import numpy as np
from sklearn.ensemble import GradientBoostingRegressor
from statsmodels.tsa.arima.model import ARIMA
from statsmodels.tsa.holtwinters import ExponentialSmoothing

warnings.filterwarnings("ignore")


def _fourier(idx: np.ndarray, season: int, k: int = 3) -> np.ndarray:
    cols = []
    for j in range(1, k + 1):
        cols += [np.sin(2 * np.pi * j * idx / season), np.cos(2 * np.pi * j * idx / season)]
    return np.column_stack(cols)


def f_snaive(y, h, season):
    if len(y) >= season:
        return np.array([y[len(y) - season + (i % season)] for i in range(h)])
    return np.repeat(np.mean(y[-8:]), h)


def f_mean(y, h, season):
    return np.repeat(np.mean(y[-13:]), h)


def f_ets(y, h, season):
    if len(y) >= 2 * season:
        m = ExponentialSmoothing(y, trend="add", seasonal="add", seasonal_periods=season).fit()
    else:
        m = ExponentialSmoothing(y, trend="add").fit()
    return np.asarray(m.forecast(h))


def f_arima(y, h, season):
    idx = np.arange(len(y))
    m = ARIMA(y, exog=_fourier(idx, season), order=(1, 1, 1)).fit()
    return np.asarray(m.forecast(h, exog=_fourier(np.arange(len(y), len(y) + h), season)))


def _lagfeat(s, i, season):
    return [s[i - 1], s[i - 2], s[i - 4], s[i - season] if i >= season else s[i - 4], float(np.mean(s[i - 4:i])), i % season, i % 4]


def f_gbm(y, h, season):
    start = season if len(y) > season + 20 else 4
    X = [_lagfeat(y, i, season) for i in range(start, len(y))]
    m = GradientBoostingRegressor(n_estimators=200, max_depth=3, learning_rate=0.05, random_state=0).fit(np.array(X), y[start:])
    hist = list(y)
    for _ in range(h):
        hist.append(float(m.predict(np.array([_lagfeat(hist, len(hist), season)]))[0]))
    return np.array(hist[len(y):])


MODELS = {"Seasonal naive": f_snaive, "Holt-Winters (ETS)": f_ets, "ARIMA + Fourier": f_arima, "Gradient boosting": f_gbm, "Moving average": f_mean}


def forecast_series(values: list[float], horizon: int = 13, season: int = 52, origins: int = 8, step: int = 4) -> dict:
    y = np.asarray(values, dtype=float)
    n = len(y)
    if n < 26:
        raise ValueError("need at least 26 weeks of history")
    min_train = max(26, min(2 * season, n - horizon - step * (origins - 1)))
    starts = [o for o in range(n - horizon, min_train - 1, -step)][:origins][::-1]
    candidates = [k for k in MODELS if not (k in ("Seasonal naive",) and n < season + horizon)]
    errors = {k: [] for k in candidates}
    for o in starts:
        tr, te = y[:o], y[o:o + horizon]
        for k in candidates:
            try:
                fc = MODELS[k](tr, horizon, season)
                if not np.all(np.isfinite(fc)):
                    raise ValueError
            except Exception:
                fc = f_mean(tr, horizon, season)
            errors[k].append(te - fc)
    table = []
    positive = bool(np.all(y > 0))
    for k, errs in errors.items():
        E = np.array(errs)
        mae = float(np.mean(np.abs(E)))
        row = {"model": k, "mae": mae, "origins": len(errs)}
        if positive:
            actual = np.array([y[o:o + horizon] for o in starts])
            row["mape"] = float(np.mean(np.abs(E) / actual) * 100)
        table.append(row)
    table.sort(key=lambda r: r["mae"])
    champion = table[0]["model"]
    E = np.array(errors[champion])
    try:
        fc = MODELS[champion](y, horizon, season)
    except Exception:
        champion, fc = "Moving average", f_mean(y, horizon, season)
    lo, hi = np.quantile(E, 0.1, axis=0), np.quantile(E, 0.9, axis=0)
    C = np.cumsum(E, axis=1)
    clo, chi = np.quantile(C, 0.1, axis=0), np.quantile(C, 0.9, axis=0)
    cum = np.cumsum(fc)
    return {
        "champion": champion,
        "backtest": table,
        "forecast": [{"step": i + 1, "p10": float(fc[i] + lo[i]), "p50": float(fc[i]), "p90": float(fc[i] + hi[i])} for i in range(horizon)],
        "cumulative": [{"step": i + 1, "p10": float(cum[i] + clo[i]), "p50": float(cum[i]), "p90": float(cum[i] + chi[i])} for i in range(horizon)],
        "history_weeks": n,
    }
