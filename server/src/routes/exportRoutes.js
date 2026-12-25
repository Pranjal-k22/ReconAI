import express from "express";
import { authenticate, requireRoles, requireTenantScope } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import { ImportBatch } from "../models/ImportBatch.js";
import { ReconciliationRun } from "../models/ReconciliationRun.js";
import { ReconciliationResult } from "../models/ReconciliationResult.js";
import { ExceptionCase } from "../models/ExceptionCase.js";
import { SettlementRecord } from "../models/SettlementRecord.js";
import { GatewayPayment } from "../models/GatewayPayment.js";
import { MLAnomalyScore } from "../models/MLAnomalyScore.js";
import { createAuditEvent } from "../services/audit/auditService.js";
import { serializeRowsToCsv } from "../services/exports/csvSerializer.js";
import { getOverviewAnalytics } from "../services/analytics/analyticsService.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const router = express.Router();
const MAX_EXPORT_ROWS = 10000;

function buildBaseScope(req, dateField = "createdAt") {
  const filter = {};
  if (req.tenantFilter) {
    filter.tenantId = String(req.tenantFilter).trim();
  } else {
    filter.tenantId = { $ne: "unassigned_provider_quarantine" };
  }
  const { from, to, runId, batchId } = req.query;
  if (from || to) {
    const range = {};
    if (from) {
      const d = new Date(String(from));
      if (Number.isNaN(d.getTime())) throw AppError.badRequest("Invalid 'from' date parameter");
      range.$gte = d;
    }
    if (to) {
      const d = new Date(String(to));
      if (Number.isNaN(d.getTime())) throw AppError.badRequest("Invalid 'to' date parameter");
      range.$lte = d;
    }
    filter[dateField] = range;
  }
  if (runId) filter.runId = String(runId).trim();
  if (batchId) filter.importBatchId = String(batchId).trim();
  return filter;
}

router.use(authenticate);
router.use(requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR));
router.use(requireTenantScope);

