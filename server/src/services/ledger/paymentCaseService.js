import { PaymentCase } from "../../models/PaymentCase.js";
import { createAuditEvent } from "../audit/auditService.js";
import { AppError } from "../../utils/AppError.js";
import { logger } from "../../config/logger.js";
import {
  SUPPORTED_CURRENCIES,
  isValidCurrency,
  sanitizeMetadata
} from "../../models/helpers/validators.js";

/**
 * Generates a stable, unique Payment Case ID.
 * Example: CASE-20261011-8F3A1B
 */
export function generateCaseId() {
  const dateStr = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 8);
  const randStr = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `CASE-${dateStr}-${randStr}`;
}

/**
 * Validates and creates a new PaymentCase with tenant scoping and duplicate prevention.
 * Supports canonical 8 dimensions independently with backward-compatible aliases.
 */
export async function createPaymentCase({
  tenantId,
  customerId = null,
  merchantOrderId = null,
  gatewayPaymentId = null,
  discrepancyCategory,
  orderStatus,
  orderState,
  customerDebitStatus,
  customerDebitState,
  authorizationStatus,
  authorizationState,
  captureStatus,
  captureState,
  settlementStatus,
  settlementState,
  refundStatus,
  refundState,
  disputeStatus,
  disputeState,
  resolutionCaseStatus,
  resolutionCaseState,
  reversalStatus = null,
  reconStatus = null,
  investigationStatus = null,
  expectedAmountPaise = null,
  actualAmountPaise = null,
  currency = "INR",
  isSafeHold = false,
  safeHoldCode = "NONE",
  safeHoldReason = null,
  correlationKey = null,
  metadata = {},
  actorId = "system-case-manager"
} = {}) {
  if (!tenantId || typeof tenantId !== "string" || tenantId.trim().length === 0) {
    throw AppError.badRequest("tenantId is required and must be a non-empty string");
  }

  if (!discrepancyCategory) {
    throw AppError.badRequest("discrepancyCategory is required");
  }

  // Strict currency validation
  if (typeof currency !== "string" || !isValidCurrency(currency)) {
    throw AppError.badRequest(`Invalid or unsupported currency '${currency}'. Supported: ${SUPPORTED_CURRENCIES.join(", ")}`);
  }

  // Idempotent case creation check by correlationKey
  if (correlationKey) {
    const existing = await PaymentCase.findOne({ tenantId, correlationKey });
    if (existing) {
      logger.info({ tenantId, correlationKey, caseId: existing.caseId }, "Existing PaymentCase matched by correlationKey");
      return { isDuplicate: true, paymentCase: existing };
    }
  }

  const caseId = generateCaseId();

  // Resolve canonical 8 dimensions: all 7 financial/evidence dimensions default to UNKNOWN when unevidenced
  const resolvedOrderStatus = orderStatus || orderState || "UNKNOWN";
  const resolvedCustomerDebitStatus = customerDebitStatus || customerDebitState || "UNKNOWN";
  const resolvedAuthorizationStatus = authorizationStatus || authorizationState || "UNKNOWN";
  const resolvedCaptureStatus = captureStatus || captureState || "UNKNOWN";
  const resolvedSettlementStatus = settlementStatus || settlementState || "UNKNOWN";
  const resolvedRefundStatus = refundStatus || refundState || "UNKNOWN";
  const resolvedDisputeStatus = disputeStatus || disputeState || "UNKNOWN";
  const resolvedResolutionCaseStatus = resolutionCaseStatus || resolutionCaseState || "CASE_DETECTED";

  const sanitizedMeta = sanitizeMetadata(metadata);

  try {
    const paymentCase = await PaymentCase.create({
      caseId,
      tenantId: tenantId.trim(),
      customerId: customerId ? customerId.trim() : null,
      merchantOrderId: merchantOrderId ? merchantOrderId.trim() : null,
      gatewayPaymentId: gatewayPaymentId ? gatewayPaymentId.trim() : null,
      discrepancyCategory,
      orderStatus: resolvedOrderStatus,
      customerDebitStatus: resolvedCustomerDebitStatus,
      authorizationStatus: resolvedAuthorizationStatus,
      captureStatus: resolvedCaptureStatus,
      settlementStatus: resolvedSettlementStatus,
      refundStatus: resolvedRefundStatus,
      disputeStatus: resolvedDisputeStatus,
      resolutionCaseStatus: resolvedResolutionCaseStatus,
      reversalStatus,
      reconStatus,
      investigationStatus,
      expectedAmountPaise,
      actualAmountPaise,
      currency,
      isSafeHold,
      safeHoldCode,
      safeHoldReason: safeHoldReason ? safeHoldReason.slice(0, 256) : null,
      correlationKey: correlationKey ? correlationKey.trim() : null,
      metadata: sanitizedMeta,
      detectedAt: new Date()
    });

    // Record audit event
    await createAuditEvent({
      actorType: "SYSTEM",
      actorId,
      tenantId: tenantId.trim(),
      action: "CONTROLLER_RUN_STARTED",
      entityType: "PaymentCase",
      entityId: caseId,
      metadata: {
        tenantId: tenantId.trim(),
        caseId,
        discrepancyCategory,
        resolutionCaseStatus: resolvedResolutionCaseStatus,
        isSafeHold
      }
    });

    return { isDuplicate: false, paymentCase };
  } catch (err) {
    // Handle duplicate key error from MongoDB unique index
    if (err.code === 11000) {
      if (correlationKey) {
        const existing = await PaymentCase.findOne({ tenantId, correlationKey });
        if (existing) {
          return { isDuplicate: true, paymentCase: existing };
        }
      }
      throw AppError.conflict(`Duplicate payment case detected for tenant '${tenantId}'`);
    }
    throw err;
  }
}

