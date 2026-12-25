# ReconAI 2.0 — Data Platform, Analytics & ML PRD

**Status:** Implemented & verified locally with isolated MongoDB and synthetic data. Live Razorpay/Gemini calls and production ML remain disabled/unverified.

## Product Overview
Extends ReconAI 2.0 from a reconciliation and controlled AI investigation workbench into a complete FinTech data operations platform adding:
1. Streaming CSV ingestion, row-level validation preview, idempotent commit, and explicit batch reconciliation.
2. Safe, tenant-scoped CSV exports with formula-injection neutralization.
3. MongoDB Aggregation Pipeline analytics across overview KPIs, volume, reconciliation, mismatches, fees/taxes, settlements, exception aging, and AI-vs-human decisions.
4. Reproducible synthetic dataset generation with data-quality reporting.
5. An optional, strictly advisory Python Isolation Forest anomaly-detection module (`ML_ANOMALY_SCORING_ENABLED=false`).

## Non-Goals & Financial Safety Boundaries
- No SQL database added (MongoDB remains primary).
- No real-money writes (`RAZORPAY_SANDBOX_WRITES_ENABLED=false`).
- No autonomous mutating worker (`ORCHESTRATOR_WORKER_ENABLED=false`).
- No AI or ML financial authorization.
- Case 22 (`LATE_CAPTURE_CANCELLED_ORDER`) remains unconditionally in `CASE_SAFE_HOLD` (`409 CASE_22_SAFE_HOLD_IMMUTABLE`).

## Roles
- **ADMIN:** Upload/preview/commit/reconcile/cancel CSV batches, run optional ML scoring, view analytics, export reports.
- **SHOP / AUDITOR:** Read-only access to tenant-scoped import history, analytics, and report exports.
- **CUSTOMER:** No access to operator import/analytics/export/ML routes (`403`).
