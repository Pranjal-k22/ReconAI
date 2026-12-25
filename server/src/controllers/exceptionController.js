import { asyncHandler } from "../utils/asyncHandler.js";
import { humanDecisionSchema, investigateRequestSchema } from "../validators/exceptionValidators.js";
import * as exceptionService from "../services/exceptions/exceptionService.js";
import * as humanReviewService from "../services/exceptions/humanReviewService.js";
import * as exceptionInvestigator from "../services/ai/exceptionInvestigator.js";
import { reserveInvestigationCostSlot } from "../services/ai/investigationCostGuard.js";

function resolveScope(req) {
  return req.tenantFilter || null;
}

/**
 * GET /api/exceptions
 * Lists ExceptionCase records with filtering and pagination.
 */
export const listExceptions = asyncHandler(async (req, res) => {
  const { status, type, severity, runId, merchantOrderId, page, limit } = req.query;

  const data = await exceptionService.listExceptions({
    status,
    type,
    severity,
    runId,
    merchantOrderId,
    page,
    limit,
    tenantId: resolveScope(req)
  });

  res.status(200).json({
    success: true,
    data
  });
});

/**
 * GET /api/exceptions/summary
 * Retrieves aggregate summary metrics for exceptions within caller's scope.
 */
export const getSummary = asyncHandler(async (req, res) => {
  const summary = await exceptionService.getExceptionsSummary(resolveScope(req));

  res.status(200).json({
    success: true,
    data: summary
  });
});

/**
 * GET /api/exceptions/:exceptionId
 * Retrieves a single ExceptionCase with its associated ReconciliationResult.
 */
export const getException = asyncHandler(async (req, res) => {
  const { exceptionId } = req.params;
  const exc = await exceptionService.getExceptionById(exceptionId, resolveScope(req));

  res.status(200).json({
    success: true,
    data: exc
  });
});

/**
 * PATCH /api/exceptions/:exceptionId/decision
 * Applies a human review decision to an exception.
 * Actor identity is ALWAYS derived from the verified token principal.
 */
export const applyDecision = asyncHandler(async (req, res) => {
  const { exceptionId } = req.params;
  const validated = humanDecisionSchema.parse(req.body);
  const actorId = req.user?.sub || req.user?.userId || "unknown-admin";

  const result = await humanReviewService.applyHumanDecision({
    exceptionId,
    tenantId: resolveScope(req),
    decision: validated.decision,
    resolutionNotes: validated.resolutionNotes,
    actorId
  });

  res.status(200).json({
    success: true,
    data: result
  });
});

/**
 * POST /api/exceptions/:exceptionId/investigate
 * Triggers AI (or deterministic fallback) investigation for an exception.
 * ADMIN-only, guarded by persistent InvestigationCostGuard.
 * Actor identity is ALWAYS derived from the verified token principal.
 */
export const investigateException = asyncHandler(async (req, res) => {
  const { exceptionId } = req.params;
  investigateRequestSchema.parse(req.body || {});
  const actorId = req.user?.sub || req.user?.userId || "unknown-admin";
  const scopedTenantId = resolveScope(req);

  // Validate ownership before consuming cost-guard slot
  const exc = await exceptionService.getExceptionById(exceptionId, scopedTenantId);

  await reserveInvestigationCostSlot({
    adminId: actorId,
    tenantId: exc?.tenantId || scopedTenantId || "GLOBAL"
  });

  const result = await exceptionInvestigator.investigateException({
    exceptionId,
    actorId
  });

  res.status(200).json({
    success: true,
    data: result
  });
});
