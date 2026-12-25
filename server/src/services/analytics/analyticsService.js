import { ImportBatch } from "../../models/ImportBatch.js";
import { MerchantOrder } from "../../models/MerchantOrder.js";
import { GatewayPayment } from "../../models/GatewayPayment.js";
import { SettlementRecord } from "../../models/SettlementRecord.js";
import { ReconciliationRun } from "../../models/ReconciliationRun.js";
import { ReconciliationResult } from "../../models/ReconciliationResult.js";
import { ExceptionCase } from "../../models/ExceptionCase.js";
import { AiInvestigationRun } from "../../models/AiInvestigationRun.js";
import { PaymentCase } from "../../models/PaymentCase.js";
import { AppError } from "../../utils/AppError.js";

const MAX_DATE_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;

function parseDateWindow(from, to) {
  let fromDate = null;
  let toDate = null;
  if (from) {
    fromDate = new Date(String(from));
    if (Number.isNaN(fromDate.getTime())) throw AppError.badRequest("Invalid 'from' date");
  }
  if (to) {
    toDate = new Date(String(to));
    if (Number.isNaN(toDate.getTime())) throw AppError.badRequest("Invalid 'to' date");
  }
  if (fromDate && toDate) {
    if (fromDate > toDate) throw AppError.badRequest("'from' date must be before or equal to 'to' date");
    if (toDate.getTime() - fromDate.getTime() > MAX_DATE_WINDOW_MS) {
      throw AppError.badRequest("Date window cannot exceed 366 days");
    }
  }
  return { fromDate, toDate };
}

function tenantMatch(tenantId) {
  if (tenantId) return { tenantId: String(tenantId).trim() };
  return { tenantId: { $ne: "unassigned_provider_quarantine" } };
}

function applyDateRange(match, field, fromDate, toDate) {
  if (!fromDate && !toDate) return match;
  const r = {};
  if (fromDate) r.$gte = fromDate;
  if (toDate) r.$lte = toDate;
  return { ...match, [field]: r };
}

function computeMedian(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Number(sorted[mid].toFixed(2));
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function parsePagination(page, limit, maxLimit = 100, defaultLimit = 25) {
  const pNum = Number(page);
  const lNum = Number(limit);
  const p = Number.isInteger(pNum) && pNum >= 1 ? pNum : 1;
  const l = Number.isInteger(lNum) && lNum >= 1 ? Math.min(maxLimit, lNum) : defaultLimit;
  return { p, l, skip: (p - 1) * l };
}

/**
 * Computes settlement delays (in hours) strictly where both payment and settlement timestamps exist.
 */
async function computeSettlementDelayStats({ tenantId, fromDate, toDate, batchId }) {
  const match = applyDateRange(tenantMatch(tenantId), "settledAt", fromDate, toDate);
  if (batchId) match.importBatchId = String(batchId).trim();

  const docs = await SettlementRecord.aggregate([
    { $match: { ...match, entityId: { $ne: null }, settledAt: { $ne: null } } },
    { $limit: 5000 },
    {
      $lookup: {
        from: GatewayPayment.collection.name,
        let: { payId: "$entityId", tId: "$tenantId" },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$gatewayPaymentId", "$$payId"] },
                  { $eq: ["$tenantId", "$$tId"] }
                ]
              }
            }
          },
          { $project: { gatewayCreatedAt: 1, _id: 0 } }
        ],
        as: "payment"
      }
    },
    { $unwind: "$payment" },
    { $match: { "payment.gatewayCreatedAt": { $ne: null } } },
    {
      $project: {
        delayHours: {
          $divide: [{ $subtract: ["$settledAt", "$payment.gatewayCreatedAt"] }, 3600000]
        }
      }
    },
    { $match: { delayHours: { $gte: 0 } } }
  ]);

  const delays = docs.map((d) => d.delayHours).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (delays.length === 0) {
    return {
      sampleSize: 0,
      averageDelayHours: null,
      medianDelayHours: null,
      distribution: []
    };
  }

  const avg = Number((delays.reduce((a, b) => a + b, 0) / delays.length).toFixed(2));
  const median = computeMedian(delays);

  const buckets = [
    { label: "< 12h", count: 0 },
    { label: "12h - 24h", count: 0 },
    { label: "24h - 48h", count: 0 },
    { label: "48h - 72h", count: 0 },
    { label: "> 72h", count: 0 }
  ];
  for (const h of delays) {
    if (h < 12) buckets[0].count += 1;
    else if (h < 24) buckets[1].count += 1;
    else if (h < 48) buckets[2].count += 1;
    else if (h < 72) buckets[3].count += 1;
    else buckets[4].count += 1;
  }

  return {
    sampleSize: delays.length,
    averageDelayHours: avg,
    medianDelayHours: median,
    distribution: buckets
  };
}

