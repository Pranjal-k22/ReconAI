import { Router } from "express";
import { requireRoles } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import {
  listExceptions,
  getSummary,
  getException,
  applyDecision,
  investigateException
} from "../controllers/exceptionController.js";

const router = Router();

router.get("/summary", getSummary);
router.get("/", listExceptions);
router.get("/:exceptionId", getException);
router.patch("/:exceptionId/decision", requireRoles(ROLES.ADMIN), applyDecision);
router.post("/:exceptionId/investigate", requireRoles(ROLES.ADMIN), investigateException);

export default router;