/**
 * Retrieves a PaymentCase by caseId, enforcing tenant boundary when tenantId is provided.
 */
export async function getPaymentCaseById(caseId, tenantId = null) {
  if (!caseId) {
    throw AppError.badRequest("caseId is required");
  }

  const query = { caseId: String(caseId).trim() };
  if (tenantId) {
    const cleanTenant = String(tenantId).trim();
    if (cleanTenant === "unassigned_provider_quarantine") {
      throw AppError.notFound(`PaymentCase not found for caseId '${caseId}'`);
    }
    query.tenantId = cleanTenant;
  } else {
    query.tenantId = { $ne: "unassigned_provider_quarantine" };
  }

  const paymentCase = await PaymentCase.findOne(query);
  if (!paymentCase) {
    throw AppError.notFound(`PaymentCase not found for caseId '${caseId}'`);
  }

  return paymentCase;
}

/**
 * Updates a PaymentCase safe-hold status and reason.
 * Enforces the non-negotiable Case 22 invariant: a late capture on a cancelled order
 * can never be released from Safe Hold, have its hold code overwritten, or have its reason erased.
 */
export async function updatePaymentCaseSafeHold({
  caseId,
  tenantId,
  isSafeHold,
  safeHoldCode = "GENERAL_SAFE_HOLD",
  safeHoldReason,
  actorId = "system-safe-hold-service",
  actorType = "SYSTEM"
}) {
  const paymentCase = await getPaymentCaseById(caseId, tenantId);

  const isCase22 =
    paymentCase.discrepancyCategory === "CANCELLED_ORDER_CAPTURED" ||
    paymentCase.safeHoldCode === "LATE_CAPTURE_CANCELLED_ORDER" ||
    (paymentCase.orderStatus === "ORDER_CANCELLED" && paymentCase.captureStatus === "CAPTURE_CAPTURED");

  if (isCase22) {
    if (!Boolean(isSafeHold)) {
      throw new AppError(
        "Case 22 invariant violation: late capture on a cancelled order must remain in unconditional SAFE_HOLD and cannot be released via this endpoint.",
        409,
        "CASE_22_SAFE_HOLD_IMMUTABLE"
      );
    }
    if (safeHoldCode && safeHoldCode !== "LATE_CAPTURE_CANCELLED_ORDER") {
      throw new AppError(
        "Case 22 invariant violation: safeHoldCode for late capture on a cancelled order cannot be changed from LATE_CAPTURE_CANCELLED_ORDER.",
        409,
        "CASE_22_SAFE_HOLD_IMMUTABLE"
      );
    }
    if (safeHoldReason !== undefined && (!safeHoldReason || String(safeHoldReason).trim().length === 0)) {
      throw new AppError(
        "Case 22 invariant violation: safeHoldReason cannot be cleared for Case 22.",
        409,
        "CASE_22_SAFE_HOLD_IMMUTABLE"
      );
    }
  }

  const beforeState = {
    isSafeHold: paymentCase.isSafeHold,
    safeHoldCode: paymentCase.safeHoldCode,
    safeHoldReason: paymentCase.safeHoldReason,
    resolutionCaseStatus: paymentCase.resolutionCaseStatus
  };

  paymentCase.isSafeHold = Boolean(isSafeHold);
  paymentCase.safeHoldCode = isSafeHold
    ? (isCase22 ? "LATE_CAPTURE_CANCELLED_ORDER" : safeHoldCode)
    : "NONE";
  paymentCase.safeHoldReason = isSafeHold
    ? (safeHoldReason ? String(safeHoldReason).trim().slice(0, 256) : paymentCase.safeHoldReason)
    : null;

  if (isSafeHold) {
    paymentCase.resolutionCaseStatus = "CASE_SAFE_HOLD";
  }

  await paymentCase.save();

  await createAuditEvent({
    actorType,
    actorId,
    tenantId: paymentCase.tenantId,
    action: isSafeHold ? "SAFE_HOLD_APPLIED" : "CONTROLLER_SAFETY_GATE_EVALUATED",
    entityType: "PaymentCase",
    entityId: paymentCase.caseId,
    before: beforeState,
    after: {
      isSafeHold: paymentCase.isSafeHold,
      safeHoldCode: paymentCase.safeHoldCode,
      safeHoldReason: paymentCase.safeHoldReason,
      resolutionCaseStatus: paymentCase.resolutionCaseStatus
    },
    metadata: {
      tenantId: paymentCase.tenantId,
      isSafeHold: paymentCase.isSafeHold,
      safeHoldCode: paymentCase.safeHoldCode,
      safeHoldReason: paymentCase.safeHoldReason
    }
  });

  return paymentCase;
}

