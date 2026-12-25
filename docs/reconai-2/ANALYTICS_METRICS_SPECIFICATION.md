# ReconAI 2.0 — Analytics Metrics Specification

All analytics run via tenant-scoped MongoDB Aggregation Pipelines (`server/src/services/analytics/analyticsService.js`) with early `$match` filters, bounded date windows (max 366 days), and integer-paise arithmetic.

| Metric | Formula | Source Collection(s) | Unit / Missing Behavior |
|---|---|---|---|
| `totalImportedRecords` | `sum(ImportBatch.committedRows)` | `ImportBatch` | rows (`0` if none) |
| `totalReconciliationOutcomes` | count of `ReconciliationResult` docs | `ReconciliationResult` | unique orders |
| `matchedTransactions` | count where `classification === "MATCHED"` | `ReconciliationResult` | orders |
| `unmatchedTransactions` | count where `classification !== "MATCHED"` | `ReconciliationResult` | orders |
| `exceptionsDetected` | count of `ExceptionCase` | `ExceptionCase` | cases |
| `reconciliationSuccessRatePct` | `matched / totalOutcomes * 100` | `ReconciliationResult` | `%` (`null` if 0 outcomes) |
| `totalMismatchExposurePaise` | `sum(financialImpactPaise)` for `OPEN`/`UNDER_REVIEW` | `ExceptionCase` | paise |
| `totalFeeDiscrepancyPaise` | `max(abs fee delta across paired rows, FEE_MISMATCH impact)` | `SettlementRecord` + `GatewayPayment` / `ExceptionCase` | paise |
| `pendingExceptionCount` | count where `status in ["OPEN","UNDER_REVIEW"]` | `ExceptionCase` | cases |
| `medianSettlementDelayHours` | median `(settledAt - gatewayCreatedAt) / 3600000` | `SettlementRecord` + `GatewayPayment` | hours (`null` if no paired timestamps) |
| `feeDifferencePaise` | `actualFeePaise - expectedFeePaise` | `SettlementRecord` + `GatewayPayment` | paise (signed) |
| `taxDifferencePaise` | `actualTaxPaise - expectedTaxPaise` | `SettlementRecord` + `GatewayPayment` | paise (signed) |
| Exception aging buckets | `<24h`, `1-3d`, `3-7d`, `>7d` relative to UTC `asOf` | `ExceptionCase` | count + paise |
| AI vs Human decisions | Separate counts of `AiInvestigationRun` proposals and `ExceptionCase.humanDecision` | `AiInvestigationRun`, `ExceptionCase`, `PaymentCase` | counts |

**Note:** Source imported rows (`totalImportedRecords`) are never conflated with unique order reconciliation outcomes (`totalReconciliationOutcomes`).
