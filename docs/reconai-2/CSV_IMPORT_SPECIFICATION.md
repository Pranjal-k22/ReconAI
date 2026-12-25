# ReconAI 2.0 — CSV Import Specification

## Supported Source Types
1. `MERCHANT_ORDERS` → `MerchantOrder` (natural key: `merchantOrderId`)
2. `GATEWAY_PAYMENTS` → `GatewayPayment` (natural key: `gatewayPaymentId`)
3. `SETTLEMENTS` → `SettlementRecord` (natural key: `settlementRecordId`)

Canonical definitions & downloadable templates live in `server/src/services/imports/csvSchemas.js`.

## Parsing & Validation Rules
- UTF-8 with BOM support (`csv-parse`, streaming, bounded temp file cleanup in `finally`).
- Rejects `.csv` files with ZIP/Excel magic bytes (`PK`), empty headers, duplicate headers, conflicting header aliases, or missing required logical columns.
- Limits (env-configurable): `CSV_MAX_FILE_SIZE_BYTES=10485760` (10 MB), `CSV_MAX_ROWS=50000`, `CSV_MAX_RECORD_SIZE_BYTES=65536` (64 KB), `CSV_MAX_PREVIEW_ROWS=100`, `CSV_MAX_CONCURRENT_IMPORTS=2`.
- Monetary parsing: exact string-based decimal rupee-to-paise (`parseRupeesStringToPaise`, zero float math, max 2 decimals); explicit `*_paise` fields must be integers. Ambiguous dual columns rejected.
- Date parsing: ISO-8601 with explicit timezone only; never substitutes `Date.now()`.
- Currency: `INR` only (`UNSUPPORTED_CURRENCY` otherwise).
- Security: `tenantId` columns inside CSV rows are ignored with warning `TENANT_COLUMN_IGNORED`; tenant is bound strictly from authenticated JWT/session.

## Duplicate Detection
- **Within-file:** `DUPLICATE_IN_FILE` against source natural key.
- **Existing tenant records:** `DUPLICATE_EXISTING_RECORD` (never overwrites prior financial records).
- **Cross-tenant ID collision:** `IDENTIFIER_CONFLICT`.

## Batch Lifecycle
`UPLOADED → VALIDATING → PREVIEWED | VALIDATION_FAILED → COMMITTING → COMMITTED | PARTIALLY_COMMITTED | COMMIT_FAILED → RECONCILING → COMPLETED | RECONCILIATION_FAILED` (plus `CANCELLED` from `UPLOADED`/`PREVIEWED`/`VALIDATION_FAILED`).

## API Endpoints (`/api/imports`)
- `GET /schemas`
- `GET /templates/:sourceType`
- `POST /:sourceType/preview` (`ADMIN` only)
- `GET /` · `GET /:batchId` · `GET /:batchId/rows` · `GET /:batchId/results`
- `POST /:batchId/commit` · `POST /:batchId/reconcile` · `POST /:batchId/cancel` (`ADMIN` only)

## Export Endpoints (`/api/exports`)
9 supported `reportType` endpoints (`import-batches`, `reconciliation-runs`, `matched`, `exceptions`, `mismatches` [alias of `exceptions`], `settlements`, `fees`, `analytics-summary`, `ml-anomalies`). The Reports UI exposes 8 distinct cards (omitting the duplicate `mismatches` alias).
