import express from "express";
import { z } from "zod";
import { authenticate, requireRoles } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import { MerchantOrder } from "../models/MerchantOrder.js";
import { GatewayPayment } from "../models/GatewayPayment.js";
import { createAuditEvent } from "../services/audit/auditService.js";

const router = express.Router();

const QUARANTINE_SENTINEL = "unassigned_provider_quarantine";

const createOrderBodySchema = z
  .object({
    merchantOrderId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,64}$/, "merchantOrderId must be 3..64 chars [A-Za-z0-9_-]"),
    customerId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_@.-]{2,64}$/, "customerId must be 2..64 safe characters"),
    amountPaise: z
      .number()
      .int("amountPaise must be an integer")
      .positive("amountPaise must be positive")
      .max(Number.MAX_SAFE_INTEGER),
    currency: z.enum(["INR"]).default("INR"),
    status: z
      .enum(["CREATED", "PENDING", "PAID", "PARTIALLY_PAID", "CANCELLED", "REFUNDED", "FAILED"])
      .default("CREATED"),
    notes: z.string().max(500).optional()
  })
  .strict();

const linkPaymentBodySchema = z
  .object({
    gatewayPaymentId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,64}$/, "gatewayPaymentId must be 3..64 chars [A-Za-z0-9_-]"),
    amountPaise: z
      .number()
      .int("amountPaise must be an integer")
      .positive("amountPaise must be positive")
      .max(Number.MAX_SAFE_INTEGER),
    currency: z.enum(["INR"]).default("INR"),
    status: z
      .enum(["CREATED", "AUTHORIZED", "CAPTURED", "FAILED", "REFUNDED", "PARTIALLY_REFUNDED"])
      .default("CAPTURED"),
    method: z
      .enum(["CARD", "UPI", "NETBANKING", "WALLET", "EMI", "BANK_TRANSFER", "OTHER", "UNKNOWN"])
      .default("UPI")
  })
  .strict();

/**
 * Resolves explicit tenant context for mutating order operations.
 * - Tenant-scoped actors use req.user.tenantId strictly (mismatching X-Tenant-Id => 403).
 * - Global admins (tenantId === null) MUST provide an explicit non-sentinel X-Tenant-Id header.
 */
function resolveWriteTenant(req, res) {
  const headerTenant = req.headers["x-tenant-id"]
    ? String(req.headers["x-tenant-id"]).trim()
    : null;

  if (req.user?.tenantId) {
    if (headerTenant && headerTenant !== req.user.tenantId) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Cross-tenant X-Tenant-Id header rejected for tenant-scoped principal."
      });
      return null;
    }
    return req.user.tenantId;
  }

  // Global admin or system service principal must specify explicit tenant context
  if (!headerTenant || headerTenant === QUARANTINE_SENTINEL) {
    res.status(400).json({
      error: "TENANT_CONTEXT_REQUIRED",
      message: "Global administrator must supply an explicit non-sentinel X-Tenant-Id header for order mutations."
    });
    return null;
  }
  return headerTenant;
}

router.use(authenticate);

/**
 * POST /api/orders
 * Authenticated order creation binding customerId server-side inside tenant scope.
 * Never accepts tenantId in the request body (.strict()).
 */
router.post(
  "/",
  requireRoles(ROLES.ADMIN, ROLES.PAYMENT_CONTROLLER),
  async (req, res, next) => {
    try {
      const tenantId = resolveWriteTenant(req, res);
      if (!tenantId) return;

      const parsed = createOrderBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: "INVALID_REQUEST_BODY",
          message: parsed.error.errors[0]?.message || "Invalid order payload.",
          details: parsed.error.errors
        });
      }

      const { merchantOrderId, customerId, amountPaise, currency, status, notes } = parsed.data;

      const existing = await MerchantOrder.findOne({ merchantOrderId }).lean();
      if (existing) {
        return res.status(409).json({
          error: "ORDER_ALREADY_EXISTS",
          message: "An order with this merchantOrderId already exists."
        });
      }

      const order = await MerchantOrder.create({
        merchantOrderId,
        tenantId,
        customerId,
        amountPaise,
        currency,
        status,
        source: "API",
        notes: notes || null
      });

      await createAuditEvent({
        actorType: req.user.identityType === "SERVICE" ? "SERVICE" : "HUMAN",
        actorId: req.user.sub || req.user.userId || "unknown",
        tenantId,
        action: "ORDER_CREATED",
        entityType: "MerchantOrder",
        entityId: order.merchantOrderId,
        metadata: {
          merchantOrderId: order.merchantOrderId,
          customerId: order.customerId,
          amountPaise: order.amountPaise,
          currency: order.currency,
          status: order.status
        }
      });

      return res.status(201).json({
        success: true,
        data: {
          merchantOrderId: order.merchantOrderId,
          tenantId: order.tenantId,
          customerId: order.customerId,
          amountPaise: order.amountPaise,
          currency: order.currency,
          status: order.status,
          source: order.source
        }
      });
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({
          error: "ORDER_ALREADY_EXISTS",
          message: "An order with this merchantOrderId already exists."
        });
      }
      next(err);
    }
  }
);

/**
 * POST /api/orders/:merchantOrderId/link-payment
 * Associates a GatewayPayment with an existing authenticated MerchantOrder,
 * inheriting tenantId and customerId strictly from the authoritative order record.
 */
