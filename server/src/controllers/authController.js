import mongoose from "mongoose";
import { signUserToken, signServiceToken, revokeToken, ROLES } from "../services/auth/tokenService.js";
import { authenticateUserCredentials } from "../services/auth/accountService.js";
import { authenticateServiceCredential } from "../services/auth/serviceRegistry.js";
import {
  generateTotpSecret,
  encryptTotpSecret,
  decryptTotpSecret,
  verifyTotpCode,
  buildOtpAuthUri,
  generateRecoveryCodes,
  hashRecoveryCode
} from "../services/auth/totpService.js";
import { tryAtomicIncrementBucket } from "../services/ai/investigationCostGuard.js";
import { InvestigationRateLimit } from "../models/InvestigationRateLimit.js";
import { UserAccount } from "../models/UserAccount.js";
import { AppError } from "../utils/AppError.js";
import { createAuditEvent } from "../services/audit/auditService.js";

/**
 * ReconAI 2.0 - Auth Controller
 *
 * Enforces verifiable credential provenance for human users,
 * RFC 6238 TOTP 2FA for ADMIN accounts (when enrolled or enforced via env),
 * and fixed, immutable server-side identity bindings for machine services.
 */

const ALLOWED_SERVICE_TOKEN_EXPIRIES = new Set(["5m", "15m", "30m", "1h"]);
const TWO_FACTOR_MAX_FAILURES_PER_WINDOW = 5;
const TWO_FACTOR_WINDOW_MS = 15 * 60 * 1000;

async function consumeTwoFactorAttemptSlot({ userId, tenantId }) {
  const bucket = Math.floor(Date.now() / TWO_FACTOR_WINDOW_MS);
  const expiresAt = new Date((bucket + 2) * TWO_FACTOR_WINDOW_MS);
  return tryAtomicIncrementBucket({
    key: `2fa_fail:${userId}:${bucket}`,
    scope: "ADMIN_2FA_VERIFY",
    adminId: userId,
    tenantId: tenantId || "GLOBAL",
    limit: TWO_FACTOR_MAX_FAILURES_PER_WINDOW,
    expiresAt
  });
}

async function isTwoFactorRateLimited(userId) {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) return false;
  const bucket = Math.floor(Date.now() / TWO_FACTOR_WINDOW_MS);
  const key = `2fa_fail:${userId}:${bucket}`;
  const doc = await InvestigationRateLimit.findOne({ key }).lean();
  return Boolean(doc && doc.count >= TWO_FACTOR_MAX_FAILURES_PER_WINDOW);
}

