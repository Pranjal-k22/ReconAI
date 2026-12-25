import express from "express";
import { authenticate, requireRoles, requireTenantScope } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import {
  getOverviewAnalytics,
  getVolumeAnalytics,
  getReconciliationAnalytics,
  getMismatchAnalytics,
  getFeeAnalytics,
  getSettlementAnalytics,
  getExceptionAnalytics,
  getAiDecisionAnalytics,
  getTransactionsExplorer
} from "../services/analytics/analyticsService.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const router = express.Router();

router.use(authenticate);
router.use(requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR));
router.use(requireTenantScope);

router.get(
  "/overview",
  asyncHandler(async (req, res) => {
    const data = await getOverviewAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to,
      batchId: req.query.batchId
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/volume",
  asyncHandler(async (req, res) => {
    const data = await getVolumeAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to,
      granularity: req.query.granularity,
      status: req.query.status,
      batchId: req.query.batchId,
      currency: req.query.currency
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/reconciliation",
  asyncHandler(async (req, res) => {
    const data = await getReconciliationAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/mismatches",
  asyncHandler(async (req, res) => {
    const data = await getMismatchAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/fees",
  asyncHandler(async (req, res) => {
    const data = await getFeeAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to,
      batchId: req.query.batchId
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/settlements",
  asyncHandler(async (req, res) => {
    const data = await getSettlementAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to,
      batchId: req.query.batchId
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/exceptions",
  asyncHandler(async (req, res) => {
    const data = await getExceptionAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to,
      asOf: req.query.asOf
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/ai-decisions",
  asyncHandler(async (req, res) => {
    const data = await getAiDecisionAnalytics({
      tenantId: req.tenantFilter || null,
      from: req.query.from,
      to: req.query.to
    });
    res.status(200).json({ success: true, data });
  })
);

router.get(
  "/transactions",
  asyncHandler(async (req, res) => {
    const data = await getTransactionsExplorer({
      tenantId: req.tenantFilter || null,
      search: req.query.search,
      status: req.query.status,
      method: req.query.method,
      batchId: req.query.batchId,
      from: req.query.from,
      to: req.query.to,
      page: req.query.page,
      limit: req.query.limit
    });
    res.status(200).json({ success: true, data });
  })
);

export default router;
