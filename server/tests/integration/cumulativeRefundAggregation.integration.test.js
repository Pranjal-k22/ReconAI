import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { ProviderOperation } from "../../src/models/ProviderOperation.js";
import { RefundReservation } from "../../src/models/RefundReservation.js";
import { RefundQuotaLock } from "../../src/models/RefundQuotaLock.js";
import { GatewayPayment } from "../../src/models/GatewayPayment.js";
import { AuditLog } from "../../src/models/AuditLog.js";
import {
  computeCumulativeDailyRefundPaise,
  ROLLING_WINDOW_MS
} from "../../src/services/policy/cumulativeRefundService.js";
import { reserveRefund } from "../../src/services/policy/refundReservationService.js";

const TEST_URI =
  process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_cumulative_refund";

describe("Priority 1 — Rolling 24-Hour UTC Cumulative Refund Aggregation (Real MongoDB)", () => {
  const TENANT_A = "tenant_cum_a";
  const TENANT_B = "tenant_cum_b";

  beforeAll(async () => {
    await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([
      ProviderOperation.init(),
      RefundReservation.init(),
      RefundQuotaLock.init(),
      GatewayPayment.init()
    ]);
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      ProviderOperation.deleteMany({}),
      RefundReservation.deleteMany({}),
      RefundQuotaLock.deleteMany({}),
      GatewayPayment.deleteMany({}),
      AuditLog.deleteMany({})
    ]);
  });

  it("enforces strict 24-hour rolling UTC boundary (23h59m counted, 24h01m excluded)", async () => {
    const asOf = new Date("2026-12-25T12:00:00.000Z");
    const inside = new Date(asOf.getTime() - ROLLING_WINDOW_MS + 60 * 1000); // 23h59m ago
    const outside = new Date(asOf.getTime() - ROLLING_WINDOW_MS - 60 * 1000); // 24h01m ago

    await ProviderOperation.create([
      {
        operationId: "OP-INSIDE-1",
        tenantId: TENANT_A,
        caseId: "CASE-1",
        idempotencyKey: "key-inside-1",
        operationType: "REFUND",
        operationStatus: "VERIFIED_SUCCEEDED",
        gatewayPaymentId: "pay_1",
        amountPaise: 30000,
        currency: "INR",
        requestedAt: inside
      },
      {
        operationId: "OP-OUTSIDE-1",
        tenantId: TENANT_A,
        caseId: "CASE-2",
        idempotencyKey: "key-outside-1",
        operationType: "REFUND",
        operationStatus: "VERIFIED_SUCCEEDED",
        gatewayPaymentId: "pay_2",
        amountPaise: 50000,
        currency: "INR",
        requestedAt: outside
      }
    ]);

    const res = await computeCumulativeDailyRefundPaise({ tenantId: TENANT_A, asOf });
    expect(res.totalPaise).toBe(30000);
    expect(res.qualifyingCount).toBe(1);
    expect(res.windowHours).toBe(24);
  });

  it("does not double-count ProviderOperation and RefundReservation sharing the same idempotencyKey", async () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    await ProviderOperation.create({
      operationId: "OP-DEDUP-1",
      tenantId: TENANT_A,
      caseId: "CASE-D",
      idempotencyKey: "shared-key-1",
      operationType: "REFUND",
      operationStatus: "VERIFIED_SUCCEEDED",
      gatewayPaymentId: "pay_d1",
      amountPaise: 40000,
      currency: "INR",
      requestedAt: now
    });
    await RefundReservation.collection.insertOne({
      reservationId: "RES-DEDUP-1",
      tenantId: TENANT_A,
      gatewayPaymentId: "pay_d1",
      idempotencyKey: "shared-key-1",
      amountPaise: 40000,
      status: "CONVERTED",
      createdAt: now,
      updatedAt: now
    });

    const res = await computeCumulativeDailyRefundPaise({ tenantId: TENANT_A, asOf: now });
    expect(res.totalPaise).toBe(40000);
    expect(res.qualifyingCount).toBe(1);
  });

  it("excludes RELEASED reservations and VERIFIED_FAILED operations while counting OUTCOME_UNKNOWN", async () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    await ProviderOperation.create([
      {
        operationId: "OP-FAILED-1",
        tenantId: TENANT_A,
        caseId: "CASE-F",
        idempotencyKey: "key-failed",
        operationType: "REFUND",
        operationStatus: "VERIFIED_FAILED",
        gatewayPaymentId: "pay_f1",
        amountPaise: 90000,
        currency: "INR",
        requestedAt: now
      },
      {
        operationId: "OP-UNK-1",
        tenantId: TENANT_A,
        caseId: "CASE-U",
        idempotencyKey: "key-unknown",
        operationType: "REFUND",
        operationStatus: "OUTCOME_UNKNOWN",
        gatewayPaymentId: "pay_u1",
        amountPaise: 25000,
        currency: "INR",
        requestedAt: now
      }
    ]);
    await RefundReservation.collection.insertOne({
      reservationId: "RES-REL-1",
      tenantId: TENANT_A,
      gatewayPaymentId: "pay_r1",
      idempotencyKey: "key-released",
      amountPaise: 70000,
      status: "RELEASED",
      createdAt: now,
      updatedAt: now
    });

    const res = await computeCumulativeDailyRefundPaise({ tenantId: TENANT_A, asOf: now });
    expect(res.totalPaise).toBe(25000);
    expect(res.qualifyingCount).toBe(1);
  });

  it("isolates totals strictly by tenantId and rejects quarantine sentinel", async () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    await ProviderOperation.create([
      {
        operationId: "OP-TA",
        tenantId: TENANT_A,
        caseId: "CASE-TA",
        idempotencyKey: "key-ta",
        operationType: "REFUND",
        operationStatus: "VERIFIED_SUCCEEDED",
        gatewayPaymentId: "pay_ta",
        amountPaise: 15000,
        currency: "INR",
        requestedAt: now
      },
      {
        operationId: "OP-TB",
        tenantId: TENANT_B,
        caseId: "CASE-TB",
        idempotencyKey: "key-tb",
        operationType: "REFUND",
        operationStatus: "VERIFIED_SUCCEEDED",
        gatewayPaymentId: "pay_tb",
        amountPaise: 85000,
        currency: "INR",
        requestedAt: now
      }
    ]);

    const resA = await computeCumulativeDailyRefundPaise({ tenantId: TENANT_A, asOf: now });
    expect(resA.totalPaise).toBe(15000);

    await expect(
      computeCumulativeDailyRefundPaise({
        tenantId: "unassigned_provider_quarantine",
        asOf: now
      })
    ).rejects.toThrow(/quarantine sentinel/i);
  });

  it("fails closed on conflicting amounts for the same idempotencyKey", async () => {
    const now = new Date("2026-12-25T12:00:00.000Z");
    await ProviderOperation.create({
      operationId: "OP-CONFLICT",
      tenantId: TENANT_A,
      caseId: "CASE-C",
      idempotencyKey: "conflict-key",
      operationType: "REFUND",
      operationStatus: "REQUESTED",
      gatewayPaymentId: "pay_c1",
      amountPaise: 20000,
      currency: "INR",
      requestedAt: now
    });
    await RefundReservation.collection.insertOne({
      reservationId: "RES-CONFLICT",
      tenantId: TENANT_A,
      gatewayPaymentId: "pay_c1",
      idempotencyKey: "conflict-key",
      amountPaise: 25000,
      status: "RESERVED",
      createdAt: now,
      updatedAt: now
    });

    await expect(
      computeCumulativeDailyRefundPaise({ tenantId: TENANT_A, asOf: now })
    ).rejects.toThrow(/Conflicting refund amount/i);
  });

  it("prevents concurrent reserveRefund calls across different payments from exceeding the cumulative cap", async () => {
    await GatewayPayment.create([
      {
        gatewayPaymentId: "pay_conc_1",
        tenantId: TENANT_A,
        merchantOrderId: "ORD-CONC-1",
        status: "CAPTURED",
        amountPaise: 100000,
        capturedAmountPaise: 100000,
        refundAmountPaise: 0,
        reservedRefundPaise: 0,
        currency: "INR"
      },
      {
        gatewayPaymentId: "pay_conc_2",
        tenantId: TENANT_A,
        merchantOrderId: "ORD-CONC-2",
        status: "CAPTURED",
        amountPaise: 100000,
        capturedAmountPaise: 100000,
        refundAmountPaise: 0,
        reservedRefundPaise: 0,
        currency: "INR"
      }
    ]);

    const asOf = new Date();
    const [r1, r2] = await Promise.all([
      reserveRefund({
        tenantId: TENANT_A,
        gatewayPaymentId: "pay_conc_1",
        amountPaise: 60000,
        idempotencyKey: "conc-key-1",
        maxCumulativeRefundPaise: 100000,
        asOf
      }),
      reserveRefund({
        tenantId: TENANT_A,
        gatewayPaymentId: "pay_conc_2",
        amountPaise: 60000,
        idempotencyKey: "conc-key-2",
        maxCumulativeRefundPaise: 100000,
        asOf
      })
    ]);

    const successes = [r1, r2].filter((r) => r.success);
    const failures = [r1, r2].filter((r) => !r.success);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0].reason).toBe("CUMULATIVE_DAILY_LIMIT_EXCEEDED");

    const postCheck = await computeCumulativeDailyRefundPaise({
      tenantId: TENANT_A,
      asOf: new Date(Date.now() + 1000)
    });
    expect(postCheck.totalPaise).toBe(60000);
  });
});