/**
 * Lists PaymentCases with filtering and strict pagination validation.
 */
export async function listPaymentCases({
  tenantId,
  resolutionCaseStatus,
  resolutionCaseState,
  isSafeHold,
  page = 1,
  limit = 50
} = {}) {
  const safePageNum = Number(page);
  const safeLimitNum = Number(limit);
  const p = Number.isInteger(safePageNum) && safePageNum >= 1 ? safePageNum : 1;
  const l = Number.isInteger(safeLimitNum) && safeLimitNum >= 1 ? Math.min(100, safeLimitNum) : 50;

  const filter = {};
  const cleanTenant = tenantId ? String(tenantId).trim() : null;

  if (cleanTenant) {
    if (cleanTenant === "unassigned_provider_quarantine") {
      return {
        cases: [],
        pagination: {
          page: p,
          limit: l,
          total: 0,
          pages: 0
        }
      };
    }
    filter.tenantId = cleanTenant;
  } else {
    filter.tenantId = { $ne: "unassigned_provider_quarantine" };
  }

  const statusFilter = resolutionCaseStatus || resolutionCaseState;
  if (statusFilter) filter.resolutionCaseStatus = statusFilter;
  if (typeof isSafeHold === "boolean") filter.isSafeHold = isSafeHold;

  const skip = (p - 1) * l;
  const [cases, total] = await Promise.all([
    PaymentCase.find(filter).sort({ detectedAt: -1 }).skip(skip).limit(l).lean(),
    PaymentCase.countDocuments(filter)
  ]);

  return {
    cases,
    pagination: {
      page: p,
      limit: l,
      total,
      pages: Math.ceil(total / l)
    }
  };
}
