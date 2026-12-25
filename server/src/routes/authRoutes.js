import express from "express";
import {
  login,
  issueServiceToken,
  getCurrentUser,
  logout,
  enrollTwoFactor,
  verifyTwoFactorEnrollment,
  disableTwoFactor
} from "../controllers/authController.js";
import { authenticate } from "../middleware/authMiddleware.js";

const router = express.Router();

// Public auth endpoints
router.post("/login", login);
router.post("/service-token", issueServiceToken);

// Protected endpoints
router.get("/me", authenticate, getCurrentUser);
router.post("/logout", authenticate, logout);

// Admin-only RFC 6238 TOTP Two-Factor Authentication endpoints
router.post("/2fa/enroll", authenticate, enrollTwoFactor);
router.post("/2fa/verify-enrollment", authenticate, verifyTwoFactorEnrollment);
router.post("/2fa/disable", authenticate, disableTwoFactor);

export default router;
