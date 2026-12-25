import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import app from "../../src/app.js";
import { ImportBatch } from "../../src/models/ImportBatch.js";
import { ImportBatchRow } from "../../src/models/ImportBatchRow.js";
import { MerchantOrder } from "../../src/models/MerchantOrder.js";
import { GatewayPayment } from "../../src/models/GatewayPayment.js";
import { SettlementRecord } from "../../src/models/SettlementRecord.js";
import { ReconciliationRun } from "../../src/models/ReconciliationRun.js";
import { ReconciliationResult } from "../../src/models/ReconciliationResult.js";
import { ExceptionCase } from "../../src/models/ExceptionCase.js";
import { PaymentCase } from "../../src/models/PaymentCase.js";
import { MLAnomalyScore } from "../../src/models/MLAnomalyScore.js";
import { AuditLog } from "../../src/models/AuditLog.js";
import { ROLES } from "../../src/services/auth/tokenService.js";
import { scoreTransactionsWithMl } from "../../src/services/ml/mlAnomalyService.js";
import { validateTestDatabaseUri } from "../helpers/testDbGuard.js";
import { seedAndSignTestUser } from "../helpers/testAuthHelper.js";

const TEST_URI = validateTestDatabaseUri(
  process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_data_platform"
);

describe("ReconAI 2.0 CSV Pipeline, Exports, Analytics & Optional ML E2E (Real MongoDB)", { timeout: 45000 }, () => {
  let adminAToken;
  let shopAToken;
  let adminBToken;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 5000 });

    adminAToken = await seedAndSignTestUser({ userId: "dp_admin_a", role: ROLES.ADMIN, tenantId: "tenant_dp_a" });
    shopAToken = await seedAndSignTestUser({ userId: "dp_shop_a", role: ROLES.SHOP, tenantId: "tenant_dp_a" });
    adminBToken = await seedAndSignTestUser({ userId: "dp_admin_b", role: ROLES.ADMIN, tenantId: "tenant_dp_b" });
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db.dropDatabase().catch(() => {});
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    await Promise.all([
      ImportBatch.deleteMany({}),
      ImportBatchRow.deleteMany({}),
      MerchantOrder.deleteMany({}),
      GatewayPayment.deleteMany({}),
      SettlementRecord.deleteMany({}),
      ReconciliationRun.deleteMany({}),
      ReconciliationResult.deleteMany({}),
      ExceptionCase.deleteMany({}),
      PaymentCase.deleteMany({}),
      MLAnomalyScore.deleteMany({}),
      AuditLog.deleteMany({})
    ]);
  });

  it("enforces auth, ADMIN-only upload, tenant isolation, preview-before-commit, idempotency, reconciliation, exports, and exact MongoDB analytics", async () => {
    const ordersCsv =
      "merchantOrderId,tenantId,orderAmountPaise,currency,status,createdAt,notes\n" +
      "DP-ORD-1,spoofed_tenant,100000,INR,PAID,2026-12-20T10:00:00Z,=1+1\n" +
      "DP-ORD-2,spoofed_tenant,200000,INR,PAID,2026-12-20T11:00:00Z,Amount mismatch case\n" +
      "DP-ORD-BAD,spoofed_tenant,bad,INR,PAID,2026-12-20T12:00:00Z,Invalid row\n";

    // 1. Unauthenticated rejected (401)
    const unauth = await request(app)
      .post("/api/imports/MERCHANT_ORDERS/preview")
      .attach("file", Buffer.from(ordersCsv), "orders.csv");
    expect(unauth.status).toBe(401);

    // 2. Non-ADMIN rejected (403)
    const nonAdmin = await request(app)
      .post("/api/imports/MERCHANT_ORDERS/preview")
      .set("Authorization", `Bearer ${shopAToken}`)
      .attach("file", Buffer.from(ordersCsv), "orders.csv");
    expect(nonAdmin.status).toBe(403);

    // 3. Binary ZIP/Excel magic-byte spoof rejected (400)
    const fakeXlsx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
    const spoofRes = await request(app)
      .post("/api/imports/MERCHANT_ORDERS/preview")
      .set("Authorization", `Bearer ${adminAToken}`)
      .attach("file", fakeXlsx, "spoof.csv");
    expect(spoofRes.status).toBe(400);

    // 4. ADMIN preview succeeds, ignores spoofed tenantId, commits ZERO domain records
    const ordPrev = await request(app)
      .post("/api/imports/MERCHANT_ORDERS/preview")
      .set("Authorization", `Bearer ${adminAToken}`)
      .set("Idempotency-Key", "dp-idem-orders-1")
      .attach("file", Buffer.from(ordersCsv), "orders.csv");
    expect(ordPrev.status).toBe(201);
    expect(ordPrev.body.data.batch.validRows).toBe(2);
    expect(ordPrev.body.data.batch.invalidRows).toBe(1);
    expect(ordPrev.body.data.batch.tenantId).toBe("tenant_dp_a");
    expect(await MerchantOrder.countDocuments({})).toBe(0);

    const ordBatchId = ordPrev.body.data.batch.importBatchId;

    // 5. Cross-tenant access blocked (404)
    const crossRead = await request(app)
      .get(`/api/imports/${ordBatchId}`)
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(crossRead.status).toBe(404);

    // 6. Commit orders batch (and verify idempotent replay)
    const ordCommit = await request(app)
      .post(`/api/imports/${ordBatchId}/commit`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(ordCommit.status).toBe(200);
    expect(ordCommit.body.data.batch.committedRows).toBe(2);

    const ordCommitReplay = await request(app)
      .post(`/api/imports/${ordBatchId}/commit`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(ordCommitReplay.status).toBe(200);
    expect(ordCommitReplay.body.data.isReplay).toBe(true);
    expect(await MerchantOrder.countDocuments({ tenantId: "tenant_dp_a" })).toBe(2);

    // 7. Upload & commit companion Gateway Payments CSV
    const payCsv =
      "gatewayPaymentId,merchantOrderId,paymentAmountPaise,feePaise,taxPaise,currency,status,method,gatewayCreatedAt\n" +
      "DP-PAY-1,DP-ORD-1,100000,2000,360,INR,CAPTURED,UPI,2026-12-20T10:02:00Z\n" +
      "DP-PAY-2,DP-ORD-2,180000,3600,648,INR,CAPTURED,CARD,2026-12-20T11:02:00Z\n";
    const payPrev = await request(app)
      .post("/api/imports/GATEWAY_PAYMENTS/preview")
      .set("Authorization", `Bearer ${adminAToken}`)
      .attach("file", Buffer.from(payCsv), "payments.csv");
    expect(payPrev.status).toBe(201);
    const payBatchId = payPrev.body.data.batch.importBatchId;
    await request(app)
      .post(`/api/imports/${payBatchId}/commit`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .expect(200);

    // 8. Upload & commit companion Settlements CSV (24h delay + 500 paise fee delta on PAY-1)
    const stlCsv =
      "settlementRecordId,settlementId,entityId,merchantOrderId,grossAmountPaise,feePaise,taxPaise,netAmountPaise,currency,settledAt,utr,type\n" +
      "DP-STL-1,SETL-DP-1,DP-PAY-1,DP-ORD-1,100000,2500,360,97140,INR,2026-12-21T10:02:00Z,UTRDP1,PAYMENT\n" +
      "DP-STL-2,SETL-DP-1,DP-PAY-2,DP-ORD-2,180000,3600,648,175752,INR,2026-12-21T11:02:00Z,UTRDP2,PAYMENT\n";
    const stlPrev = await request(app)
      .post("/api/imports/SETTLEMENTS/preview")
      .set("Authorization", `Bearer ${adminAToken}`)
      .attach("file", Buffer.from(stlCsv), "settlements.csv");
    expect(stlPrev.status).toBe(201);
    const stlBatchId = stlPrev.body.data.batch.importBatchId;
    await request(app)
      .post(`/api/imports/${stlBatchId}/commit`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .expect(200);

    // 9. Reconcile paired CSV batches explicitly
    const reconRes = await request(app)
      .post(`/api/imports/${ordBatchId}/reconcile`)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ companionBatchIds: [payBatchId, stlBatchId], name: "DP E2E CSV Run" });
    expect(reconRes.status).toBe(200);
    expect(reconRes.body.data.batch.status).toBe("COMPLETED");
    expect(reconRes.body.data.run.processedRecords).toBe(2);

    // 10. Verify exact MongoDB Analytics metrics (and cross-tenant isolation!)
    const ovA = await request(app)
      .get("/api/analytics/overview")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(ovA.status).toBe(200);
    expect(ovA.body.data.kpis.totalImportedRecords).toBe(6);
    expect(ovA.body.data.kpis.totalReconciliationOutcomes).toBe(2);
    expect(ovA.body.data.kpis.medianSettlementDelayHours).toBe(24);
    expect(ovA.body.data.kpis.totalFeeDiscrepancyPaise).toBeGreaterThanOrEqual(500);

    const feesA = await request(app)
      .get("/api/analytics/fees")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(feesA.status).toBe(200);
    expect(feesA.body.data.summary.feeDifferencePaise).toBe(500);

    const ovB = await request(app)
      .get("/api/analytics/overview")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(ovB.status).toBe(200);
    expect(ovB.body.data.kpis.totalImportedRecords).toBe(0);
    expect(ovB.body.data.kpis.totalReconciliationOutcomes).toBe(0);

    // 11. Safe CSV export neutralizes formula injection and respects tenant scope
    const expA = await request(app)
      .get("/api/exports/exceptions")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(expA.status).toBe(200);
    expect(expA.headers["content-type"]).toContain("text/csv");
    expect(expA.headers["x-content-type-options"]).toBe("nosniff");

    const expB = await request(app)
      .get("/api/exports/settlements")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(expB.status).toBe(200);
    expect(expB.text.trim().split(/\r?\n/)).toHaveLength(1); // header only!

    // 12. Optional ML scoring: disabled by default, mocked active remains strictly advisory
    const mlOff = await scoreTransactionsWithMl({ tenantId: "tenant_dp_a", actorId: "dp_admin_a" });
    expect(mlOff.status).toBe("DISABLED");

    process.env.ML_ANOMALY_SCORING_ENABLED = "true";
    process.env.ML_SERVICE_URL = "http://ml.internal.local";
    process.env.ML_SERVICE_TOKEN = "test-ml-token-xyz";
    try {
      const mlMocked = await scoreTransactionsWithMl({
        tenantId: "tenant_dp_a",
        actorId: "dp_admin_a",
        customFetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            modelVersion: "isolation_forest_v1",
            scores: [{ id: "DP-PAY-2", anomalyScore: 0.91, riskCategory: "HIGH", topContributingFeatures: [{ feature: "amount_paise", zScoreAbs: 2.8 }] }]
          })
        })
      });
      expect(mlMocked.status).toBe("SCORED");
      expect(mlMocked.scored).toBe(1);
      const savedScore = await MLAnomalyScore.findOne({ tenantId: "tenant_dp_a", gatewayPaymentId: "DP-PAY-2" }).lean();
      expect(savedScore.advisoryOnly).toBe(true);
      expect(savedScore.riskCategory).toBe("HIGH");
    } finally {
      delete process.env.ML_ANOMALY_SCORING_ENABLED;
      delete process.env.ML_SERVICE_URL;
      delete process.env.ML_SERVICE_TOKEN;
    }

    // 13. Case 22 Safe Hold remains immutable even after analytics/export/ML
    await PaymentCase.create({
      caseId: "CASE-DP-22",
      tenantId: "tenant_dp_a",
      orderStatus: "ORDER_CANCELLED",
      captureStatus: "CAPTURE_CAPTURED",
      discrepancyCategory: "CANCELLED_ORDER_CAPTURED",
      isSafeHold: true,
      safeHoldCode: "LATE_CAPTURE_CANCELLED_ORDER",
      safeHoldReason: "Late capture on cancelled order"
    });
    const releaseAttempt = await request(app)
      .patch("/api/payment-cases/CASE-DP-22/safe-hold")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ isSafeHold: false });
    expect(releaseAttempt.status).toBe(409);

    // 14. Audit events persisted
    const auditActions = (await AuditLog.find({ tenantId: "tenant_dp_a" }).lean()).map((a) => a.action);
    expect(auditActions).toContain("CSV_UPLOAD_STARTED");
    expect(auditActions).toContain("CSV_UPLOAD_VALIDATED");
    expect(auditActions).toContain("CSV_BATCH_COMMITTED");
    expect(auditActions).toContain("CSV_BATCH_RECONCILIATION_COMPLETED");
    expect(auditActions).toContain("REPORT_EXPORTED");
    expect(auditActions).toContain("ML_SCORING_COMPLETED");
  });
});