router.get(
  "/:reportType",
  asyncHandler(async (req, res) => {
    const reportType = String(req.params.reportType || "").trim().toLowerCase();
    const tenantScope = req.tenantFilter || null;
    let columns = [];
    let rows = [];

    if (reportType === "import-batches") {
      columns = [
        { key: "importBatchId", header: "importBatchId" },
        { key: "sourceType", header: "sourceType" },
        { key: "originalFilename", header: "originalFilename" },
        { key: "status", header: "status" },
        { key: "totalRows", header: "totalRows", numeric: true },
        { key: "validRows", header: "validRows", numeric: true },
        { key: "invalidRows", header: "invalidRows", numeric: true },
        { key: "duplicateRows", header: "duplicateRows", numeric: true },
        { key: "committedRows", header: "committedRows", numeric: true },
        { key: "linkedRunId", header: "linkedRunId" },
        { key: "createdBy", header: "createdBy" },
        { key: "createdAt", header: "createdAtUtc" }
      ];
      rows = await ImportBatch.find(buildBaseScope(req, "createdAt"))
        .sort({ createdAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else if (reportType === "reconciliation-runs") {
      columns = [
        { key: "runId", header: "runId" },
        { key: "name", header: "name" },
        { key: "sourceMode", header: "sourceMode" },
        { key: "status", header: "status" },
        { key: "processedRecords", header: "processedRecords", numeric: true },
        { key: "matchedCount", header: "matchedCount", numeric: true, get: (r) => r.metrics?.matchedCount ?? 0 },
        { key: "exceptionCount", header: "exceptionCount", numeric: true, get: (r) => r.metrics?.exceptionCount ?? 0 },
        { key: "durationMs", header: "durationMs", numeric: true },
        { key: "createdAt", header: "createdAtUtc" }
      ];
      rows = await ReconciliationRun.find(buildBaseScope(req, "createdAt"))
        .sort({ createdAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else if (reportType === "matched") {
      const f = { ...buildBaseScope(req, "createdAt"), classification: "MATCHED" };
      columns = [
        { key: "resultId", header: "resultId" },
        { key: "runId", header: "runId" },
        { key: "merchantOrderId", header: "merchantOrderId" },
        { key: "expectedAmountPaise", header: "expectedAmountPaise", numeric: true },
        { key: "actualAmountPaise", header: "actualAmountPaise", numeric: true },
        { key: "differencePaise", header: "differencePaise", numeric: true },
        { key: "confidence", header: "confidence", numeric: true },
        { key: "createdAt", header: "createdAtUtc" }
      ];
      rows = await ReconciliationResult.find(f)
        .sort({ createdAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else if (reportType === "exceptions" || reportType === "mismatches") {
      const f = buildBaseScope(req, "createdAt");
      columns = [
        { key: "exceptionId", header: "exceptionId" },
        { key: "runId", header: "runId" },
        { key: "merchantOrderId", header: "merchantOrderId" },
        { key: "type", header: "type" },
        { key: "severity", header: "severity" },
        { key: "status", header: "status" },
        { key: "financialImpactPaise", header: "financialImpactPaise", numeric: true },
        { key: "confidence", header: "confidence", numeric: true },
        { key: "humanDecision", header: "humanDecision" },
        { key: "deterministicExplanation", header: "deterministicExplanation" },
        { key: "createdAt", header: "createdAtUtc" }
      ];
      rows = await ExceptionCase.find(f)
        .sort({ createdAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else if (reportType === "settlements") {
      columns = [
        { key: "settlementRecordId", header: "settlementRecordId" },
        { key: "settlementId", header: "settlementId" },
        { key: "entityId", header: "gatewayPaymentId" },
        { key: "merchantOrderId", header: "merchantOrderId" },
        { key: "grossAmountPaise", header: "grossAmountPaise", numeric: true },
        { key: "feePaise", header: "feePaise", numeric: true },
        { key: "taxPaise", header: "taxPaise", numeric: true },
        { key: "netAmountPaise", header: "netAmountPaise", numeric: true },
        { key: "currency", header: "currency" },
        { key: "type", header: "type" },
        { key: "utr", header: "utr" },
        { key: "settledAt", header: "settledAtUtc" }
      ];
      rows = await SettlementRecord.find(buildBaseScope(req, "settledAt"))
        .sort({ settledAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else if (reportType === "fees") {
      columns = [
        { key: "gatewayPaymentId", header: "gatewayPaymentId" },
        { key: "merchantOrderId", header: "merchantOrderId" },
        { key: "amountPaise", header: "amountPaise", numeric: true },
        { key: "feePaise", header: "feePaise", numeric: true },
        { key: "taxPaise", header: "taxPaise", numeric: true },
        { key: "currency", header: "currency" },
        { key: "method", header: "method" },
        { key: "status", header: "status" },
        { key: "gatewayCreatedAt", header: "gatewayCreatedAtUtc" }
      ];
      rows = await GatewayPayment.find(buildBaseScope(req, "gatewayCreatedAt"))
        .sort({ gatewayCreatedAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else if (reportType === "analytics-summary") {
      const overview = await getOverviewAnalytics({
        tenantId: tenantScope,
        from: req.query.from,
        to: req.query.to,
        batchId: req.query.batchId
      });
      columns = [
        { key: "metric", header: "metric" },
        { key: "value", header: "value" },
        { key: "unit", header: "unit" }
      ];
      const k = overview.kpis;
      rows = [
        { metric: "totalImportedRecords", value: k.totalImportedRecords, unit: "rows" },
        { metric: "totalReconciliationOutcomes", value: k.totalReconciliationOutcomes, unit: "orders" },
        { metric: "matchedTransactions", value: k.matchedTransactions, unit: "orders" },
        { metric: "unmatchedTransactions", value: k.unmatchedTransactions, unit: "orders" },
        { metric: "exceptionsDetected", value: k.exceptionsDetected, unit: "cases" },
        { metric: "reconciliationSuccessRatePct", value: k.reconciliationSuccessRatePct ?? "UNAVAILABLE", unit: "percent" },
        { metric: "totalMismatchExposurePaise", value: k.totalMismatchExposurePaise, unit: "paise" },
        { metric: "totalFeeDiscrepancyPaise", value: k.totalFeeDiscrepancyPaise, unit: "paise" },
        { metric: "pendingExceptionCount", value: k.pendingExceptionCount, unit: "cases" },
        { metric: "medianSettlementDelayHours", value: k.medianSettlementDelayHours ?? "UNAVAILABLE", unit: "hours" }
      ];
    } else if (reportType === "ml-anomalies") {
      columns = [
        { key: "scoreId", header: "scoreId" },
        { key: "paymentCaseId", header: "paymentCaseId" },
        { key: "gatewayPaymentId", header: "gatewayPaymentId" },
        { key: "merchantOrderId", header: "merchantOrderId" },
        { key: "modelVersion", header: "modelVersion" },
        { key: "anomalyScore", header: "anomalyScore", numeric: true },
        { key: "riskCategory", header: "riskCategory" },
        { key: "scoreStatus", header: "scoreStatus" },
        { key: "advisoryOnly", header: "advisoryOnly" },
        { key: "scoredAt", header: "scoredAtUtc" }
      ];
      rows = await MLAnomalyScore.find(buildBaseScope(req, "scoredAt"))
        .sort({ scoredAt: -1 })
        .limit(MAX_EXPORT_ROWS)
        .lean();
    } else {
      throw AppError.badRequest(
        `Unsupported reportType '${reportType}'. Allowed: import-batches, reconciliation-runs, matched, exceptions, mismatches, settlements, fees, analytics-summary, ml-anomalies`
      );
    }

    const csv = serializeRowsToCsv(columns, rows);
    const filename = `reconai_${reportType}_${new Date().toISOString().slice(0, 10)}.csv`;

    await createAuditEvent({
      actorType: "HUMAN",
      actorId: req.user.sub || req.user.userId,
      tenantId: tenantScope,
      action: "REPORT_EXPORTED",
      entityType: "ExportReport",
      entityId: reportType,
      metadata: {
        reportType,
        rowCount: rows.length,
        generatedAt: new Date().toISOString()
      }
    });

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(csv);
  })
);

export default router;
