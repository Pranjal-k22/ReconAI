import express from "express";
import { z } from "zod";
import { authenticate, requireRoles, requireTenantScope } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import {
  checkOrchestratorGate,
  getOrchestratorMetrics,
  isOrchestratorKillSwitchActive,
  setOrchestratorKillSwitch
} from "../services/orchestration/orchestratorGate.js";
import { createAuditEvent } from "../services/audit/auditService.js";
import { AppError } from "../utils/AppError.js";

const router = express.Router();

const killSwitchBodySchema = z
  .object({
    active: z.boolean({ required_error: "active must be a JSON boolean", invalid_type_error: "active must be a JSON boolean" }),
    reason: z.string().trim().max(500).optional()
  })
  .strict();

router.use(authenticate);

/**
 * GET /api/orchestration/status
 * Retrieves current orchestrator enablement gate, kill switch state, and operational metrics.
 */
router.get(
  "/status",
  requireRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.PAYMENT_CONTROLLER),
  async (req, res, next) => {
    try {
      const gate = await checkOrchestratorGate();
      const metrics = getOrchestratorMetrics();
      const killSwitch = await isOrchestratorKillSwitchActive();

      res.status(200).json({
        success: true,
        data: {
          gate,
          killSwitchActive: killSwitch,
          metrics
        }
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /api/orchestration/kill-switch
 * Toggles or engages operator kill switch to pause future task execution immediately.
 */
router.post(
  "/kill-switch",
  requireRoles(ROLES.ADMIN),
  async (req, res, next) => {
    try {
      const parsed = killSwitchBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw AppError.badRequest(
          parsed.error.errors[0]?.message || "Invalid kill-switch payload: 'active' must be a strict boolean",
          parsed.error.errors
        );
      }
      const { active: killSwitchEngaged, reason } = parsed.data;
      const actorId = req.user.sub || req.user.userId || "admin";

      await createAuditEvent({
        actorType: "HUMAN",
        actorId,
        action: killSwitchEngaged ? "ORCHESTRATOR_KILL_SWITCH_ENGAGED" : "ORCHESTRATOR_KILL_SWITCH_DISENGAGED",
        tenantId: req.user.tenantId || null,
        entityType: "OrchestratorGate",
        entityId: "kill-switch",
        reason: reason || null,
        metadata: {
          engaged: killSwitchEngaged,
          timestamp: new Date().toISOString()
        }
      });

      await setOrchestratorKillSwitch(killSwitchEngaged, {
        updatedBy: actorId,
        reason
      });

      res.status(200).json({
        success: true,
        data: {
          killSwitchActive: killSwitchEngaged,
          message: killSwitchEngaged
            ? "Operator kill switch engaged. Background task claiming halted."
            : "Operator kill switch disengaged. Background task claiming restored."
        }
      });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
