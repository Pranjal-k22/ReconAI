# ReconAI 2.0 — Deployment & Operations Runbook

## Prerequisites
- Node.js 20+ (backend & Vite frontend)
- MongoDB 6/7/8 (`MONGODB_URI` mandatory in dev/prod)
- Optional: Python 3.11+ (`ml/requirements.txt`) for offline ML experiments or optional internal scoring service

## Environment Variables (`server/.env.example`)
- Safety flags (keep `false`): `RAZORPAY_SANDBOX_WRITES_ENABLED=false`, `ORCHESTRATOR_WORKER_ENABLED=false`, `DEMO_MODE=false` (in prod)
- CSV limits: `CSV_MAX_FILE_SIZE_BYTES=10485760`, `CSV_MAX_ROWS=50000`, `CSV_MAX_RECORD_SIZE_BYTES=65536`, `CSV_MAX_PREVIEW_ROWS=100`, `CSV_MAX_CONCURRENT_IMPORTS=2`
- Optional ML: `ML_ANOMALY_SCORING_ENABLED=false`, `ML_SERVICE_URL=`, `ML_SERVICE_TOKEN=`, `ML_MODEL_VERSION=isolation_forest_v1`, `ML_REQUEST_TIMEOUT_MS=5000`

## Commands
- Generate reproducible synthetic CSV dataset:
  `node server/scripts/generateAnalyticsDataset.js --version v1.0.0 --seed RECONAI_ANALYTICS_2026 --count 480`
- Train experimental Isolation Forest:
  `python ml/src/train.py --dataset ml/datasets/v1.0.0/ml_features.csv --artifact-dir ml/artifacts --report-dir ml/reports --seed 42`
- Run Python ML unit tests:
  `python -m unittest discover -s ml/tests -v`
- Start optional internal ML service (localhost only):
  `python -m uvicorn ml.src.service:app --host 127.0.0.1 --port 8001`
- Run server unit tests:
  `npm test --prefix server -- --exclude "tests/integration/**"`
- Run server integration tests (isolated MongoDB):
  `npm run test:integration --prefix server`
- Run client tests & build:
  `npm test --prefix client && npm run build --prefix client`

## Troubleshooting & Rollback
- If ML service fails or is stopped: reconciliation continues unaffected (`ML_SCORING_UNAVAILABLE` audit event logged).
- If a previewed CSV batch is incorrect: cancel via `POST /api/imports/:batchId/cancel`. Committed batches are immutable financial evidence.
- Production seeding safeguard: `initDefaultAccounts()` refuses to run when `NODE_ENV=production`.
