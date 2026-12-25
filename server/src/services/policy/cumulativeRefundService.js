import crypto from "crypto";
import { ProviderOperation } from "../../models/ProviderOperation.js";
import { RefundReservation } from "../../models/RefundReservation.js";
import { RefundQuotaLock } from "../../models/RefundQuotaLock.js";
import { AppError } from "../../utils/AppError.js";
import { isNonNegativeSafeInteger } from "../../models/helpers/validators.js";

/**
 * ReconAI 2.0 - Rolling 24-Hour UTC Cumulative Refund Aggregation Service
 *
 * Computes the tenant-scoped total of qualifying refund amounts in integer paise
 * over a rolling 24-hour UTC window [asOf - 24h, asOf].
 *
 * Guarantees:
 * - Strictly tenant-scoped (never accepts quarantine sentinel).
 * - Deduplicates by idempotencyKey across RefundReservation and ProviderOperation
 *   so an operation with a reservation is NEVER double-counted.
 * - Counts non-failed operations (REQUESTED, OUTCOME_UNKNOWN, VERIFIED_SUCCEEDED, SAFE_HOLD)
 *   and active/converted reservations (RESERVED, CONVERTED).
 * - Excludes RELEASED reservations and VERIFIED_FAILED operations.
 * - Fails closed (HTTP 503 AppError) if amounts are missing/invalid/conflicting,
 *   if totals overflow Number.MAX_SAFE_INTEGER, or if MongoDB is unavailable.
 */

export const ROLLING_WINDOW_HOURS = 24;
export const ROLLING_WINDOW_MS = ROLLING_WINDOW_HOURS * 60 * 60 * 1000;

export const QUALIFYING_OPERATION_STATUSES = Object.freeze([
  "REQUESTED",
  "OUTCOME_UNKNOWN",
  "VERIFIED_SUCCEEDED",
  "SAFE_HOLD"
]);

export const QUALIFYING_RESERVATION_STATUSES = Object.freeze([
  "RESERVED",
  "CONVERTED"
]);

const QUARANTINE_SENTINEL = "unassigned_provider_quarantine";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeAsOf(asOf) {
  if (asOf === undefined || asOf === null) {
    return new Date();
  }
  const date = asOf instanceof Date ? new Date(asOf.getTime()) : new Date(asOf);
  if (Number.isNaN(date.getTime())) {
    throw new AppError(
      "Invalid asOf timestamp for cumulative refund aggregation",
      503,
      "CUMULATIVE_REFUND_DATA_INVALID"
    );
  }
  return date;
}

function assertValidAmountPaise(value, sourceLabel) {
  if (typeof value !== "number" || !isNonNegativeSafeInteger(value)) {
    throw new AppError(
      `Invalid refund amountPaise in ${sourceLabel}; failing closed`,
      503,
      "CUMULATIVE_REFUND_DATA_INVALID"
    );
  }
}

/**
 * Computes tenant-scoped rolling 24-hour UTC cumulative refund total in integer paise.
 *
 * @param {Object} params
 * @param {string} params.tenantId
 * @param {Date|number|string} [params.asOf]
 * @param {string|null} [params.excludeIdempotencyKey]
 * @returns {Promise<{
 *   tenantId: string,
 *   windowStart: string,
 *   windowEnd: string,
 *   windowHours: number,
 *   totalPaise: number,
 *   qualifyingCount: number,
 *   sources: { operations: number, reservations: number }
 * }>}
 */
