# ReconAI 2.0 — Optional ML Anomaly Detection (`IsolationForest`)

## Architecture
- Separate Python component under `ml/` (Node.js remains the sole application-facing API).
- Disabled by default (`ML_ANOMALY_SCORING_ENABLED=false`).
- Strictly advisory (`MLAnomalyScore.advisoryOnly = true`, immutable). Cannot authorize refunds, change payment status, reopen orders, or bypass Case 22 Safe Hold.
- If the service is offline, disabled, or missing a model artifact, deterministic reconciliation proceeds unaffected and logs `ML_SCORING_UNAVAILABLE`.

## Features (`ml/src/features.py`)
Zero PII and zero future-resolution leakage:
`amount_paise`, `fee_paise`, `tax_paise`, `fee_pct`, `refund_ratio`, `settlement_delay_hours`, `hour_utc`, `day_of_week_utc`.

## Training & Evaluation (`ml/src/train.py`)
- Strict chronological split (`70%` train / `15%` validation / `15%` test).
- `StandardScaler` + `IsolationForest(n_estimators=200, contamination=0.12, random_state=42)`.
- Artifacts saved via `joblib` under `ml/artifacts/isolation_forest_v1.joblib`.
- Evaluation written to `ml/reports/evaluation.json`.

## Internal FastAPI Service (`ml/src/service.py`)
- `GET /health`
- `POST /v1/score` — requires `X-ML-Service-Token` verified via constant-time `hmac.compare_digest`. Validates feature ranges via Pydantic.
