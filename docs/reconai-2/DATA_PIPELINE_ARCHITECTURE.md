# ReconAI 2.0 — Data Pipeline Architecture

```text
Source CSV (Orders / Payments / Settlements)
   │  (ADMIN only, multer bounded temp disk, magic-byte check)
   ▼
Streaming Validator & Normalizer (csv-parse, exact decimal→paise, ISO-8601 UTC)
   │  (Within-file + tenant DB duplicate checks; CSV tenantId ignored)
   ▼
ImportBatch + ImportBatchRow (PREVIEWED — 0 domain writes)
   │  (Explicit ADMIN confirm; atomic state lock; idempotent)
   ▼
MerchantOrder / GatewayPayment / SettlementRecord (tenantId from JWT)
   │  (Explicit ADMIN reconcile request; scoped batchIds + tenantId)
   ▼
Existing Deterministic Reconciliation Engine (Track 4) + Case 22 Safe Hold Guard
   │
   ├── ReconciliationResult & ExceptionCase
   ├── Advisory AI Investigation (4 agents; non-executable)
   ├── Optional ML Anomaly Scoring (FastAPI Isolation Forest; disabled by default)
   ├── MongoDB Aggregation Analytics (/api/analytics/*)
   ├── Formula-Safe CSV Exports (/api/exports/*)
   └── Append-Only AuditLog
```
