"""Model artefact store (stand-in for the MLflow registry of thesis §7.2).

Artefacts are written to <FMS_MODELS_DIR>/<org_id>/<name>-v<version>.joblib together with a
SHA-256 digest; the registry metadata (status, metrics, approvals) lives in PostgreSQL (ml_model).
"""
from __future__ import annotations

import hashlib
import os
import threading
from pathlib import Path
from typing import Any

import joblib

ROOT = Path(os.environ.get("FMS_MODELS_DIR", Path(__file__).resolve().parents[2] / ".data" / "models"))
_cache: dict[str, Any] = {}
_lock = threading.Lock()


def _path(org_id: int, name: str, version: int) -> Path:
    if not (isinstance(org_id, int) and isinstance(version, int)) or not name.isidentifier():
        raise ValueError("invalid model coordinates")
    return ROOT / str(org_id) / f"{name}-v{version}.joblib"


def save(org_id: int, name: str, version: int, obj: Any) -> dict:
    p = _path(org_id, name, version)
    p.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(obj, p, compress=3)
    digest = hashlib.sha256(p.read_bytes()).hexdigest()
    with _lock:
        _cache[str(p)] = obj
    return {"uri": f"models/{org_id}/{p.name}", "sha256": digest, "bytes": p.stat().st_size}


def load(org_id: int, name: str, version: int) -> Any:
    p = _path(org_id, name, version)
    key = str(p)
    with _lock:
        if key in _cache:
            return _cache[key]
    if not p.exists():
        raise FileNotFoundError(f"model {name} v{version} for org {org_id} not found")
    obj = joblib.load(p)
    with _lock:
        _cache[key] = obj
    return obj
