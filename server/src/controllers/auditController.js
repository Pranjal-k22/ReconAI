import { asyncHandler } from "../utils/asyncHandler.js";
import * as auditService from "../services/audit/auditService.js";
import { ROLES } from "../services/auth/tokenService.js";
import { AppError } from "../utils/AppError.js";

function resolveAuditTenantScope(req) {
  if (!req.user) {
    throw AppError.unauthorized("Authentication required");
  }

  const hasGlobalAudit =
    Array.isArray(req.user.scopes) && req.user.scopes.includes("GLOBAL_AUDIT");

  // Explicitly global ADMIN (tenantId === null)
  if (req.user.role === ROLES.ADMIN && !req.user.tenantId) {
    return req.tenantFilter || null;
  }

  // Tenant-scoped ADMIN: bound strictly to own tenant
  if (req.user.role === ROLES.ADMIN && req.user.tenantId) {
    return req.user.tenantId;
  }

  // AUDITOR with explicit GLOBAL_AUDIT scope (audited in requireTenantScope)
  if (req.user.role === ROLES.AUDITOR && hasGlobalAudit) {
    return req.tenantFilter || null;
  }

  // Scoped AUDITOR: strictly own tenant; never allow null or caller-supplied override
  if (!req.user.tenantId) {
    throw AppError.forbidden("Access denied: no tenant context bound to auditor identity");
  }
  return req.user.tenantId;
}

/**
 * GET /api/audit
 * Queries audit logs with filtering and pagination.
 */
export const queryAuditLogs = asyncHandler(async (req, res) => {
  const { runId, action, entityType, entityId, actorType, from, to, page, limit } = req.query;
  const scopedTenantId = resolveAuditTenantScope(req);

  const data = await auditService.queryAuditLogs({
    runId,
    action,
    entityType,
    entityId,
    actorType,
    from,
    to,
    page,
    limit,
    tenantId: scopedTenantId
  });

  res.status(200).json({
    success: true,
    data
  });
});

/**
 * GET /api/audit/:eventId
 * Retrieves a single audit log event by eventId.
 */
export const getAuditEvent = asyncHandler(async (req, res) => {
  const { eventId } = req.params;
  const scopedTenantId = resolveAuditTenantScope(req);
  const log = await auditService.getAuditEventById(eventId, scopedTenantId);

  res.status(200).json({
    success: true,
    data: log
  });
});