/**
 * 1. Overview KPIs + recent batches + latest runs
 */
export async function getOverviewAnalytics({ tenantId = null, from, to, batchId } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);

  const batchMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const resMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const excMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const payMatch = applyDateRange(tenantMatch(tenantId), "gatewayCreatedAt", fromDate, toDate);
  if (batchId) payMatch.importBatchId = String(batchId).trim();

  let runIdsForBatch = null;
  if (batchId) {
    const batchDoc = await ImportBatch.findOne({ ...tenantMatch(tenantId), importBatchId: String(batchId).trim() }).lean();
    runIdsForBatch = batchDoc?.linkedRunId ? [batchDoc.linkedRunId] : [];
    resMatch.runId = { $in: runIdsForBatch };
    excMatch.runId = { $in: runIdsForBatch };
  }

  const [
    importAgg,
    resultAgg,
    excAgg,
    feeDiffAgg,
    delayStats,
    recentBatches,
    latestRuns
  ] = await Promise.all([
    ImportBatch.aggregate([
      { $match: batchMatch },
      { $group: { _id: null, totalCommitted: { $sum: "$committedRows" }, totalBatches: { $sum: 1 } } }
    ]),
    ReconciliationResult.aggregate([
      { $match: resMatch },
      {
        $group: {
          _id: null,
          totalOutcomes: { $sum: 1 },
          matched: { $sum: { $cond: [{ $eq: ["$classification", "MATCHED"] }, 1, 0] } },
          unmatched: { $sum: { $cond: [{ $ne: ["$classification", "MATCHED"] }, 1, 0] } }
        }
      }
    ]),
    ExceptionCase.aggregate([
      { $match: excMatch },
      {
        $group: {
          _id: null,
          totalExceptions: { $sum: 1 },
          pending: { $sum: { $cond: [{ $in: ["$status", ["OPEN", "UNDER_REVIEW"]] }, 1, 0] } },
          unresolvedExposurePaise: {
            $sum: { $cond: [{ $in: ["$status", ["OPEN", "UNDER_REVIEW"]] }, "$financialImpactPaise", 0] }
          },
          totalFeeDiscrepancyPaise: {
            $sum: { $cond: [{ $eq: ["$type", "FEE_MISMATCH"] }, "$financialImpactPaise", 0] }
          }
        }
      }
    ]),
    SettlementRecord.aggregate([
      { $match: applyDateRange(tenantMatch(tenantId), "settledAt", fromDate, toDate) },
      {
        $lookup: {
          from: GatewayPayment.collection.name,
          let: { payId: "$entityId", tId: "$tenantId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$gatewayPaymentId", "$$payId"] },
                    { $eq: ["$tenantId", "$$tId"] }
                  ]
                }
              }
            },
            { $project: { feePaise: 1, taxPaise: 1, _id: 0 } }
          ],
          as: "payment"
        }
      },
      { $unwind: "$payment" },
      {
        $group: {
          _id: null,
          feeDeltaAbsPaise: {
            $sum: { $abs: { $subtract: [{ $ifNull: ["$feePaise", 0] }, { $ifNull: ["$payment.feePaise", 0] }] } }
          }
        }
      }
    ]),
    computeSettlementDelayStats({ tenantId, fromDate, toDate, batchId }),
    ImportBatch.find(tenantMatch(tenantId)).sort({ createdAt: -1 }).limit(5).lean(),
    ReconciliationRun.find(tenantMatch(tenantId)).sort({ createdAt: -1 }).limit(5).lean()
  ]);

  const totalImportedRecords = importAgg[0]?.totalCommitted ?? 0;
  const totalOutcomes = resultAgg[0]?.totalOutcomes ?? 0;
  const matched = resultAgg[0]?.matched ?? 0;
  const unmatched = resultAgg[0]?.unmatched ?? 0;
  const excRow = excAgg[0] || {};
  const feeDiffFromJoin = feeDiffAgg[0]?.feeDeltaAbsPaise ?? 0;
  const totalFeeDiscrepancyPaise = Math.max(feeDiffFromJoin, excRow.totalFeeDiscrepancyPaise ?? 0);

  const reconciliationSuccessRatePct =
    totalOutcomes > 0 ? Number(((matched / totalOutcomes) * 100).toFixed(2)) : null;

  return {
    kpis: {
      totalImportedRecords,
      totalReconciliationOutcomes: totalOutcomes,
      matchedTransactions: matched,
      unmatchedTransactions: unmatched,
      exceptionsDetected: excRow.totalExceptions ?? 0,
      reconciliationSuccessRatePct,
      totalMismatchExposurePaise: excRow.unresolvedExposurePaise ?? 0,
      totalFeeDiscrepancyPaise,
      pendingExceptionCount: excRow.pending ?? 0,
      medianSettlementDelayHours: delayStats.medianDelayHours
    },
    denominatorNote:
      "reconciliationSuccessRatePct = matchedTransactions / (matchedTransactions + unmatchedTransactions) * 100. Source imported rows are counted separately from unique order reconciliation outcomes.",
    recentBatches,
    latestRuns
  };
}

