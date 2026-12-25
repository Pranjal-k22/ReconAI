import { signUserToken, signServiceToken, revokeToken, ROLES } from "../services/auth/tokenService.js";
import { authenticateUserCredentials } from "../services/auth/accountService.js";
import { authenticateServiceCredential } from "../services/auth/serviceRegistry.js";
import { getEnv } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { createAuditEvent } from "../services/audit/auditService.js";

/**
 * ReconAI 2.0 - Auth Controller
 *
 * Enforces verifiable credential provenance for human users
 * and fixed, immutable server-side identity bindings for machine services.
 */

const ALLOWED_SERVICE_TOKEN_EXPIRIES = new Set(["5m", "15m", "30m", "1h"]);

export async function login(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { identifier, userId, email, password } = body;
    const userIdentifier = identifier || userId || email;

    // Role cannot be a machine service role via user login
    if (body.role && [ROLES.CUSTOMER_AI, ROLES.SHOP_AI, ROLES.PAYMENT_CONTROLLER].includes(body.role)) {
      throw AppError.badRequest(`Service role '${body.role}' cannot authenticate via user login endpoint`);
    }

    if (!userIdentifier || !password) {
      throw AppError.badRequest("Account identifier and password are required");
    }

    // Authenticate credentials against verified account store (scrypt hash + timingSafeEqual)
    const verifiedAccount = await authenticateUserCredentials({
      identifier: userIdentifier,
      password
    });

    if (!verifiedAccount) {
      // Record failed authentication alert without leaking whether user exists
      createAuditEvent({
        actorType: "SYSTEM",
        actorId: "auth-gateway",
        action: "AUTH_LOGIN_FAILED",
        entityType: "UserAccount",
        entityId: "unknown",
        metadata: { identifier: userIdentifier, ip: req.ip }
      }).catch(() => {});

      throw AppError.unauthorized("Invalid credentials");
    }

    // Token claims are derived strictly from the verified account store—never untrusted body claims
    const token = signUserToken({
      userId: verifiedAccount.userId,
      role: verifiedAccount.role,
      tenantId: verifiedAccount.tenantId,
      customerId: verifiedAccount.customerId,
      scopes: verifiedAccount.scopes,
      authVersion: verifiedAccount.authVersion || 1
    });

    createAuditEvent({
      actorType: "HUMAN",
      actorId: verifiedAccount.userId,
      tenantId: verifiedAccount.tenantId || null,
      action: "AUTH_LOGIN_SUCCESS",
      entityType: "UserSession",
      entityId: verifiedAccount.userId,
      metadata: {
        role: verifiedAccount.role,
        tenantId: verifiedAccount.tenantId,
        customerId: verifiedAccount.customerId
      }
    }).catch(() => {});

    res.status(200).json({
      success: true,
      data: {
        token,
        user: {
          userId: verifiedAccount.userId,
          email: verifiedAccount.email,
          role: verifiedAccount.role,
          tenantId: verifiedAccount.tenantId,
          customerId: verifiedAccount.customerId,
          scopes: verifiedAccount.scopes
        }
      }
    });
  } catch (err) {
    next(err);
  }
}

export async function issueServiceToken(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const serviceId = req.headers["x-service-id"] || body.serviceId;
    const clientSecret = req.headers["x-service-secret"] || body.clientSecret || body.serviceSecret;

    if (!serviceId || !clientSecret) {
      throw AppError.unauthorized("serviceId and service secret are required");
    }

    // Strict allowlist for service token lifetime (never accept arbitrary caller expiry)
    const requestedExpiry = body.expiresIn !== undefined ? String(body.expiresIn).trim() : "15m";
    if (!ALLOWED_SERVICE_TOKEN_EXPIRIES.has(requestedExpiry)) {
      throw AppError.badRequest(
        `Invalid expiresIn '${requestedExpiry}'. Allowed service token lifetimes: ${[...ALLOWED_SERVICE_TOKEN_EXPIRIES].join(", ")}`
      );
    }

    // Verify machine credential against server-side service identity registry (timingSafeEqual)
    const serviceProfile = await authenticateServiceCredential({
      serviceId,
      clientSecret
    });

    if (!serviceProfile) {
      createAuditEvent({
        actorType: "SYSTEM",
        actorId: "service-gateway",
        action: "AUTH_LOGIN_FAILED",
        entityType: "ServicePrincipalSession",
        entityId: serviceId,
        metadata: { serviceId, ip: req.ip, reason: "INVALID_SERVICE_CREDENTIAL" }
      }).catch(() => {});

      throw AppError.unauthorized("Invalid service credentials");
    }

    // Reject callers attempting to request arbitrary roles or cross-tenant scopes
    if (body.role && body.role !== serviceProfile.role) {
      throw AppError.forbidden("Cross-service role elevation prohibited");
    }
    if (body.tenantId && body.tenantId !== serviceProfile.tenantId) {
      throw AppError.forbidden("Cross-tenant service scope injection prohibited");
    }

    // Claims are derived strictly from the fixed server-side service profile
    const token = signServiceToken({
      serviceId: serviceProfile.serviceId,
      role: serviceProfile.role,
      tenantId: serviceProfile.tenantId,
      customerId: serviceProfile.customerId,
      scopes: serviceProfile.scopes,
      credentialVersion: serviceProfile.credentialVersion || 1,
      expiresIn: requestedExpiry
    });

    createAuditEvent({
      actorType: "SERVICE",
      actorId: serviceProfile.serviceId,
      tenantId: serviceProfile.tenantId || null,
      action: "AUTH_LOGIN_SUCCESS",
      entityType: "ServicePrincipalSession",
      entityId: serviceProfile.serviceId,
      metadata: {
        role: serviceProfile.role,
        tenantId: serviceProfile.tenantId,
        customerId: serviceProfile.customerId,
        expiresIn: requestedExpiry
      }
    }).catch(() => {});

    res.status(200).json({
      success: true,
      data: {
        token,
        service: {
          serviceId: serviceProfile.serviceId,
          role: serviceProfile.role,
          tenantId: serviceProfile.tenantId,
          customerId: serviceProfile.customerId,
          scopes: serviceProfile.scopes,
          credentialVersion: serviceProfile.credentialVersion || 1
        }
      }
    });
  } catch (err) {
    next(err);
  }
}

export function getCurrentUser(req, res) {
  res.status(200).json({
    success: true,
    data: {
      user: req.user
    }
  });
}

export function logout(req, res) {
  if (req.user && req.user.jti) {
    revokeToken(req.user.jti);

    createAuditEvent({
      actorType: req.user.identityType || "HUMAN",
      actorId: req.user.sub,
      tenantId: req.user.tenantId || null,
      action: "TOKEN_REVOKED",
      entityType: "UserSession",
      entityId: req.user.jti,
      metadata: { role: req.user.role }
    }).catch(() => {});
  }
  res.status(200).json({
    success: true,
    data: {
      message: "Session logged out and token revoked successfully"
    }
  });
}