export async function computeCumulativeDailyRefundPaise({
  tenantId,
  asOf = new Date(),
  excludeIdempotencyKey = null
}) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw AppError.badRequest("tenantId is required for cumulative refund calculation");
  }

  const cleanTenant = tenantId.trim();
  if (cleanTenant === QUARANTINE_SENTINEL) {
    throw new AppError(
      "Cumulative refund calculation is forbidden for quarantine sentinel tenant",
      403,
      "QUARANTINE_TENANT_FORBIDDEN"
    );
  }

  const windowEnd = normalizeAsOf(asOf);
  const windowStart = new Date(windowEnd.getTime() - ROLLING_WINDOW_MS);
  const cleanExcludeKey =
    excludeIdempotencyKey && typeof excludeIdempotencyKey === "string" && excludeIdempotencyKey.trim()
      ? excludeIdempotencyKey.trim()
      : null;

  let operations;
  let reservations;

  try {
    [operations, reservations] = await Promise.all([
      ProviderOperation.find({
        tenantId: cleanTenant,
        operationType: "REFUND",
        operationStatus: { $in: QUALIFYING_OPERATION_STATUSES },
        $or: [
          { requestedAt: { $gte: windowStart, $lte: windowEnd } },
          { requestedAt: null, createdAt: { $gte: windowStart, $lte: windowEnd } }
        ]
      })
        .select({ idempotencyKey: 1, amountPaise: 1, operationStatus: 1, requestedAt: 1, createdAt: 1 })
        .lean(),
      RefundReservation.find({
        tenantId: cleanTenant,
        status: { $in: QUALIFYING_RESERVATION_STATUSES },
        createdAt: { $gte: windowStart, $lte: windowEnd }
      })
        .select({ idempotencyKey: 1, amountPaise: 1, status: 1, createdAt: 1 })
        .lean()
    ]);
  } catch (err) {
    throw new AppError(
      `Failed to compute cumulative 24h refund total: ${err.message}`,
      503,
      "CUMULATIVE_REFUND_CHECK_UNAVAILABLE"
    );
  }

  const amountByIdempotencyKey = new Map();
  let opCount = 0;
  let resCount = 0;

  for (const op of operations || []) {
    const key = op?.idempotencyKey ? String(op.idempotencyKey).trim() : null;
    if (!key) {
      throw new AppError(
        "Qualifying ProviderOperation missing idempotencyKey; failing closed",
        503,
        "CUMULATIVE_REFUND_DATA_INVALID"
      );
    }
    if (cleanExcludeKey && key === cleanExcludeKey) {
      continue;
    }
    assertValidAmountPaise(op.amountPaise, `ProviderOperation(${key})`);
    if (amountByIdempotencyKey.has(key) && amountByIdempotencyKey.get(key) !== op.amountPaise) {
      throw new AppError(
        `Conflicting refund amount for idempotencyKey '${key}'; failing closed`,
        503,
        "CUMULATIVE_REFUND_DATA_INVALID"
      );
    }
    amountByIdempotencyKey.set(key, op.amountPaise);
    opCount += 1;
  }

  for (const res of reservations || []) {
    const key = res?.idempotencyKey ? String(res.idempotencyKey).trim() : null;
    if (!key) {
      throw new AppError(
        "Qualifying RefundReservation missing idempotencyKey; failing closed",
        503,
        "CUMULATIVE_REFUND_DATA_INVALID"
      );
    }
    if (cleanExcludeKey && key === cleanExcludeKey) {
      continue;
    }
    assertValidAmountPaise(res.amountPaise, `RefundReservation(${key})`);
    if (amountByIdempotencyKey.has(key) && amountByIdempotencyKey.get(key) !== res.amountPaise) {
      throw new AppError(
        `Conflicting refund amount between operation and reservation for idempotencyKey '${key}'; failing closed`,
        503,
        "CUMULATIVE_REFUND_DATA_INVALID"
      );
    }
    amountByIdempotencyKey.set(key, res.amountPaise);
    resCount += 1;
  }

  let totalPaise = 0;
  for (const amt of amountByIdempotencyKey.values()) {
    if (amt > Number.MAX_SAFE_INTEGER - totalPaise) {
      throw new AppError(
        "Cumulative 24h refund total overflowed safe integer range; failing closed",
        503,
        "CUMULATIVE_REFUND_DATA_INVALID"
      );
    }
    totalPaise += amt;
  }

  return {
    tenantId: cleanTenant,
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    windowHours: ROLLING_WINDOW_HOURS,
    totalPaise,
    qualifyingCount: amountByIdempotencyKey.size,
    sources: {
      operations: opCount,
      reservations: resCount
    }
  };
}

/**
 * Executes an async critical section under a per-tenant atomic MongoDB lease lock.
 * Used to prevent concurrent refund reservations from bypassing the rolling 24h
 * cumulative refund cap even on standalone MongoDB instances.
 */
export async function withTenantRefundQuotaLock(
  tenantId,
  fn,
  { leaseMs = 5000, maxWaitMs = 4000, retryIntervalMs = 20 } = {}
) {
  const cleanTenant = String(tenantId || "").trim();
  if (!cleanTenant) {
    throw AppError.badRequest("tenantId is required for refund quota lock");
  }

  const leaseToken = crypto.randomUUID();
  const deadline = Date.now() + maxWaitMs;
  let acquired = false;

  while (Date.now() <= deadline) {
    const now = new Date();
    const lockedUntil = new Date(now.getTime() + leaseMs);

    try {
      const doc = await RefundQuotaLock.findOneAndUpdate(
        {
          tenantId: cleanTenant,
          $or: [{ lockedUntil: { $lte: now } }, { leaseToken }]
        },
        {
          $set: {
            tenantId: cleanTenant,
            leaseToken,
            lockedUntil
          }
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true
        }
      ).lean();

      if (doc && doc.leaseToken === leaseToken) {
        acquired = true;
        break;
      }
    } catch (err) {
      if (err?.code !== 11000) {
        throw new AppError(
          `Refund quota lock acquisition failed: ${err.message}`,
          503,
          "REFUND_QUOTA_LOCK_UNAVAILABLE"
        );
      }
    }

    await sleep(retryIntervalMs);
  }

  if (!acquired) {
    throw new AppError(
      "Could not acquire per-tenant refund quota lock before timeout; failing closed",
      503,
      "REFUND_QUOTA_LOCK_TIMEOUT"
    );
  }

  try {
    return await fn();
  } finally {
    await RefundQuotaLock.updateOne(
      { tenantId: cleanTenant, leaseToken },
      { $set: { lockedUntil: new Date(0) } }
    ).catch(() => {});
  }
}