/**
 * 2. Volume Analytics (daily / weekly / monthly, status, batch)
 */
export async function getVolumeAnalytics({ tenantId = null, from, to, granularity = "day", status, batchId, currency } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const match = applyDateRange(tenantMatch(tenantId), "gatewayCreatedAt", fromDate, toDate);
  if (status) match.status = String(status).trim().toUpperCase();
  if (batchId) match.importBatchId = String(batchId).trim();
  if (currency) match.currency = String(currency).trim().toUpperCase();

  const fmt = granularity === "month" ? "%Y-%m" : granularity === "week" ? "%G-W%V" : "%Y-%m-%d";

  const [series, byStatus, byMethod, byBatch] = await Promise.all([
    GatewayPayment.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: fmt, date: "$gatewayCreatedAt", timezone: "UTC" } },
          count: { $sum: 1 },
          totalAmountPaise: { $sum: "$amountPaise" }
        }
      },
      { $sort: { _id: 1 } },
      { $project: { period: "$_id", count: 1, totalAmountPaise: 1, _id: 0 } }
    ]),
    GatewayPayment.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
          totalAmountPaise: { $sum: "$amountPaise" }
        }
      },
      { $sort: { count: -1 } },
      { $project: { status: "$_id", count: 1, totalAmountPaise: 1, _id: 0 } }
    ]),
    GatewayPayment.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$method",
          count: { $sum: 1 },
          totalAmountPaise: { $sum: "$amountPaise" }
        }
      },
      { $sort: { count: -1 } },
      { $project: { method: "$_id", count: 1, totalAmountPaise: 1, _id: 0 } }
    ]),
    GatewayPayment.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $ifNull: ["$importBatchId", "UNBATCHED"] },
          count: { $sum: 1 },
          totalAmountPaise: { $sum: "$amountPaise" }
        }
      },
      { $sort: { count: -1 } },
      { $limit: 20 },
      { $project: { importBatchId: "$_id", count: 1, totalAmountPaise: 1, _id: 0 } }
    ])
  ]);

  return { granularity, series, byStatus, byMethod, byBatch };
}

/**
 * 3. Reconciliation Performance Analytics
 */
export async function getReconciliationAnalytics({ tenantId = null, from, to } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const runMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const resMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);

  const [runs, classificationBreakdown] = await Promise.all([
    ReconciliationRun.find(runMatch)
      .sort({ createdAt: -1 })
      .limit(30)
      .select({
        runId: 1,
        name: 1,
        sourceMode: 1,
        status: 1,
        processedRecords: 1,
        durationMs: 1,
        metrics: 1,
        createdAt: 1
      })
      .lean(),
    ReconciliationResult.aggregate([
      { $match: resMatch },
      {
        $group: {
          _id: "$classification",
          count: { $sum: 1 },
          totalExpectedPaise: { $sum: { $ifNull: ["$expectedAmountPaise", 0] } }
        }
      },
      { $sort: { count: -1 } },
      { $project: { classification: "$_id", count: 1, totalExpectedPaise: 1, _id: 0 } }
    ])
  ]);

  return {
    runTrends: runs.reverse().map((r) => ({
      runId: r.runId,
      name: r.name,
      sourceMode: r.sourceMode,
      status: r.status,
      processedRecords: r.processedRecords ?? 0,
      matchedCount: r.metrics?.matchedCount ?? 0,
      exceptionCount: r.metrics?.exceptionCount ?? 0,
      durationMs: r.durationMs ?? 0,
      matchRatePct:
        (r.processedRecords ?? 0) > 0
          ? Number((((r.metrics?.matchedCount ?? 0) / r.processedRecords) * 100).toFixed(2))
          : null,
      createdAt: r.createdAt
    })),
    classificationBreakdown
  };
}

