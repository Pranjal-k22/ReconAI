import express from "express";
import {
  appendLifecycleEvent,
  getEventsByCaseId,
  getEventsByPaymentId
} from "../services/ledger/paymentLifecycleEventService.js";
import { PaymentLifecycleEvent } from "../models/PaymentLifecycleEvent.js";
import { PaymentCase } from "../models/PaymentCase.js";
import { authenticate, requireRoles, requireTenantScope } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import { AppError } from "../utils/AppError.js";

const router = express.Router();

router.use(authenticate);
router.use(requireTenantScope);

const READ_EVENT_ROLES = [
  ROLES.ADMIN,
  ROLES.SHOP,
  ROLES.AUDITOR,
  ROLES.CUSTOMER,
  ROLES.CUSTOMER_AI,
  ROLES.SHOP_AI,
  ROLES.PAYMENT_CONTROLLER
];

function isCustomerPrincipal(user) {
  return user.role === ROLES.CUSTOMER || user.role === ROLES.CUSTOMER_AI;
}

function resolveEventTenantScope(req) {
  if (req.user.role === ROLES.PAYMENT_CONTROLLER) {
    return req.tenantFilter || null;
  }
  if (req.user.role === ROLES.ADMIN) {
    return req.user.tenantId ? req.user.tenantId : (req.tenantFilter || null);
  }
  if (req.user.role === ROLES.AUDITOR) {
    const hasGlobalAudit = Array.isArray(req.user.scopes) && req.user.scopes.includes("GLOBAL_AUDIT");
    return hasGlobalAudit ? (req.tenantFilter || null) : req.user.tenantId;
  }
  return req.user.tenantId;
}

/**
 * GET /api/payment-events - Lists lifecycle events with strict role, tenant, and customer scoping
 */
router.get("/", requireRoles(...READ_EVENT_ROLES), async (req, res, next) => {
  try {
    const scopedTenantId = resolveEventTenantScope(req);

    if (scopedTenantId && String(scopedTenantId).trim() === "unassigned_provider_quarantine") {
      return res.status(200).json({ success: true, data: [] });
    }

    const query = scopedTenantId
      ? { tenantId: String(scopedTenantId).trim() }
      : { tenantId: { $ne: "unassigned_provider_quarantine" } };

    if (isCustomerPrincipal(req.user)) {
      if (!req.user.customerId || !req.user.tenantId) {
        throw AppError.forbidden("Valid customer and tenant context required");
      }
      const ownedCases = await PaymentCase.find({
        tenantId: req.user.tenantId,
        customerId: req.user.customerId
      })
        .select("caseId gatewayPaymentId merchantOrderId")
        .lean();

      const caseIds = ownedCases.map((c) => c.caseId).filter(Boolean);
      const paymentIds = ownedCases.map((c) => c.gatewayPaymentId).filter(Boolean);
      const orderIds = ownedCases.map((c) => c.merchantOrderId).filter(Boolean);

      if (caseIds.length === 0 && paymentIds.length === 0 && orderIds.length === 0) {
        return res.status(200).json({ success: true, data: [] });
      }

      query.$or = [
        ...(caseIds.length > 0 ? [{ caseId: { $in: caseIds } }] : []),
        ...(paymentIds.length > 0 ? [{ gatewayPaymentId: { $in: paymentIds } }] : []),
        ...(orderIds.length > 0 ? [{ merchantOrderId: { $in: orderIds } }] : [])
      ];
    }

    const rawLimit = Number(req.query.limit);
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(100, rawLimit) : 50;
    const events = await PaymentLifecycleEvent.find(query).limit(limit).sort({ ingestedAt: -1 }).lean();
    res.status(200).json({ success: true, data: events });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/payment-events/case/:caseId - Retrieves normalized lifecycle events for a case
 */
router.get("/case/:caseId", requireRoles(...READ_EVENT_ROLES), async (req, res, next) => {
  try {
    const { caseId } = req.params;
    const scopedTenantId = resolveEventTenantScope(req);

    if (isCustomerPrincipal(req.user)) {
      const ownedCase = await PaymentCase.findOne({
        caseId: String(caseId).trim(),
        tenantId: req.user.tenantId,
        customerId: req.user.customerId
      }).lean();
      if (!ownedCase) {
        throw AppError.notFound(`PaymentCase not found for caseId '${caseId}'`);
      }
    }

    const events = await getEventsByCaseId(caseId, scopedTenantId);
    res.status(200).json({ success: true, data: events });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/payment-events/payment/:paymentId - Retrieves normalized lifecycle events for a payment
 */
router.get("/payment/:paymentId", requireRoles(...READ_EVENT_ROLES), async (req, res, next) => {
  try {
    const { paymentId } = req.params;
    const scopedTenantId = resolveEventTenantScope(req);

    if (isCustomerPrincipal(req.user)) {
      const ownedCase = await PaymentCase.findOne({
        gatewayPaymentId: String(paymentId).trim(),
        tenantId: req.user.tenantId,
        customerId: req.user.customerId
      }).lean();
      if (!ownedCase) {
        throw AppError.notFound(`Payment events not found for paymentId '${paymentId}'`);
      }
    }

    const events = await getEventsByPaymentId(paymentId, scopedTenantId);
    res.status(200).json({ success: true, data: events });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/payment-events - Ingests normalized lifecycle event into append-only ledger
 * Restricted to PAYMENT_CONTROLLER and ADMIN principals.
 */
router.post(
  "/",
  requireRoles(ROLES.PAYMENT_CONTROLLER, ROLES.ADMIN),
  async (req, res, next) => {
    try {
      const payload = { ...req.body };

      // Security Safeguard 1: External API callers cannot assert internal 'RECONAI_SYSTEM' provenance
      if (payload.sourceSystem === "RECONAI_SYSTEM") {
        throw AppError.badRequest("Callers cannot assert 'RECONAI_SYSTEM' provenance via ingestion API");
      }

      // Security Safeguard 2: Callers cannot assert server-verified telemetry trust metadata
      if (
        payload.serverVerifiedTelemetry !== undefined ||
        payload.metadata?.serverVerifiedTelemetry !== undefined ||
        payload.rawPayload?.serverVerifiedTelemetry !== undefined ||
        payload.provenance?.serverVerifiedTelemetry !== undefined
      ) {
        throw AppError.badRequest("Caller-supplied 'serverVerifiedTelemetry' is prohibited; telemetry verification cannot be asserted via API payload");
      }

      if (req.user.tenantId && !payload.tenantId) {
        payload.tenantId = req.user.tenantId;
      }

      payload.actorId = req.user.sub;

      const result = await appendLifecycleEvent(payload);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
