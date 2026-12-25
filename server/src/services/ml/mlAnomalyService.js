import crypto from "crypto";
import { MLAnomalyScore } from "../../models/MLAnomalyScore.js";
import { GatewayPayment } from "../../models/GatewayPayment.js";
import { SettlementRecord } from "../../models/SettlementRecord.js";
import { createAuditEvent } from "../audit/auditService.js";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../utils/AppError.js";

/**
 * Optional, strictly advisory ML anomaly scoring service adapter.
 * Disabled by default (ML_ANOMALY_SCORING_ENABLED=false).
 * Never alters payment status, policy eligibility, or Case 22 Safe Hold.
 */

export function getMlConfigStatus() {
  const env = getEnv();
  const rawEnabled = process.env.ML_ANOMALY_SCORING_ENABLED;
  const enabled =
    rawEnabled !== undefined
      ? String(rawEnabled).toLowerCase() === "true" || rawEnabled === "1"
      : env.ML_ANOMALY_SCORING_ENABLED === true;
  const url = process.env.ML_SERVICE_URL !== undefined ? process.env.ML_SERVICE_URL : env.ML_SERVICE_URL;
  const token = process.env.ML_SERVICE_TOKEN !== undefined ? process.env.ML_SERVICE_TOKEN : env.ML_SERVICE_TOKEN;
  const modelVersion = process.env.ML_MODEL_VERSION || env.ML_MODEL_VERSION || "isolation_forest_v1";
  const configured = Boolean(url && token);
  return {
    enabled,
    configured,
    modelVersion,
    mode: enabled && configured ? "ACTIVE_ADVISORY" : "DISABLED_ADVISORY",
    advisoryOnly: true
  };
}

export function extractTransactionFeatures(payment, settlement = null) {
  const amountPaise = Number.isSafeInteger(payment?.amountPaise) ? payment.amountPaise : 0;
  const feePaise = Number.isSafeInteger(payment?.feePaise) ? payment.feePaise : 0;
  const taxPaise = Number.isSafeInteger(payment?.taxPaise) ? payment.taxPaise : 0;
  const refundAmountPaise = Number.isSafeInteger(payment?.refundAmountPaise) ? payment.refundAmountPaise : 0;

  const feePct = amountPaise > 0 ? Number(((feePaise / amountPaise) * 100).toFixed(4)) : 0;
  const refundRatio = amountPaise > 0 ? Number((refundAmountPaise / amountPaise).toFixed(4)) : 0;

  let settlementDelayHours = 0;
  if (settlement?.settledAt && payment?.gatewayCreatedAt) {
    const delta = (new Date(settlement.settledAt).getTime() - new Date(payment.gatewayCreatedAt).getTime()) / 3600000;
    settlementDelayHours = Number.isFinite(delta) && delta >= 0 ? Number(delta.toFixed(2)) : 0;
  }

  const created = payment?.gatewayCreatedAt ? new Date(payment.gatewayCreatedAt) : new Date();
  const hourUtc = Number.isNaN(created.getTime()) ? 0 : created.getUTCHours();
  const dayOfWeekUtc = Number.isNaN(created.getTime()) ? 0 : created.getUTCDay();

  return {
    amount_paise: amountPaise,
    fee_paise: feePaise,
    tax_paise: taxPaise,
    fee_pct: feePct,
    refund_ratio: refundRatio,
    settlement_delay_hours: settlementDelayHours,
    hour_utc: hourUtc,
    day_of_week_utc: dayOfWeekUtc
  };
}