/**
 * 4. Mismatch Analytics
 */
export async function getMismatchAnalytics({ tenantId = null, from, to } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const match = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);

  const [byCategory, bySeverity, trend] = await Promise.all([
    ExceptionCase.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$type",
          count: { $sum: 1 },
          activeCount: { $sum: { $cond: [{ $in: ["$status", ["OPEN", "UNDER_REVIEW"]] }, 1, 0] } },
          unresolvedExposurePaise: {
            $sum: { $cond: [{ $in: ["$status", ["OPEN", "UNDER_REVIEW"]] }, "$financialImpactPaise", 0] }
          },
          totalExposurePaise: { $sum: "$financialImpactPaise" }
        }
      },
      { $sort: { unresolvedExposurePaise: -1, count: -1 } },
      {
        $project: {
          category: "$_id",
          count: 1,
          activeCount: 1,
          unresolvedExposurePaise: 1,
          totalExposurePaise: 1,
          _id: 0
        }
      }
    ]),
    ExceptionCase.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$severity",
          count: { $sum: 1 },
          unresolvedExposurePaise: {
            $sum: { $cond: [{ $in: ["$status", ["OPEN", "UNDER_REVIEW"]] }, "$financialImpactPaise", 0] }
          }
        }
      },
      { $project: { severity: "$_id", count: 1, unresolvedExposurePaise: 1, _id: 0 } }
    ]),
    ExceptionCase.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "UTC" } },
          count: { $sum: 1 },
          exposurePaise: { $sum: "$financialImpactPaise" }
        }
      },
      { $sort: { _id: 1 } },
      { $project: { date: "$_id", count: 1, exposurePaise: 1, _id: 0 } }
    ])
  ]);

  return { byCategory, bySeverity, trend };
}

/**
 * 5. Fee & Tax Analytics
 */
export async function getFeeAnalytics({ tenantId = null, from, to, batchId } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const sMatch = applyDateRange(tenantMatch(tenantId), "settledAt", fromDate, toDate);
  if (batchId) sMatch.importBatchId = String(batchId).trim();

  const [comparison, trend] = await Promise.all([
    SettlementRecord.aggregate([
      { $match: sMatch },
      {
        $lookup: {
          from: GatewayPayment.collection.name,
          let: { payId: "$entityId", tId: "$tenantId" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$gatewayPaymentId", "$$payId"] },
                    { $eq: ["$tenantId", "$$tId"] }
                  ]
                }
              }
            },
            { $project: { feePaise: 1, taxPaise: 1, method: 1, _id: 0 } }
          ],
          as: "payment"
        }
      },
      { $unwind: { path: "$payment", preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: null,
          records: { $sum: 1 },
          matchedRecords: { $sum: { $cond: [{ $ifNull: ["$payment", false] }, 1, 0] } },
          expectedFeePaise: { $sum: { $ifNull: ["$payment.feePaise", 0] } },
          actualFeePaise: { $sum: { $ifNull: ["$feePaise", 0] } },
          expectedTaxPaise: { $sum: { $ifNull: ["$payment.taxPaise", 0] } },
          actualTaxPaise: { $sum: { $ifNull: ["$taxPaise", 0] } },
          grossPaise: { $sum: { $ifNull: ["$grossAmountPaise", 0] } },
          netPaise: { $sum: { $ifNull: ["$netAmountPaise", 0] } }
        }
      }
    ]),
    SettlementRecord.aggregate([
      { $match: sMatch },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$settledAt", timezone: "UTC" } },
          feePaise: { $sum: { $ifNull: ["$feePaise", 0] } },
          taxPaise: { $sum: { $ifNull: ["$taxPaise", 0] } },
          grossPaise: { $sum: { $ifNull: ["$grossAmountPaise", 0] } },
          netPaise: { $sum: { $ifNull: ["$netAmountPaise", 0] } }
        }
      },
      { $sort: { _id: 1 } },
      { $project: { date: "$_id", feePaise: 1, taxPaise: 1, grossPaise: 1, netPaise: 1, _id: 0 } }
    ])
  ]);

  const row = comparison[0] || {
    records: 0,
    matchedRecords: 0,
    expectedFeePaise: 0,
    actualFeePaise: 0,
    expectedTaxPaise: 0,
    actualTaxPaise: 0,
    grossPaise: 0,
    netPaise: 0
  };

  return {
    summary: {
      ...row,
      feeDifferencePaise: row.actualFeePaise - row.expectedFeePaise,
      absFeeDifferencePaise: Math.abs(row.actualFeePaise - row.expectedFeePaise),
      taxDifferencePaise: row.actualTaxPaise - row.expectedTaxPaise,
      absTaxDifferencePaise: Math.abs(row.actualTaxPaise - row.expectedTaxPaise)
    },
    trend
  };
}