router.post(
  "/:merchantOrderId/link-payment",
  requireRoles(ROLES.ADMIN, ROLES.PAYMENT_CONTROLLER),
  async (req, res, next) => {
    try {
      const tenantId = resolveWriteTenant(req, res);
      if (!tenantId) return;

      const parsed = linkPaymentBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: "INVALID_REQUEST_BODY",
          message: parsed.error.errors[0]?.message || "Invalid payment link payload.",
          details: parsed.error.errors
        });
      }

      const merchantOrderId = String(req.params.merchantOrderId || "").trim();
      const order = await MerchantOrder.findOne({ merchantOrderId, tenantId }).lean();
      if (!order) {
        return res.status(404).json({
          error: "ORDER_NOT_FOUND",
          message: "Order not found in authorized tenant."
        });
      }

      if (!order.customerId) {
        return res.status(409).json({
          error: "ORDER_MISSING_CUSTOMER_ID",
          message: "Order does not have a verified customerId; cannot link customer ownership."
        });
      }

      const { gatewayPaymentId, amountPaise, currency, status, method } = parsed.data;
      const existingPayment = await GatewayPayment.findOne({ gatewayPaymentId }).lean();

      if (existingPayment) {
        if (existingPayment.tenantId && existingPayment.tenantId !== tenantId) {
          return res.status(409).json({
            error: "PAYMENT_TENANT_CONFLICT",
            message: "Payment is already associated with a different tenant."
          });
        }
        if (existingPayment.customerId && existingPayment.customerId !== order.customerId) {
          return res.status(409).json({
            error: "PAYMENT_CUSTOMER_CONFLICT",
            message: "Payment is already associated with a different customer."
          });
        }
        if (existingPayment.merchantOrderId && existingPayment.merchantOrderId !== order.merchantOrderId) {
          return res.status(409).json({
            error: "PAYMENT_ORDER_CONFLICT",
            message: "Payment is already associated with a different order."
          });
        }

        const updated = await GatewayPayment.findOneAndUpdate(
          { gatewayPaymentId },
          {
            $set: {
              tenantId,
              customerId: order.customerId,
              merchantOrderId: order.merchantOrderId
            }
          },
          { new: true }
        ).lean();

        await createAuditEvent({
          actorType: req.user.identityType === "SERVICE" ? "SERVICE" : "HUMAN",
          actorId: req.user.sub || req.user.userId || "unknown",
          tenantId,
          action: "PAYMENT_LINKED_TO_ORDER",
          entityType: "GatewayPayment",
          entityId: gatewayPaymentId,
          metadata: {
            gatewayPaymentId,
            merchantOrderId: order.merchantOrderId,
            customerId: order.customerId
          }
        });

        return res.status(200).json({
          success: true,
          data: {
            gatewayPaymentId: updated.gatewayPaymentId,
            merchantOrderId: updated.merchantOrderId,
            tenantId: updated.tenantId,
            customerId: updated.customerId,
            amountPaise: updated.amountPaise,
            status: updated.status
          }
        });
      }

      const created = await GatewayPayment.create({
        gatewayPaymentId,
        tenantId,
        customerId: order.customerId,
        merchantOrderId: order.merchantOrderId,
        amountPaise,
        currency,
        status,
        method,
        source: "API"
      });

      await createAuditEvent({
        actorType: req.user.identityType === "SERVICE" ? "SERVICE" : "HUMAN",
        actorId: req.user.sub || req.user.userId || "unknown",
        tenantId,
        action: "PAYMENT_LINKED_TO_ORDER",
        entityType: "GatewayPayment",
        entityId: created.gatewayPaymentId,
        metadata: {
          gatewayPaymentId: created.gatewayPaymentId,
          merchantOrderId: order.merchantOrderId,
          customerId: order.customerId
        }
      });

      return res.status(201).json({
        success: true,
        data: {
          gatewayPaymentId: created.gatewayPaymentId,
          merchantOrderId: created.merchantOrderId,
          tenantId: created.tenantId,
          customerId: created.customerId,
          amountPaise: created.amountPaise,
          status: created.status
        }
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * GET /api/orders/:merchantOrderId
 * Strictly tenant-scoped; CUSTOMER can only access their own order (404 otherwise).
 */
router.get(
  "/:merchantOrderId",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR, ROLES.CUSTOMER, ROLES.PAYMENT_CONTROLLER),
  async (req, res, next) => {
    try {
      const merchantOrderId = String(req.params.merchantOrderId || "").trim();
      const query = { merchantOrderId };

      if (req.user.role === ROLES.CUSTOMER) {
        if (!req.user.tenantId || !req.user.customerId) {
          return res.status(403).json({
            error: "FORBIDDEN",
            message: "Valid customer identity required."
          });
        }
        query.tenantId = req.user.tenantId;
        query.customerId = req.user.customerId;
      } else if (req.user.role === ROLES.SHOP || req.user.role === ROLES.AUDITOR) {
        if (!req.user.tenantId && !(Array.isArray(req.user.scopes) && req.user.scopes.includes("GLOBAL_AUDIT"))) {
          return res.status(403).json({
            error: "FORBIDDEN",
            message: "Tenant context required."
          });
        }
        if (req.user.tenantId) {
          query.tenantId = req.user.tenantId;
        }
      } else if (req.user.tenantId) {
        query.tenantId = req.user.tenantId;
      }

      const order = await MerchantOrder.findOne(query).lean();
      if (!order) {
        return res.status(404).json({
          error: "ORDER_NOT_FOUND",
          message: "Order not found."
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          merchantOrderId: order.merchantOrderId,
          tenantId: order.tenantId,
          customerId: order.customerId,
          amountPaise: order.amountPaise,
          currency: order.currency,
          status: order.status,
          source: order.source
        }
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
