import { InvestigationRateLimit } from "../../models/InvestigationRateLimit.js";
import { AppError } from "../../utils/AppError.js";

/**
 * ReconAI 2.0 - Investigation Cost Guard Service
 *
 * Prevents runaway LLM API costs by enforcing strict, MongoDB-persisted
 * rate limits and daily caps per administrator and per tenant.
 *
 * Uses atomic conditional increments to eliminate TOCTOU race conditions
 * under concurrent requests, persisting across restarts and instances.
 */

export function parseLimitEnv(envName, defaultValue) {
  const raw = process.env[envName];
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return defaultValue;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new AppError(
      `Invalid cost guard configuration: ${envName} must be a non-negative integer (got '${raw}')`,
      500,
      "INVALID_CONFIG"
    );
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError(
      `Invalid cost guard configuration: ${envName} must be a safe non-negative integer`,
      500,
      "INVALID_CONFIG"
    );
  }
  return parsed;
}

export const getAdminHourlyLimit = () =>
  parseLimitEnv("INVESTIGATION_LIMIT_ADMIN_HOURLY", 10);

export const getAdminDailyLimit = () =>
  parseLimitEnv("INVESTIGATION_LIMIT_ADMIN_DAILY", 50);

export const getTenantHourlyLimit = () =>
  parseLimitEnv("INVESTIGATION_LIMIT_TENANT_HOURLY", 30);

export const getTenantDailyLimit = () =>
  parseLimitEnv("INVESTIGATION_LIMIT_TENANT_DAILY", 150);

/**
 * Atomically increments a single bucket counter strictly if count < limit.
 * Returns true if slot acquired, false if limit reached.
 */
export async function tryAtomicIncrementBucket({
  key,
  scope,
  adminId = null,
  tenantId = null,
  limit,
  expiresAt
}) {
  if (limit <= 0) {
    return false;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const doc = await InvestigationRateLimit.findOneAndUpdate(
        { key, count: { $lt: limit } },
        {
          $inc: { count: 1 },
          $setOnInsert: {
            scope,
            adminId,
            tenantId,
            expiresAt
          }
        },
        { upsert: attempt === 0, new: true, setDefaultsOnInsert: true }
      );
      return Boolean(doc);
    } catch (err) {
      // E11000 on attempt 0 means another concurrent request inserted the bucket doc first;
      // retry strictly as a non-upsert conditional increment (count < limit).
      if (err && err.code === 11000) {
        if (attempt === 0) continue;
        return false;
      }
      throw err;
    }
  }
  return false;
}

async function rollbackBuckets(acquiredKeys) {
  if (!acquiredKeys.length) return;
  await Promise.all(
    acquiredKeys.map((key) =>
      InvestigationRateLimit.updateOne(
        { key, count: { $gt: 0 } },
        { $inc: { count: -1 } }
      ).catch(() => {})
    )
  );
}

/**
 * Atomically reserves one investigation slot across all 4 admin/tenant hourly/daily buckets.
 * Rolls back acquired buckets if any later bucket exceeds its cap.
 * Throws AppError(429) if any limit is reached.
 */
export async function reserveInvestigationCostSlot({ adminId, tenantId, nowMs = Date.now() }) {
  const cleanAdminId = String(adminId || "unknown_admin").trim();
  const cleanTenantId = String(tenantId || "unknown_tenant").trim();

  const adminHourlyLimit = getAdminHourlyLimit();
  const adminDailyLimit = getAdminDailyLimit();
  const tenantHourlyLimit = getTenantHourlyLimit();
  const tenantDailyLimit = getTenantDailyLimit();

  const hourBucket = Math.floor(nowMs / 3600000);
  const dayBucket = Math.floor(nowMs / 86400000);

  const hourExpiresAt = new Date((hourBucket + 2) * 3600000);
  const dayExpiresAt = new Date((dayBucket + 2) * 86400000);

  const buckets = [
    {
      key: `admin_hourly:${cleanAdminId}:${hourBucket}`,
      scope: "ADMIN_HOURLY",
      adminId: cleanAdminId,
      tenantId: null,
      limit: adminHourlyLimit,
      expiresAt: hourExpiresAt,
      message: `Investigation cost guard exceeded: Admin hourly limit of ${adminHourlyLimit} reached. Please wait before running further investigations.`
    },
    {
      key: `admin_daily:${cleanAdminId}:${dayBucket}`,
      scope: "ADMIN_DAILY",
      adminId: cleanAdminId,
      tenantId: null,
      limit: adminDailyLimit,
      expiresAt: dayExpiresAt,
      message: `Investigation cost guard exceeded: Admin daily cap of ${adminDailyLimit} reached. Please wait before running further investigations.`
    },
    {
      key: `tenant_hourly:${cleanTenantId}:${hourBucket}`,
      scope: "TENANT_HOURLY",
      adminId: null,
      tenantId: cleanTenantId,
      limit: tenantHourlyLimit,
      expiresAt: hourExpiresAt,
      message: `Investigation cost guard exceeded: Tenant hourly limit of ${tenantHourlyLimit} reached. Please wait before running further investigations.`
    },
    {
      key: `tenant_daily:${cleanTenantId}:${dayBucket}`,
      scope: "TENANT_DAILY",
      adminId: null,
      tenantId: cleanTenantId,
      limit: tenantDailyLimit,
      expiresAt: dayExpiresAt,
      message: `Investigation cost guard exceeded: Tenant daily cap of ${tenantDailyLimit} reached. Please wait before running further investigations.`
    }
  ];

  // Fail fast if any limit is configured to 0 (disabled)
  for (const b of buckets) {
    if (b.limit <= 0) {
      throw new AppError(b.message, 429, "RATE_LIMIT_EXCEEDED");
    }
  }

  const acquired = [];
  for (const b of buckets) {
    const ok = await tryAtomicIncrementBucket(b);
    if (!ok) {
      await rollbackBuckets(acquired);
      throw new AppError(b.message, 429, "RATE_LIMIT_EXCEEDED");
    }
    acquired.push(b.key);
  }
}

/**
 * Backwards-compatible alias: performs atomic reserve-before-call.
 */
export async function checkInvestigationCostGuard(params) {
  return await reserveInvestigationCostSlot(params);
}

/**
 * No-op retained for callers/tests that invoked record after check.
 * Slots are now atomically reserved inside checkInvestigationCostGuard / reserveInvestigationCostSlot
 * to prevent concurrent TOCTOU limit bypasses.
 */
export async function recordInvestigationCostUsage() {
  return;
}