/**
 * 6. Settlement Analytics
 */
export async function getSettlementAnalytics({ tenantId = null, from, to, batchId } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const sMatch = applyDateRange(tenantMatch(tenantId), "settledAt", fromDate, toDate);
  if (batchId) sMatch.importBatchId = String(batchId).trim();

  const [summaryAgg, byType, trend, delayStats] = await Promise.all([
    SettlementRecord.aggregate([
      { $match: sMatch },
      {
        $group: {
          _id: null,
          totalSettlements: { $sum: 1 },
          totalGrossPaise: { $sum: { $ifNull: ["$grossAmountPaise", 0] } },
          totalFeePaise: { $sum: { $ifNull: ["$feePaise", 0] } },
          totalTaxPaise: { $sum: { $ifNull: ["$taxPaise", 0] } },
          totalNetPaise: { $sum: { $ifNull: ["$netAmountPaise", 0] } }
        }
      }
    ]),
    SettlementRecord.aggregate([
      { $match: sMatch },
      { $group: { _id: "$type", count: { $sum: 1 }, netPaise: { $sum: "$netAmountPaise" } } },
      { $project: { type: "$_id", count: 1, netPaise: 1, _id: 0 } }
    ]),
    SettlementRecord.aggregate([
      { $match: sMatch },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$settledAt", timezone: "UTC" } },
          count: { $sum: 1 },
          grossPaise: { $sum: "$grossAmountPaise" },
          netPaise: { $sum: "$netAmountPaise" }
        }
      },
      { $sort: { _id: 1 } },
      { $project: { date: "$_id", count: 1, grossPaise: 1, netPaise: 1, _id: 0 } }
    ]),
    computeSettlementDelayStats({ tenantId, fromDate, toDate, batchId })
  ]);

  const s = summaryAgg[0] || {
    totalSettlements: 0,
    totalGrossPaise: 0,
    totalFeePaise: 0,
    totalTaxPaise: 0,
    totalNetPaise: 0
  };

  return { summary: s, byType, trend, delay: delayStats };
}

/**
 * 7. Exception Aging & Status Analytics
 */
export async function getExceptionAnalytics({ tenantId = null, from, to, asOf } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const asOfDate = asOf ? new Date(String(asOf)) : new Date();
  if (Number.isNaN(asOfDate.getTime())) throw AppError.badRequest("Invalid 'asOf' timestamp");

  const match = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const activeDocs = await ExceptionCase.find({
    ...match,
    status: { $in: ["OPEN", "UNDER_REVIEW"] }
  })
    .select({ createdAt: 1, financialImpactPaise: 1 })
    .lean();

  const agingBuckets = [
    { label: "< 24h", count: 0, exposurePaise: 0 },
    { label: "1 - 3 days", count: 0, exposurePaise: 0 },
    { label: "3 - 7 days", count: 0, exposurePaise: 0 },
    { label: "> 7 days", count: 0, exposurePaise: 0 }
  ];
  for (const d of activeDocs) {
    const ageHours = Math.max(0, (asOfDate.getTime() - new Date(d.createdAt).getTime()) / 3600000);
    const idx = ageHours < 24 ? 0 : ageHours < 72 ? 1 : ageHours < 168 ? 2 : 3;
    agingBuckets[idx].count += 1;
    agingBuckets[idx].exposurePaise += d.financialImpactPaise || 0;
  }

  const byStatus = await ExceptionCase.aggregate([
    { $match: match },
    {
      $group: {
        _id: "$status",
        count: { $sum: 1 },
        exposurePaise: { $sum: "$financialImpactPaise" }
      }
    },
    { $project: { status: "$_id", count: 1, exposurePaise: 1, _id: 0 } }
  ]);

  return {
    asOfUtc: asOfDate.toISOString(),
    activeCount: activeDocs.length,
    byStatus,
    agingBuckets
  };
}

