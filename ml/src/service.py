"""Optional internal FastAPI inference service for ReconAI 2.0 ML anomaly scoring.

Security controls:
- Disabled by default on Node.js side (ML_ANOMALY_SCORING_ENABLED=false)
- Requires ML_SERVICE_TOKEN verified via constant-time hmac.compare_digest
- Strictly validates feature schemas and ranges
- Advisory only; zero access to financial mutation paths or public internet
"""

from __future__ import annotations

import hmac
import os
from pathlib import Path
from typing import Dict, List

import joblib
import numpy as np
import pandas as pd
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

try:
    from .features import FEATURE_COLUMNS, categorize_risk, normalize_decision_scores
except ImportError:
    from features import FEATURE_COLUMNS, categorize_risk, normalize_decision_scores

app = FastAPI(title="ReconAI 2.0 Internal ML Anomaly Service", version="1.0.0")

MODEL_PATH = Path(os.environ.get("ML_MODEL_ARTIFACT_PATH", "ml/artifacts/isolation_forest_v1.joblib"))
SERVICE_TOKEN = os.environ.get("ML_SERVICE_TOKEN", "")
_model_bundle = None


def _load_model():
    global _model_bundle
    if _model_bundle is not None:
        return _model_bundle
    if not MODEL_PATH.exists():
        raise HTTPException(status_code=503, detail="Model artifact is unavailable")
    _model_bundle = joblib.load(MODEL_PATH)
    return _model_bundle


def _verify_token(x_ml_service_token: str = Header(default="")) -> None:
    if not SERVICE_TOKEN:
        raise HTTPException(status_code=503, detail="ML service token is not configured")
    if not x_ml_service_token or not hmac.compare_digest(x_ml_service_token, SERVICE_TOKEN):
        raise HTTPException(status_code=401, detail="Invalid ML service token")


class FeatureVector(BaseModel):
    amount_paise: float = Field(ge=0)
    fee_paise: float = Field(ge=0)
    tax_paise: float = Field(ge=0)
    fee_pct: float = Field(ge=0, le=100)
    refund_ratio: float = Field(ge=0, le=10)
    settlement_delay_hours: float = Field(ge=0, le=10000)
    hour_utc: float = Field(ge=0, le=23)
    day_of_week_utc: float = Field(ge=0, le=6)


class ScoreItem(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    features: FeatureVector


class ScoreRequest(BaseModel):
    modelVersion: str = "isolation_forest_v1"
    items: List[ScoreItem] = Field(min_length=1, max_length=200)


@app.get("/health")
def health() -> Dict[str, object]:
    return {
        "status": "ok",
        "modelLoaded": MODEL_PATH.exists(),
        "advisoryOnly": True,
    }


@app.post("/v1/score", dependencies=[Depends(_verify_token)])
def score(req: ScoreRequest) -> Dict[str, object]:
    bundle = _load_model()
    rows = [item.features.model_dump() for item in req.items]
    df = pd.DataFrame(rows)[FEATURE_COLUMNS]
    scaled = bundle["scaler"].transform(df)
    raw = bundle["model"].decision_function(scaled)
    norm_scores = normalize_decision_scores(raw, bundle["minScore"], bundle["maxScore"])

    output = []
    for idx, item in enumerate(req.items):
        s = float(norm_scores[idx])
        # Simple explainability: top features by absolute z-score magnitude
        z = np.abs(scaled[idx])
        top_idx = np.argsort(z)[::-1][:3]
        top_features = [
            {"feature": FEATURE_COLUMNS[int(i)], "zScoreAbs": round(float(z[int(i)]), 3)}
            for i in top_idx
        ]
        output.append(
            {
                "id": item.id,
                "anomalyScore": round(s, 4),
                "riskCategory": categorize_risk(s),
                "topContributingFeatures": top_features,
                "advisoryOnly": True,
            }
        )

    return {
        "modelVersion": bundle["modelVersion"],
        "advisoryOnly": True,
        "scores": output,
    }
