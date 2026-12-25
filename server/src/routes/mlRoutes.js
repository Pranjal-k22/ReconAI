import express from "express";
import { z } from "zod";
import { authenticate, requireRoles, requireTenantScope } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import {
  getMlConfigStatus,
  getMlAnomalySummaryAndList,
  scoreTransactionsWithMl
} from "../services/ml/mlAnomalyService.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const router = express.Router();

const scoreBodySchema = z
  .object({
    gatewayPaymentIds: z.array(z.string().trim().min(1).max(128)).max(200).optional()
  })
  .strict();

router.use(authenticate);
router.use(requireTenantScope);

router.get(
  "/status",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (_req, res) => {
    res.status(200).json({ success: true, data: getMlConfigStatus() });
  })
);

router.get(
  "/anomalies",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (req, res) => {
    const data = await getMlAnomalySummaryAndList({
      tenantId: req.tenantFilter || null,
      riskCategory: req.query.riskCategory,
      page: req.query.page,
      limit: req.query.limit
    });
    res.status(200).json({ success: true, data });
  })
);

router.post(
  "/score",
  requireRoles(ROLES.ADMIN),
  asyncHandler(async (req, res) => {
    const parsed = scoreBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw AppError.badRequest("Invalid ML score request payload", parsed.error.errors);
    }
    const tenantId = req.user.tenantId || req.tenantFilter;
    if (!tenantId) {
      throw AppError.badRequest("Explicit tenant context is required for ML scoring");
    }
    const result = await scoreTransactionsWithMl({
      tenantId,
      gatewayPaymentIds: parsed.data.gatewayPaymentIds || [],
      actorId: req.user.sub || req.user.userId
    });
    res.status(200).json({ success: true, data: result });
  })
);

export default router;
