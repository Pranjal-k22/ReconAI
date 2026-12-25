# ReconAI 2.0 — Data Dictionary (New Data Platform Collections)

Existing core collections (`PaymentCase`, `MerchantOrder`, `GatewayPayment`, `SettlementRecord`, `ReconciliationRun`, `ReconciliationResult`, `ExceptionCase`, `AuditLog`, `UserAccount`, `CustomerClaim`, etc.) remain unchanged in primary contract.

## `ImportBatch` (`server/src/models/ImportBatch.js`)
- `importBatchId` (String, unique index), `tenantId` (String, required), `sourceType` (`MERCHANT_ORDERS | GATEWAY_PAYMENTS | SETTLEMENTS`)
- `originalFilename`, `fileSize`, `contentHash` (SHA-256), `idempotencyKey` (partial unique `{ tenantId, idempotencyKey }`), `schemaVersion`
- `status` (lifecycle enum), `totalRows`, `validRows`, `invalidRows`, `duplicateRows`, `warningRows`, `committedRows`
- `detectedHeaders`, `duplicateSummary`, `validationErrorsSummary` (capped at 200), `createdBy`, `linkedRunId`, `linkedBatchIds`, timestamps
- Indexes: `{ importBatchId: 1 }` (unique), `{ tenantId: 1, createdAt: -1 }`, `{ tenantId: 1, sourceType: 1, createdAt: -1 }`, `{ tenantId: 1, status: 1, createdAt: -1 }`, partial unique `{ tenantId: 1, idempotencyKey: 1 }`.

## `ImportBatchRow` (`server/src/models/ImportBatchRow.js`)
- `tenantId`, `importBatchId`, `sourceType`, `rowNumber`, `naturalKey`, `normalizedData`, `sourceRowHash`, `validationStatus`, `validationErrors`, `duplicateReference`, `committedRecordId`, `createdAt`
- Indexes: unique `{ tenantId: 1, importBatchId: 1, rowNumber: 1 }`, `{ tenantId: 1, importBatchId: 1, validationStatus: 1 }`, `{ tenantId: 1, naturalKey: 1 }`.

## `MLAnomalyScore` (`server/src/models/MLAnomalyScore.js`)
- `scoreId` (unique), `tenantId`, `paymentCaseId`, `gatewayPaymentId`, `merchantOrderId`, `sourceImportBatchId`, `modelVersion`, `anomalyScore` (`0..1`), `riskCategory` (`LOW | MEDIUM | HIGH`), `topContributingFeatures`, `scoreStatus`, `advisoryOnly` (`true`, immutable), `scoredAt`
- Indexes: unique `{ scoreId: 1 }`, `{ tenantId: 1, scoredAt: -1 }`, `{ tenantId: 1, riskCategory: 1, scoredAt: -1 }`, `{ tenantId: 1, paymentCaseId: 1, scoredAt: -1 }`, `{ tenantId: 1, gatewayPaymentId: 1 }`.