export async function login(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { identifier, userId, email, password, totpCode, recoveryCode } = body;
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

    let effectiveAuthVersion = verifiedAccount.authVersion || 1;
    let effectiveScopes = verifiedAccount.scopes || [];

    // Enforce RFC 6238 TOTP 2FA if enabled on the account (in Mongo-backed mode)
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const accountDoc = await UserAccount.findOne({ userId: verifiedAccount.userId });
      if (accountDoc?.twoFactor?.enabled) {
        if (await isTwoFactorRateLimited(verifiedAccount.userId)) {
          throw new AppError(
            "Too many failed two-factor attempts. Please try again later.",
            429,
            "TWO_FACTOR_RATE_LIMITED"
          );
        }

        if (!totpCode && !recoveryCode) {
          return res.status(401).json({
            success: false,
            error: {
              code: "TWO_FACTOR_REQUIRED",
              message: "Two-factor authentication code or recovery code is required."
            },
            requires2FA: true
          });
        }

        let secondFactorVerified = false;
        let usedRecovery = false;

        if (recoveryCode) {
          const hashed = hashRecoveryCode(recoveryCode);
          const consumed = await UserAccount.findOneAndUpdate(
            {
              userId: verifiedAccount.userId,
              "twoFactor.enabled": true,
              "twoFactor.recoveryCodeHashes": hashed
            },
            {
              $pull: { "twoFactor.recoveryCodeHashes": hashed },
              $inc: { authVersion: 1 }
            },
            { new: true }
          );
          if (consumed) {
            secondFactorVerified = true;
            usedRecovery = true;
            effectiveAuthVersion = consumed.authVersion;
            await createAuditEvent({
              actorType: "HUMAN",
              actorId: verifiedAccount.userId,
              tenantId: verifiedAccount.tenantId || null,
              action: "ADMIN_2FA_RECOVERY_USED",
              entityType: "UserAccount",
              entityId: verifiedAccount.userId,
              metadata: {
                remainingRecoveryCodes: consumed.twoFactor.recoveryCodeHashes.length,
                sessionInvalidated: true
              }
            }).catch(() => {});
          }
        } else if (totpCode) {
          const secretBase32 = decryptTotpSecret(accountDoc.twoFactor.secretEnc);
          const check = verifyTotpCode({
            secretBase32,
            code: totpCode,
            lastUsedStep: accountDoc.twoFactor.lastUsedStep
          });

          if (check.valid) {
            // Atomic replay protection: only advance if lastUsedStep < matchedStep
            const updated = await UserAccount.findOneAndUpdate(
              {
                userId: verifiedAccount.userId,
                $or: [
                  { "twoFactor.lastUsedStep": null },
                  { "twoFactor.lastUsedStep": { $lt: check.matchedStep } }
                ]
              },
              { $set: { "twoFactor.lastUsedStep": check.matchedStep } },
              { new: true }
            );
            if (updated) {
              secondFactorVerified = true;
              await createAuditEvent({
                actorType: "HUMAN",
                actorId: verifiedAccount.userId,
                tenantId: verifiedAccount.tenantId || null,
                action: "ADMIN_2FA_VERIFIED",
                entityType: "UserAccount",
                entityId: verifiedAccount.userId,
                metadata: { step: check.matchedStep }
              }).catch(() => {});
            }
          }
        }

        if (!secondFactorVerified) {
          const slotAllowed = await consumeTwoFactorAttemptSlot({
            userId: verifiedAccount.userId,
            tenantId: verifiedAccount.tenantId
          });
          await createAuditEvent({
            actorType: "SYSTEM",
            actorId: "auth-gateway",
            tenantId: verifiedAccount.tenantId || null,
            action: "ADMIN_2FA_FAILED",
            entityType: "UserAccount",
            entityId: verifiedAccount.userId,
            metadata: { usedRecovery: Boolean(recoveryCode), ip: req.ip }
          }).catch(() => {});

          if (!slotAllowed) {
            throw new AppError(
              "Too many failed two-factor attempts. Please try again later.",
              429,
              "TWO_FACTOR_RATE_LIMITED"
            );
          }
          throw new AppError(
            "Invalid or already-used two-factor authentication code.",
            401,
            "TWO_FACTOR_INVALID"
          );
        }

        if (usedRecovery) {
          // Recovery login succeeded; old sessions already invalidated via authVersion increment
        }
      } else if (
        process.env.ADMIN_REQUIRE_2FA === "true" &&
        verifiedAccount.role === ROLES.ADMIN
      ) {
        effectiveScopes = ["2FA_ENROLL_ONLY"];
      }
    }

    // Token claims are derived strictly from the verified account store—never untrusted body claims
    const token = signUserToken({
      userId: verifiedAccount.userId,
      role: verifiedAccount.role,
      tenantId: verifiedAccount.tenantId,
      customerId: verifiedAccount.customerId,
      scopes: effectiveScopes,
      authVersion: effectiveAuthVersion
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
        customerId: verifiedAccount.customerId,
        twoFactorEnrollmentRequired: effectiveScopes.includes("2FA_ENROLL_ONLY")
      }
    }).catch(() => {});

    res.status(200).json({
      success: true,
      data: {
        token,
        ...(effectiveScopes.includes("2FA_ENROLL_ONLY")
          ? { twoFactorEnrollmentRequired: true }
          : {}),
        user: {
          userId: verifiedAccount.userId,
          email: verifiedAccount.email,
          role: verifiedAccount.role,
          tenantId: verifiedAccount.tenantId,
          customerId: verifiedAccount.customerId,
          scopes: effectiveScopes
        }
      }
    });
  } catch (err) {
    next(err);
  }
}

export async function enrollTwoFactor(req, res, next) {
  try {
    if (req.user?.role !== ROLES.ADMIN) {
      throw AppError.forbidden("Two-factor enrollment is restricted to ADMIN accounts");
    }

    const account = await UserAccount.findOne({ userId: req.user.sub });
    if (!account) {
      throw AppError.notFound("Account not found");
    }
    if (account.twoFactor?.enabled) {
      throw AppError.conflict("Two-factor authentication is already enabled on this account");
    }

    const secretBase32 = generateTotpSecret();
    const pendingSecretEnc = encryptTotpSecret(secretBase32);

    account.twoFactor = {
      ...(account.twoFactor?.toObject ? account.twoFactor.toObject() : account.twoFactor),
      enabled: false,
      pendingSecretEnc
    };
    await account.save();

    return res.status(200).json({
      success: true,
      data: {
        secret: secretBase32,
        otpAuthUri: buildOtpAuthUri({
          secretBase32,
          email: account.email
        })
      }
    });
  } catch (err) {
    next(err);
  }
}