/**
 * 8. AI Advisory vs Human Decision Analytics
 */
export async function getAiDecisionAnalytics({ tenantId = null, from, to } = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const invMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const excMatch = applyDateRange(tenantMatch(tenantId), "createdAt", fromDate, toDate);
  const caseMatch = tenantMatch(tenantId);

  const [invStats, byRecommendation, humanDecisions, safeHoldCount] = await Promise.all([
    AiInvestigationRun.aggregate([
      { $match: invMatch },
      {
        $group: {
          _id: null,
          totalInvestigations: { $sum: 1 },
          fallbackCount: {
            $sum: { $cond: [{ $eq: ["$modelUsed", "FALLBACK_DETERMINISTIC"] }, 1, 0] }
          },
          liveCount: {
            $sum: { $cond: [{ $ne: ["$modelUsed", "FALLBACK_DETERMINISTIC"] }, 1, 0] }
          }
        }
      }
    ]),
    AiInvestigationRun.aggregate([
      { $match: invMatch },
      {
        $group: {
          _id: { $ifNull: ["$resolutionProposal.suggestedNextStep", "NONE"] },
          count: { $sum: 1 }
        }
      },
      { $sort: { count: -1 } },
      { $project: { suggestedNextStep: "$_id", count: 1, _id: 0 } }
    ]),
    ExceptionCase.aggregate([
      { $match: excMatch },
      {
        $group: {
          _id: "$humanDecision",
          count: { $sum: 1 }
        }
      },
      { $project: { decision: "$_id", count: 1, _id: 0 } }
    ]),
    PaymentCase.countDocuments({ ...caseMatch, isSafeHold: true })
  ]);

  const inv = invStats[0] || { totalInvestigations: 0, fallbackCount: 0, liveCount: 0 };

  return {
    advisoryNotice:
      "AI recommendations are strictly advisory and never authorize financial actions. Human decisions are tracked separately.",
    investigations: inv,
    byRecommendation,
    humanDecisions,
    safeHoldCaseCount: safeHoldCount
  };
}

/**
 * 9. Paginated Transactions Explorer
 */
export async function getTransactionsExplorer({
  tenantId = null,
  search,
  status,
  method,
  batchId,
  from,
  to,
  page = 1,
  limit = 25
} = {}) {
  const { fromDate, toDate } = parseDateWindow(from, to);
  const match = applyDateRange(tenantMatch(tenantId), "gatewayCreatedAt", fromDate, toDate);
  if (status) match.status = String(status).trim().toUpperCase();
  if (method) match.method = String(method).trim().toUpperCase();
  if (batchId) match.importBatchId = String(batchId).trim();
  if (search) {
    const escaped = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    match.$or = [
      { gatewayPaymentId: { $regex: escaped, $options: "i" } },
      { merchantOrderId: { $regex: escaped, $options: "i" } }
    ];
  }

  const { p, l, skip } = parsePagination(page, limit, 100, 25);
  const [transactions, total] = await Promise.all([
    GatewayPayment.find(match)
      .sort({ gatewayCreatedAt: -1 })
      .skip(skip)
      .limit(l)
      .select({
        gatewayPaymentId: 1,
        merchantOrderId: 1,
        amountPaise: 1,
        feePaise: 1,
        taxPaise: 1,
        refundAmountPaise: 1,
        currency: 1,
        status: 1,
        method: 1,
        source: 1,
        importBatchId: 1,
        gatewayCreatedAt: 1
      })
      .lean(),
    GatewayPayment.countDocuments(match)
  ]);

  return {
    transactions,
    pagination: { page: p, limit: l, total, pages: Math.max(1, Math.ceil(total / l)) }
  };
}
