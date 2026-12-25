import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import app from "../../src/app.js";
import { UserAccount, hashPassword } from "../../src/models/UserAccount.js";
import { MerchantOrder } from "../../src/models/MerchantOrder.js";
import { GatewayPayment } from "../../src/models/GatewayPayment.js";
import { PaymentCase } from "../../src/models/PaymentCase.js";
import { AuditLog } from "../../src/models/AuditLog.js";
import { RefundReservation } from "../../src/models/RefundReservation.js";
import { RefundQuotaLock } from "../../src/models/RefundQuotaLock.js";
import { ProviderOperation } from "../../src/models/ProviderOperation.js";
import { signUserToken, ROLES } from "../../src/services/auth/tokenService.js";
import { reserveRefund } from "../../src/services/policy/refundReservationService.js";
import { evaluateResolutionPolicy } from "../../src/services/policy/resolutionPolicyEvaluator.js";

const TEST_URI =
  process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_final_security";

describe("Priority 6 — Explicit Final Security Hardening Checks (Real MongoDB)", () => {
  const TENANT_A = "tenant_sec_a";
  const TENANT_B = "tenant_sec_b";
  let adminAToken;
  let globalAdminToken;
  let shopAToken;
  let auditorAToken;
  let custAToken;

  beforeAll(async () => {
    await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([
      UserAccount.init(),
      MerchantOrder.init(),
      GatewayPayment.init(),
      PaymentCase.init(),
      AuditLog.init(),
      RefundReservation.init(),
      RefundQuotaLock.init(),
      ProviderOperation.init()
    ]);

    const { hash, salt } = hashPassword("SecCheck#2026");
    const users = [
      { userId: "sec_admin_a", email: "sec.admin.a@test.local", role: ROLES.ADMIN, tenantId: TENANT_A },
      { userId: "sec_admin_g", email: "sec.admin.g@test.local", role: ROLES.ADMIN, tenantId: null },
      { userId: "sec_shop_a", email: "sec.shop.a@test.local", role: ROLES.SHOP, tenantId: TENANT_A },
      { userId: "sec_aud_a", email: "sec.aud.a@test.local", role: ROLES.AUDITOR, tenantId: TENANT_A },
      { userId: "sec_cust_a", email: "sec.cust.a@test.local", role: ROLES.CUSTOMER, tenantId: TENANT_A, customerId: "cust_sec_a" }
    ];
    for (const u of users) {
      await UserAccount.findOneAndUpdate(
        { userId: u.userId },
        { ...u, passwordHash: hash, passwordSalt: salt, isActive: true, authVersion: 1 },
        { upsert: true }
      );
    }

    adminAToken = signUserToken({ userId: "sec_admin_a", role: ROLES.ADMIN, tenantId: TENANT_A, authVersion: 1 });
    globalAdminToken = signUserToken({ userId: "sec_admin_g", role: ROLES.ADMIN, tenantId: null, authVersion: 1 });
    shopAToken = signUserToken({ userId: "sec_shop_a", role: ROLES.SHOP, tenantId: TENANT_A, authVersion: 1 });
    auditorAToken = signUserToken({ userId: "sec_aud_a", role: ROLES.AUDITOR, tenantId: TENANT_A, authVersion: 1 });
    custAToken = signUserToken({ userId: "sec_cust_a", role: ROLES.CUSTOMER, tenantId: TENANT_A, customerId: "cust_sec_a", authVersion: 1 });
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      MerchantOrder.deleteMany({}),
      GatewayPayment.deleteMany({}),
      PaymentCase.deleteMany({}),
      RefundReservation.deleteMany({}),
      RefundQuotaLock.deleteMany({}),
      ProviderOperation.deleteMany({})
    ]);
  });

  it("blocks forged tenantId query parameters on analytics and exports", async () => {
    // Analytics forged tenantId
    expect(
      (await request(app).get(`/api/analytics/overview?tenantId=${TENANT_B}`).set("Authorization", `Bearer ${adminAToken}`)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/analytics/overview?tenantId=${TENANT_B}`).set("Authorization", `Bearer ${shopAToken}`)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/analytics/overview?tenantId=${TENANT_B}`).set("Authorization", `Bearer ${auditorAToken}`)).status
    ).toBe(403);

    // Exports forged tenantId
    expect(
      (await request(app).get(`/api/exports/orders?tenantId=${TENANT_B}`).set("Authorization", `Bearer ${adminAToken}`)).status
    ).toBe(403);
    expect(
      (await request(app).get(`/api/exports/orders?tenantId=${TENANT_B}`).set("Authorization", `Bearer ${auditorAToken}`)).status
    ).toBe(403);
  });

  it("blocks forged tenantId in request bodies and global admin mutations without tenant context", async () => {
    expect(
      (await request(app)
        .post("/api/claims")
        .set("Authorization", `Bearer ${custAToken}`)
        .set("Idempotency-Key", "idem_sec_body_001")
        .send({
          claimType: "DEBIT_NOT_CONFIRMED",
          reference: "ORD_123",
          tenantId: TENANT_B
        })).status
    ).toBe(400);

    expect(
      (await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${adminAToken}`)
        .send({
          merchantOrderId: "ORD_SEC_FORGE",
          customerId: "cust_sec_a",
          amountPaise: 10000,
          tenantId: TENANT_B
        })).status
    ).toBe(400);

    // Global admin without explicit tenant context blocked on mutating order endpoint
    expect(
      (await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${globalAdminToken}`)
        .send({
          merchantOrderId: "ORD_SEC_GLOBAL",
          customerId: "cust_sec_a",
          amountPaise: 10000
        })).status
    ).toBe(400);
  });

  it("blocks Case 22 Safe Hold release via HTTP route and policy evaluator", async () => {
    await PaymentCase.create({
      caseId: "CASE-22-SEC-FINAL",
      tenantId: TENANT_A,
      merchantOrderId: "ORD_C22_SEC",
      gatewayPaymentId: "pay_c22_sec",
      discrepancyCategory: "CANCELLED_ORDER_CAPTURED",
      orderStatus: "ORDER_CANCELLED",
      captureStatus: "CAPTURE_CAPTURED",
      resolutionCaseStatus: "CASE_SAFE_HOLD",
      safeHoldCode: "LATE_CAPTURE_CANCELLED_ORDER",
      isSafeHold: true
    });

    const releaseRes = await request(app)
      .patch("/api/payment-cases/CASE-22-SEC-FINAL/safe-hold")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ isSafeHold: false, safeHoldReason: "attempting bypass" });

    expect(releaseRes.status).toBe(409);

    const policyRes = evaluateResolutionPolicy({
      tenantId: TENANT_A,
      caseId: "CASE-22-SEC-FINAL",
      actorId: "sec_admin_a",
      actorRole: "ADMIN",
      proposedActionType: "REQUEST_REFUND",
      amountPaise: 10000,
      currency: "INR",
      authoritativeEvidence: {
        paymentCase: {
          caseId: "CASE-22-SEC-FINAL",
          tenantId: TENANT_A,
          orderStatus: "ORDER_CANCELLED",
          captureStatus: "CAPTURE_CAPTURED",
          resolutionCaseStatus: "CASE_SAFE_HOLD",
          safeHoldCode: "LATE_CAPTURE_CANCELLED_ORDER",
          discrepancyCategory: "CANCELLED_ORDER_CAPTURED"
        },
        gatewayPayment: {
          gatewayPaymentId: "pay_c22_sec",
          tenantId: TENANT_A,
          status: "CAPTURED",
          amountPaise: 10000,
          currency: "INR"
        },
        merchantOrder: {
          merchantOrderId: "ORD_C22_SEC",
          tenantId: TENANT_A,
          status: "CANCELLED",
          amountPaise: 10000,
          currency: "INR"
        }
      },
      policyConfig: {
        currency: "INR",
        maxSingleRefundPaise: 50000,
        maxCumulativeRefundPaise: 100000,
        currentCumulativeDailyPaise: 0
      }
    });

    expect(policyRes.outcomeStatus).toBe("SAFE_HOLD");
  });

  it("blocks repeated sequential and concurrent refund limit bypass attempts", async () => {
    await GatewayPayment.create([
      { gatewayPaymentId: "pay_byp_1", tenantId: TENANT_A, amountPaise: 50000, capturedAmountPaise: 50000, status: "CAPTURED", currency: "INR" },
      { gatewayPaymentId: "pay_byp_2", tenantId: TENANT_A, amountPaise: 50000, capturedAmountPaise: 50000, status: "CAPTURED", currency: "INR" },
      { gatewayPaymentId: "pay_byp_3", tenantId: TENANT_A, amountPaise: 50000, capturedAmountPaise: 50000, status: "CAPTURED", currency: "INR" }
    ]);

    const cap = 80000;
    const asOf = new Date();
    const results = await Promise.all([
      reserveRefund({ tenantId: TENANT_A, gatewayPaymentId: "pay_byp_1", amountPaise: 40000, idempotencyKey: "byp-1", maxCumulativeRefundPaise: cap, asOf }),
      reserveRefund({ tenantId: TENANT_A, gatewayPaymentId: "pay_byp_2", amountPaise: 40000, idempotencyKey: "byp-2", maxCumulativeRefundPaise: cap, asOf }),
      reserveRefund({ tenantId: TENANT_A, gatewayPaymentId: "pay_byp_3", amountPaise: 40000, idempotencyKey: "byp-3", maxCumulativeRefundPaise: cap, asOf })
    ]);

    const okCount = results.filter((r) => r.success).length;
    const blockedCount = results.filter((r) => !r.success && r.reason === "CUMULATIVE_DAILY_LIMIT_EXCEEDED").length;
    expect(okCount).toBe(2);
    expect(blockedCount).toBe(1);
  });
});