export async function verifyTwoFactorEnrollment(req, res, next) {
  try {
    if (req.user?.role !== ROLES.ADMIN) {
      throw AppError.forbidden("Two-factor enrollment verification is restricted to ADMIN accounts");
    }

    const { totpCode } = req.body && typeof req.body === "object" ? req.body : {};
    if (!totpCode) {
      throw AppError.badRequest("totpCode is required");
    }

    const account = await UserAccount.findOne({ userId: req.user.sub });
    if (!account) {
      throw AppError.notFound("Account not found");
    }
    if (!account.twoFactor?.pendingSecretEnc) {
      throw AppError.badRequest("No pending two-factor enrollment found. Call /api/auth/2fa/enroll first.");
    }

    const secretBase32 = decryptTotpSecret(account.twoFactor.pendingSecretEnc);
    const check = verifyTotpCode({ secretBase32, code: totpCode, lastUsedStep: null });
    if (!check.valid) {
      await createAuditEvent({
        actorType: "SYSTEM",
        actorId: "auth-gateway",
        tenantId: account.tenantId || null,
        action: "ADMIN_2FA_FAILED",
        entityType: "UserAccount",
        entityId: account.userId,
        metadata: { phase: "ENROLLMENT_VERIFY" }
      }).catch(() => {});
      throw new AppError("Invalid verification code", 401, "TWO_FACTOR_INVALID");
    }

    const { codes, hashes } = generateRecoveryCodes();

    account.twoFactor = {
      enabled: true,
      secretEnc: account.twoFactor.pendingSecretEnc,
      pendingSecretEnc: null,
      lastUsedStep: check.matchedStep,
      recoveryCodeHashes: hashes,
      enrolledAt: new Date()
    };
    await account.save();

    await createAuditEvent({
      actorType: "HUMAN",
      actorId: account.userId,
      tenantId: account.tenantId || null,
      action: "ADMIN_2FA_ENROLLED",
      entityType: "UserAccount",
      entityId: account.userId,
      metadata: { recoveryCodesIssued: codes.length }
    });

    return res.status(200).json({
      success: true,
      data: {
        enabled: true,
        recoveryCodes: codes
      }
    });
  } catch (err) {
    next(err);
  }
}

export async function disableTwoFactor(req, res, next) {
  try {
    if (req.user?.role !== ROLES.ADMIN) {
      throw AppError.forbidden("Two-factor disable is restricted to ADMIN accounts");
    }

    const { totpCode, recoveryCode } = req.body && typeof req.body === "object" ? req.body : {};
    if (!totpCode && !recoveryCode) {
      throw AppError.badRequest("totpCode or recoveryCode is required to disable two-factor authentication");
    }

    const account = await UserAccount.findOne({ userId: req.user.sub });
    if (!account || !account.twoFactor?.enabled) {
      throw AppError.badRequest("Two-factor authentication is not currently enabled");
    }

    let verified = false;
    if (recoveryCode) {
      const hashed = hashRecoveryCode(recoveryCode);
      verified = Array.isArray(account.twoFactor.recoveryCodeHashes) &&
        account.twoFactor.recoveryCodeHashes.includes(hashed);
    } else if (totpCode) {
      const secretBase32 = decryptTotpSecret(account.twoFactor.secretEnc);
      const check = verifyTotpCode({
        secretBase32,
        code: totpCode,
        lastUsedStep: account.twoFactor.lastUsedStep
      });
      verified = check.valid;
    }

    if (!verified) {
      await createAuditEvent({
        actorType: "SYSTEM",
        actorId: "auth-gateway",
        tenantId: account.tenantId || null,
        action: "ADMIN_2FA_FAILED",
        entityType: "UserAccount",
        entityId: account.userId,
        metadata: { phase: "DISABLE" }
      }).catch(() => {});
      throw new AppError("Invalid two-factor authentication code", 401, "TWO_FACTOR_INVALID");
    }

    account.twoFactor = {
      enabled: false,
      secretEnc: null,
      pendingSecretEnc: null,
      lastUsedStep: null,
      recoveryCodeHashes: [],
      enrolledAt: null
    };
    account.authVersion = (account.authVersion || 1) + 1;
    await account.save();

    await createAuditEvent({
      actorType: "HUMAN",
      actorId: account.userId,
      tenantId: account.tenantId || null,
      action: "ADMIN_2FA_DISABLED",
      entityType: "UserAccount",
      entityId: account.userId,
      metadata: { sessionInvalidated: true, newAuthVersion: account.authVersion }
    });

    return res.status(200).json({
      success: true,
      data: {
        enabled: false,
        sessionsInvalidated: true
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