export async function scoreTransactionsWithMl({ tenantId, gatewayPaymentIds = [], actorId, customFetch = null }) {
  if (!tenantId) {
    throw AppError.badRequest("Explicit tenantId is required for ML anomaly scoring");
  }
  const cleanTenant = String(tenantId).trim();
  const status = getMlConfigStatus();

  await createAuditEvent({
    actorType: "HUMAN",
    actorId: actorId || "unknown-admin",
    tenantId: cleanTenant,
    action: "ML_SCORING_REQUESTED",
    entityType: "MLAnomalyScore",
    entityId: status.modelVersion,
    metadata: { requestedCount: gatewayPaymentIds.length, enabled: status.enabled, configured: status.configured }
  });

  if (!status.enabled || !status.configured) {
    await createAuditEvent({
      actorType: "SYSTEM",
      actorId: "ml-anomaly-adapter",
      tenantId: cleanTenant,
      action: "ML_SCORING_UNAVAILABLE",
      entityType: "MLAnomalyScore",
      entityId: status.modelVersion,
      reason: "ML anomaly scoring is disabled or unconfigured; reconciliation unaffected."
    }).catch(() => {});

    return {
      scored: 0,
      status: "DISABLED",
      message: "ML anomaly scoring is disabled or ML_SERVICE_URL/ML_SERVICE_TOKEN is not configured. Reconciliation continues unaffected.",
      scores: []
    };
  }

  const env = getEnv();
  const query = { tenantId: cleanTenant };
  if (gatewayPaymentIds.length > 0) {
    query.gatewayPaymentId = { $in: gatewayPaymentIds.map((id) => String(id).trim()) };
  }
  const payments = await GatewayPayment.find(query).limit(200).lean();
  if (payments.length === 0) {
    return { scored: 0, status: "NO_RECORDS", scores: [] };
  }

  const payIds = payments.map((p) => p.gatewayPaymentId);
  const settlements = await SettlementRecord.find({
    tenantId: cleanTenant,
    entityId: { $in: payIds }
  }).lean();
  const settlementByPay = new Map();
  for (const s of settlements) {
    if (!settlementByPay.has(s.entityId)) settlementByPay.set(s.entityId, s);
  }

  const items = payments.map((p) => ({
    id: p.gatewayPaymentId,
    features: extractTransactionFeatures(p, settlementByPay.get(p.gatewayPaymentId) || null)
  }));

  const fetcher = customFetch || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.ML_REQUEST_TIMEOUT_MS);

  try {
    const baseUrl = process.env.ML_SERVICE_URL || env.ML_SERVICE_URL;
    const serviceToken = process.env.ML_SERVICE_TOKEN || env.ML_SERVICE_TOKEN;
    const endpoint = `${baseUrl.replace(/\/$/, "")}/v1/score`;
    const res = await fetcher(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ML-Service-Token": serviceToken
      },
      body: JSON.stringify({ modelVersion: status.modelVersion, items }),
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`ML service returned HTTP ${res.status}`);
    }
    const payload = await res.json();
    const results = Array.isArray(payload?.scores) ? payload.scores : [];
    const payById = new Map(payments.map((p) => [p.gatewayPaymentId, p]));

    const docsToInsert = [];
    for (const r of results) {
      const p = payById.get(r.id);
      if (!p) continue;
      const numericScore = Number(r.anomalyScore);
      if (!Number.isFinite(numericScore) || numericScore < 0 || numericScore > 1) continue;
      const riskCategory = ["LOW", "MEDIUM", "HIGH"].includes(r.riskCategory)
        ? r.riskCategory
        : numericScore >= 0.75
        ? "HIGH"
        : numericScore >= 0.45
        ? "MEDIUM"
        : "LOW";

      docsToInsert.push({
        scoreId: `ML-${crypto.randomUUID()}`,
        tenantId: cleanTenant,
        paymentCaseId: null,
        gatewayPaymentId: p.gatewayPaymentId,
        merchantOrderId: p.merchantOrderId || null,
        sourceImportBatchId: p.importBatchId || null,
        modelVersion: String(payload.modelVersion || status.modelVersion),
        anomalyScore: Number(numericScore.toFixed(4)),
        riskCategory,
        topContributingFeatures: Array.isArray(r.topContributingFeatures) ? r.topContributingFeatures.slice(0, 5) : [],
        scoreStatus: "SCORED",
        advisoryOnly: true,
        scoredAt: new Date()
      });
    }

    if (docsToInsert.length > 0) {
      await MLAnomalyScore.insertMany(docsToInsert);
    }

    await createAuditEvent({
      actorType: "SYSTEM",
      actorId: "ml-anomaly-adapter",
      tenantId: cleanTenant,
      action: "ML_SCORING_COMPLETED",
      entityType: "MLAnomalyScore",
      entityId: String(payload.modelVersion || status.modelVersion),
      metadata: { scoredCount: docsToInsert.length }
    });

    return {
      scored: docsToInsert.length,
      status: "SCORED",
      modelVersion: String(payload.modelVersion || status.modelVersion),
      advisoryOnly: true,
      scores: docsToInsert
    };
  } catch (err) {
    await createAuditEvent({
      actorType: "SYSTEM",
      actorId: "ml-anomaly-adapter",
      tenantId: cleanTenant,
      action: "ML_SCORING_UNAVAILABLE",
      entityType: "MLAnomalyScore",
      entityId: status.modelVersion,
      reason: err.message
    }).catch(() => {});

    return {
      scored: 0,
      status: "UNAVAILABLE",
      message: "ML scoring service is unavailable; reconciliation and financial controls remain unaffected.",
      scores: []
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function getMlAnomalySummaryAndList({ tenantId = null, riskCategory, page = 1, limit = 25 } = {}) {
  const match = tenantId ? { tenantId: String(tenantId).trim() } : { tenantId: { $ne: "unassigned_provider_quarantine" } };
  const listMatch = { ...match };
  if (riskCategory) listMatch.riskCategory = String(riskCategory).trim().toUpperCase();

  const pNum = Number(page);
  const lNum = Number(limit);
  const p = Number.isInteger(pNum) && pNum >= 1 ? pNum : 1;
  const l = Number.isInteger(lNum) && lNum >= 1 ? Math.min(100, lNum) : 25;

  const [riskAgg, latestDoc, items, total] = await Promise.all([
    MLAnomalyScore.aggregate([
      { $match: match },
      { $group: { _id: "$riskCategory", count: { $sum: 1 } } }
    ]),
    MLAnomalyScore.findOne(match).sort({ scoredAt: -1 }).select({ modelVersion: 1, scoredAt: 1 }).lean(),
    MLAnomalyScore.find(listMatch).sort({ anomalyScore: -1, scoredAt: -1 }).skip((p - 1) * l).limit(l).lean(),
    MLAnomalyScore.countDocuments(listMatch)
  ]);

  const counts = { LOW: 0, MEDIUM: 0, HIGH: 0 };
  for (const r of riskAgg) {
    if (r._id in counts) counts[r._id] = r.count;
  }

  return {
    config: getMlConfigStatus(),
    advisoryBanner: "Experimental ML Advisory — Does Not Authorize Financial Actions",
    summary: {
      totalScored: counts.LOW + counts.MEDIUM + counts.HIGH,
      highRisk: counts.HIGH,
      mediumRisk: counts.MEDIUM,
      lowRisk: counts.LOW,
      latestModelVersion: latestDoc?.modelVersion || getMlConfigStatus().modelVersion,
      latestScoredAt: latestDoc?.scoredAt || null
    },
    items,
    pagination: { page: p, limit: l, total, pages: Math.max(1, Math.ceil(total / l)) }
  };
}
