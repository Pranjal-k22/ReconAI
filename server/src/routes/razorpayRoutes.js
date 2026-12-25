import { Router } from "express";
import { requireRoles } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import { syncPayments, syncSettlements } from "../controllers/razorpayController.js";

const router = Router();

router.post("/sync/payments", requireRoles(ROLES.ADMIN), syncPayments);
router.post("/sync/settlements", requireRoles(ROLES.ADMIN), syncSettlements);

export default router;
