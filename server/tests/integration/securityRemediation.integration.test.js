import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import app from "../../src/app.js";
import { UserAccount } from "../../src/models/UserAccount.js";
import { AuditLog } from "../../src/models/AuditLog.js";
import { PaymentCase } from "../../src/models/PaymentCase.js";
import { MerchantOrder } from "../../src/models/MerchantOrder.js";
import { GatewayPayment } from "../../src/models/GatewayPayment.js";
import { CustomerClaim } from "../../src/models/CustomerClaim.js";
import { PaymentLifecycleEvent } from "../../src/models/PaymentLifecycleEvent.js";
import { ProviderOperation } from "../../src/models/ProviderOperation.js";
import { ExceptionCase } from "../../src/models/ExceptionCase.js";
import { ReconciliationResult } from "../../src/models/ReconciliationResult.js";
import { InvestigationRateLimit } from "../../src/models/InvestigationRateLimit.js";
import { provisionUserAccount } from "../../src/services/auth/accountService.js";
import { signUserToken, ROLES } from "../../src/services/auth/tokenService.js";
import { createAuditEvent, createAuditEventsBulk, AuditUnavailableError } from "../../src/services/audit/auditService.js";
import { runMultiAgentInvestigation } from "../../src/services/ai/multiAgentInvestigator.js";
import { initDefaultAccounts } from "../../src/services/auth/accountService.js";
import { validateEnv } from "../../src/config/env.js";
import { parseLimitEnv, reserveInvestigationCostSlot } from "../../src/services/ai/investigationCostGuard.js";
import { validateTestDatabaseUri } from "../helpers/testDbGuard.js";

const TEST_URI = process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_security_remediation";

async function provisionAndSign(acct) {
  await provisionUserAccount({
    ...acct,
    password: "TestPassword123!"
  });
  return signUserToken({
    userId: acct.userId,
    role: acct.role,
    tenantId: acct.tenantId ?? null,
    customerId: acct.customerId ?? null,
    scopes: acct.scopes ?? []
  });
}

describe("ReconAI 2.0 Security, Backend & AI Remediation Regression Suite", () => {
  let globalAdminToken;
  let tenantAAdminToken;
  let shopAToken;
  let shopBToken;
  let auditorAToken;
  let globalAuditorToken;
  let customerAToken;
  let customerBToken;

  beforeAll(async () => {
    validateTestDatabaseUri(TEST_URI);
    await mongoose.connect(TEST_URI);
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    const collections = await mongoose.connection.db.collections();
    for (const c of collections) {
      await c.deleteMany({});
    }

    globalAdminToken = await provisionAndSign({
      userId: "usr_global_admin",
      email: "global-admin@test.local",
      role: ROLES.ADMIN,
      tenantId: null,
      scopes: ["GLOBAL_AUDIT"]
    });
    tenantAAdminToken = await provisionAndSign({
      userId: "usr_tenant_a_admin",
      email: "admin-a@test.local",
      role: ROLES.ADMIN,
      tenantId: "tenant_a"
    });
    shopAToken = await provisionAndSign({
      userId: "usr_shop_a",
      email: "shop-a@test.local",
      role: ROLES.SHOP,
      tenantId: "tenant_a"
    });
    shopBToken = await provisionAndSign({
      userId: "usr_shop_b",
      email: "shop-b@test.local",
      role: ROLES.SHOP,
      tenantId: "tenant_b"
    });
    auditorAToken = await provisionAndSign({
      userId: "usr_auditor_a",
      email: "auditor-a@test.local",
      role: ROLES.AUDITOR,
      tenantId: "tenant_a",
      scopes: []
    });
    globalAuditorToken = await provisionAndSign({
      userId: "usr_global_auditor",
      email: "global-auditor@test.local",
      role: ROLES.AUDITOR,
      tenantId: "tenant_a",
      scopes: ["GLOBAL_AUDIT"]
    });
    customerAToken = await provisionAndSign({
      userId: "usr_cust_a",
      email: "cust-a@test.local",
      role: ROLES.CUSTOMER,
      tenantId: "tenant_a",
      customerId: "cust_a"
    });
    customerBToken = await provisionAndSign({
      userId: "usr_cust_b",
      email: "cust-b@test.local",
      role: ROLES.CUSTOMER,
      tenantId: "tenant_a",
      customerId: "cust_b"
    });
  });

  it("1.1 blocks scoped AUDITOR from reading another tenant's audit logs and allows GLOBAL_AUDIT", async () => {
    await createAuditEvent({
      actorType: "SYSTEM",
      actorId: "sys",
      action: "EVIDENCE_CLASSIFIED",
      tenantId: "tenant_a",
      entityType: "PaymentCase",
      entityId: "CASE-A"
    });
    const evB = await createAuditEvent({
      actorType: "SYSTEM",
      actorId: "sys",
      action: "EVIDENCE_CLASSIFIED",
      tenantId: "tenant_b",
      entityType: "PaymentCase",
      entityId: "CASE-B"
    });

    // Scoped auditor without tenantId gets ONLY tenant_a logs
    const resOwn = await request(app)
      .get("/api/audit")
      .set("Authorization", `Bearer ${auditorAToken}`);
    expect(resOwn.status).toBe(200);
    expect(resOwn.body.data.logs.every((l) => l.tenantId === "tenant_a")).toBe(true);

    // Scoped auditor trying ?tenantId=tenant_b gets 403
    const resCross = await request(app)
      .get("/api/audit?tenantId=tenant_b")
      .set("Authorization", `Bearer ${auditorAToken}`);
    expect(resCross.status).toBe(403);

    // Scoped auditor trying single event from tenant_b gets 404 (no existence oracle)
    const resSingle = await request(app)
      .get(`/api/audit/${evB.eventId}`)
      .set("Authorization", `Bearer ${auditorAToken}`);
    expect(resSingle.status).toBe(404);

    // Global auditor can read tenant_b
    const resGlobal = await request(app)
      .get("/api/audit?tenantId=tenant_b")
      .set("Authorization", `Bearer ${globalAuditorToken}`);
    expect(resGlobal.status).toBe(200);
    expect(resGlobal.body.data.logs.some((l) => l.entityId === "CASE-B")).toBe(true);

    // SHOP and CUSTOMER blocked (403)
    expect((await request(app).get("/api/audit").set("Authorization", `Bearer ${shopAToken}`)).status).toBe(403);
    expect((await request(app).get("/api/audit").set("Authorization", `Bearer ${customerAToken}`)).status).toBe(403);
  });

  it("1.2 restricts GET /api/payment-events strictly to own cases/payments for CUSTOMER", async () => {
    await PaymentCase.create([
      {
        caseId: "CASE-CUST-A",
        tenantId: "tenant_a",
        customerId: "cust_a",
        merchantOrderId: "ord_ca",
        gatewayPaymentId: "pay_ca",
        discrepancyCategory: "STATUS_MISMATCH"
      },
      {
        caseId: "CASE-CUST-B",
        tenantId: "tenant_a",
        customerId: "cust_b",
        merchantOrderId: "ord_cb",
        gatewayPaymentId: "pay_cb",
        discrepancyCategory: "STATUS_MISMATCH"
      }
    ]);
    await PaymentLifecycleEvent.create([
      {
        eventId: "evt_ca",
        tenantId: "tenant_a",
        caseId: "CASE-CUST-A",
        merchantOrderId: "ord_ca",
        gatewayPaymentId: "pay_ca",
        sourceSystem: "GATEWAY_WEBHOOK",
        normalizedEventType: "PAYMENT_CAPTURED",
        deduplicationKey: "k_ca",
        payloadFingerprint: "fp_ca"
      },
      {
        eventId: "evt_cb",
        tenantId: "tenant_a",
        caseId: "CASE-CUST-B",
        merchantOrderId: "ord_cb",
        gatewayPaymentId: "pay_cb",
        sourceSystem: "GATEWAY_WEBHOOK",
        normalizedEventType: "PAYMENT_CAPTURED",
        deduplicationKey: "k_cb",
        payloadFingerprint: "fp_cb"
      }
    ]);

    const listRes = await request(app)
      .get("/api/payment-events")
      .set("Authorization", `Bearer ${customerAToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.map((e) => e.eventId)).toEqual(["evt_ca"]);

    const crossCaseRes = await request(app)
      .get("/api/payment-events/case/CASE-CUST-B")
      .set("Authorization", `Bearer ${customerAToken}`);
    expect(crossCaseRes.status).toBe(404);

    const crossPayRes = await request(app)
      .get("/api/payment-events/payment/pay_cb")
      .set("Authorization", `Bearer ${customerAToken}`);
    expect(crossPayRes.status).toBe(404);
  });

  it("1.3 blocks SHOP_B mutations on legacy routes and overrides spoofed actorId", async () => {
    expect(
      (await request(app).post("/api/reconciliation/runs").set("Authorization", `Bearer ${shopBToken}`).send({ name: "x", sourceMode: "SYNTHETIC" })).status
    ).toBe(403);
    expect(
      (await request(app).post("/api/finance-controller/run").set("Authorization", `Bearer ${shopBToken}`).send({ name: "x", sourceMode: "SYNTHETIC" })).status
    ).toBe(403);
    expect(
      (await request(app).post("/api/razorpay/sync/payments").set("Authorization", `Bearer ${shopBToken}`).send({})).status
    ).toBe(403);

    await ReconciliationResult.create({
      resultId: "RES-SPOOF-1",
      runId: "RUN-SPOOF-1",
      merchantOrderId: "ORD-SPOOF-1",
      classification: "AMOUNT_MISMATCH",
      confidence: 0.8,
      requiresReview: true,
      resolutionStatus: "OPEN"
    });
    await ExceptionCase.create({
      exceptionId: "EXC-SPOOF-1",
      tenantId: "tenant_a",
      runId: "RUN-SPOOF-1",
      resultId: "RES-SPOOF-1",
      merchantOrderId: "ORD-SPOOF-1",
      type: "AMOUNT_MISMATCH",
      severity: "HIGH",
      title: "Spoof test",
      deterministicExplanation: "Amount mismatch",
      status: "OPEN"
    });

    expect(
      (await request(app).post("/api/exceptions/EXC-SPOOF-1/investigate").set("Authorization", `Bearer ${shopBToken}`).send({ actorId: "SPOOFED" })).status
    ).toBe(403);

    const decRes = await request(app)
      .patch("/api/exceptions/EXC-SPOOF-1/decision")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({ decision: "KEEP_EXCEPTION", resolutionNotes: "Verifying actor identity", actorId: "SPOOFED_ADMIN" });
    expect(decRes.status).toBe(200);

    const audit = await AuditLog.findOne({ action: "HUMAN_DECISION", entityId: "EXC-SPOOF-1" }).lean();
    expect(audit.actorId).toBe("usr_global_admin");
    expect(audit.tenantId).toBe("tenant_a");
  });

  it("1.5 protects Case 22 from Safe Hold bypass via PATCH /api/payment-cases/:caseId/safe-hold", async () => {
    await PaymentCase.create({
      caseId: "CASE-22-LOCK",
      tenantId: "tenant_a",
      orderStatus: "ORDER_CANCELLED",
      captureStatus: "CAPTURE_CAPTURED",
      discrepancyCategory: "CANCELLED_ORDER_CAPTURED",
      resolutionCaseStatus: "CASE_SAFE_HOLD",
      isSafeHold: true,
      safeHoldCode: "LATE_CAPTURE_CANCELLED_ORDER",
      safeHoldReason: "late capture on a cancelled order: held, no automatic refund or reopen"
    });

    const clearRes = await request(app)
      .patch("/api/payment-cases/CASE-22-LOCK/safe-hold")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({ isSafeHold: false, safeHoldCode: "NONE" });
    expect(clearRes.status).toBe(409);
    expect(clearRes.body.error.code).toBe("CASE_22_SAFE_HOLD_IMMUTABLE");

    const overwriteCodeRes = await request(app)
      .patch("/api/payment-cases/CASE-22-LOCK/safe-hold")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({ isSafeHold: true, safeHoldCode: "GENERAL_SAFE_HOLD", safeHoldReason: "trying to overwrite" });
    expect(overwriteCodeRes.status).toBe(409);

    const afterDoc = await PaymentCase.findOne({ caseId: "CASE-22-LOCK" }).lean();
    expect(afterDoc.isSafeHold).toBe(true);
    expect(afterDoc.safeHoldCode).toBe("LATE_CAPTURE_CANCELLED_ORDER");
  });

  it("1.6 fails closed when JWT references a missing account in connected MongoDB", async () => {
    const ghostToken = signUserToken({
      userId: "usr_nonexistent_ghost",
      role: ROLES.ADMIN,
      tenantId: null
    });
    const res = await request(app)
      .get("/api/payment-cases")
      .set("Authorization", `Bearer ${ghostToken}`);
    expect(res.status).toBe(401);
  });

  it("1.7 rejects invalid AuditLog enums even in test mode, preserves bulk tenantId, and validates kill-switch boolean", async () => {
    await expect(
      createAuditEvent({
        actorType: "WORKER",
        actorId: "test",
        action: "DATA_IMPORTED",
        entityType: "Test",
        entityId: "t1"
      })
    ).rejects.toThrow(AuditUnavailableError);

    await createAuditEventsBulk([
      {
        actorType: "RULE_ENGINE",
        actorId: "engine",
        action: "MATCH_CREATED",
        entityType: "ReconciliationResult",
        entityId: "res_bulk_1",
        tenantId: "tenant_a"
      }
    ]);
    const bulkDoc = await AuditLog.findOne({ entityId: "res_bulk_1" }).lean();
    expect(bulkDoc.tenantId).toBe("tenant_a");

    // Reject string "false" on kill-switch
    const badBool = await request(app)
      .post("/api/orchestration/kill-switch")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({ active: "false", reason: "invalid string" });
    expect(badBool.status).toBe(400);

    // Valid boolean persists real audit event
    const okBool = await request(app)
      .post("/api/orchestration/kill-switch")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({ active: true, reason: "valid engage" });
    expect(okBool.status).toBe(200);
    const ksAudit = await AuditLog.findOne({
      action: "ORCHESTRATOR_KILL_SWITCH_ENGAGED",
      entityId: "kill-switch"
    }).lean();
    expect(ksAudit).toBeTruthy();
    expect(ksAudit.actorType).toBe("HUMAN");
  });

  it("1.8 & 1.9 honor GLOBAL_AUDIT scope on /claims and isolate tenant-scoped ADMIN", async () => {
    await PaymentCase.create({
      caseId: "CASE-B-ONLY",
      tenantId: "tenant_b",
      discrepancyCategory: "STATUS_MISMATCH"
    });

    // Global auditor (scopes: ["GLOBAL_AUDIT"], no isGlobalAudit flag) accesses tenant_b claims
    const gaRes = await request(app)
      .get("/api/payment-cases/CASE-B-ONLY/claims")
      .set("Authorization", `Bearer ${globalAuditorToken}`);
    expect(gaRes.status).toBe(200);
    const gaAudit = await AuditLog.findOne({ action: "GLOBAL_AUDIT_ACCESSED", entityId: "CASE-B-ONLY" }).lean();
    expect(gaAudit).toBeTruthy();

    // Tenant-scoped ADMIN (tenant_a) cannot classify tenant_b's case
    const taRes = await request(app)
      .post("/api/payment-cases/CASE-B-ONLY/classify")
      .set("Authorization", `Bearer ${tenantAAdminToken}`)
      .send({});
    expect(taRes.status).toBe(404);
  });

  it("1.10 checks idempotency before rate limit, enforces atomic limits, and saves gatewayPaymentId", async () => {
    process.env.CLAIM_RATE_LIMIT_HOURLY = "5";
    process.env.CLAIM_RATE_LIMIT_DAILY = "20";

    // Seed order + payment + existing case missing gatewayPaymentId with DEBIT_REPORTED already set
    await MerchantOrder.create({
      merchantOrderId: "ord_link_1",
      tenantId: "tenant_a",
      customerId: "cust_a",
      amountPaise: 50000,
      currency: "INR",
      orderStatus: "ORDER_PENDING",
      status: "CREATED",
      importBatchId: "b1"
    });
    await GatewayPayment.create({
      gatewayPaymentId: "pay_link_1",
      merchantOrderId: "ord_link_1",
      tenantId: "tenant_a",
      customerId: "cust_a",
      amountPaise: 50000,
      currency: "INR",
      status: "CREATED",
      importBatchId: "b1"
    });
    await PaymentCase.create({
      caseId: "CASE-LINK-1",
      tenantId: "tenant_a",
      customerId: "cust_a",
      merchantOrderId: "ord_link_1",
      gatewayPaymentId: null,
      customerDebitStatus: "DEBIT_REPORTED",
      discrepancyCategory: "STATUS_MISMATCH"
    });

    const first = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${customerAToken}`)
      .set("Idempotency-Key", "rem_idem_key_0001")
      .send({ claimType: "DEBIT_NOT_CONFIRMED", reference: "ord_link_1", description: "first" });
    expect(first.status).toBe(201);

    const updatedCase = await PaymentCase.findOne({ caseId: "CASE-LINK-1" }).lean();
    expect(updatedCase.gatewayPaymentId).toBe("pay_link_1");

    let lastKey = "";
    for (let i = 2; i <= 5; i++) {
      lastKey = `rem_idem_key_000${i}`;
      const r = await request(app)
        .post("/api/claims")
        .set("Authorization", `Bearer ${customerAToken}`)
        .set("Idempotency-Key", lastKey)
        .send({ claimType: "DEBIT_NOT_CONFIRMED", reference: "unknown_ref", description: `claim ${i}` });
      expect(r.status).toBe(201);
    }

    // Retrying the 5th claim with same key MUST return 200, NOT 429
    const retryRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${customerAToken}`)
      .set("Idempotency-Key", lastKey)
      .send({ claimType: "DEBIT_NOT_CONFIRMED", reference: "unknown_ref", description: "claim 5" });
    expect(retryRes.status).toBe(200);

    // 6th NEW claim MUST return 429
    const sixthRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${customerAToken}`)
      .set("Idempotency-Key", "rem_idem_key_0006")
      .send({ claimType: "DEBIT_NOT_CONFIRMED", reference: "unknown_ref", description: "claim 6" });
    expect(sixthRes.status).toBe(429);

    delete process.env.CLAIM_RATE_LIMIT_HOURLY;
    delete process.env.CLAIM_RATE_LIMIT_DAILY;
  });

  it("2.1 & 2.2 runMultiAgentInvestigation uses live Gemini contract & passes actorId cleanly", async () => {
    await PaymentCase.create({
      caseId: "CASE-AI-LIVE",
      tenantId: "tenant_a",
      merchantOrderId: "ord_ai_1",
      orderStatus: "ORDER_CREATED",
      captureStatus: "CAPTURE_CAPTURED",
      discrepancyCategory: "STATUS_MISMATCH"
    });

    const mockClient = {
      models: {
        generateContent: async ({ config }) => {
          const si = config?.systemInstruction || "";
          if (si.includes("CUSTOMER_AI")) {
            return { text: JSON.stringify({ perspective: "Live customer synthesis", status: "COMPLETED", citedEvidenceIds: [] }) };
          }
          if (si.includes("SHOP_AI")) {
            return { text: JSON.stringify({ perspective: "Live shop synthesis", orderStatusObserved: "ORDER_CREATED", status: "COMPLETED", citedEvidenceIds: [] }) };
          }
          if (si.includes("INVESTIGATOR_AI")) {
            return { text: JSON.stringify({ reasoningSummary: "Live investigator reasoning", deterministicScenarioRef: "CASE_6", status: "COMPLETED", citedEvidenceIds: [] }) };
          }
          return {
            text: JSON.stringify({
              suggestedNextStep: "ADVISORY_SAFE_HOLD_FOR_HUMAN_REVIEW",
              proposalSummary: "Live planner summary",
              proposalReasoning: "Live planner reasoning",
              status: "PROPOSAL_GENERATED",
              citedEvidenceIds: []
            })
          };
        }
      }
    };

    const run = await runMultiAgentInvestigation({
      caseId: "CASE-AI-LIVE",
      tenantId: "tenant_a",
      actorId: "usr_global_admin",
      actorRole: ROLES.ADMIN,
      _aiClient: mockClient
    });

    expect(run.modelUsed).not.toBe("FALLBACK_DETERMINISTIC");
    expect(run.customerPerspective.perspective).toBe("Live customer synthesis");
    expect(run.investigatorFindings.reasoningSummary).toBe("Live investigator reasoning");
    expect(run.resolutionProposal.proposalSummary).toBe("Live planner summary");
    expect(run.resolutionProposal.isExecutable).toBe(false);

    const audit = await AuditLog.findOne({ action: "AI_INVESTIGATION_COMPLETED", entityId: run.investigationId }).lean();
    expect(audit.actorId).toBe("usr_global_admin");
    expect(audit.tenantId).toBe("tenant_a");
  });

  it("2.3 enforces strict cost-guard env validation (0 allowed, invalid rejected) & atomic concurrency", async () => {
    process.env.INVESTIGATION_LIMIT_ADMIN_HOURLY = "0";
    expect(parseLimitEnv("INVESTIGATION_LIMIT_ADMIN_HOURLY", 10)).toBe(0);
    await expect(
      reserveInvestigationCostSlot({ adminId: "adm_0", tenantId: "t0" })
    ).rejects.toMatchObject({ statusCode: 429 });

    process.env.INVESTIGATION_LIMIT_ADMIN_HOURLY = "invalid";
    expect(() => parseLimitEnv("INVESTIGATION_LIMIT_ADMIN_HOURLY", 10)).toThrow(/Invalid cost guard configuration/);

    // Atomic concurrency: limit = 2, fire 5 concurrent calls -> strictly 2 succeed, 3 rejected 429
    process.env.INVESTIGATION_LIMIT_ADMIN_HOURLY = "2";
    process.env.INVESTIGATION_LIMIT_ADMIN_DAILY = "10";
    process.env.INVESTIGATION_LIMIT_TENANT_HOURLY = "10";
    process.env.INVESTIGATION_LIMIT_TENANT_DAILY = "20";

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => reserveInvestigationCostSlot({ adminId: "adm_race", tenantId: "t_race" }))
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled").length;
    const rejected429 = results.filter((r) => r.status === "rejected" && r.reason?.statusCode === 429).length;
    expect(fulfilled).toBe(2);
    expect(rejected429).toBe(3);

    delete process.env.INVESTIGATION_LIMIT_ADMIN_HOURLY;
    delete process.env.INVESTIGATION_LIMIT_ADMIN_DAILY;
    delete process.env.INVESTIGATION_LIMIT_TENANT_HOURLY;
    delete process.env.INVESTIGATION_LIMIT_TENANT_DAILY;
  });

  it("2.4, 2.6, 2.7, 3.6 & 3.11 validate pagination, recheck case binding, service-token expiry, isStale & classify actorId", async () => {
    await PaymentCase.create({
      caseId: "CASE-FRESH-1",
      tenantId: "tenant_a",
      orderStatus: "ORDER_CREATED",
      captureStatus: "CAPTURE_CAPTURED",
      discrepancyCategory: "STATUS_MISMATCH"
    });
    await ProviderOperation.create({
      operationId: "OP-A-1",
      tenantId: "tenant_a",
      caseId: "CASE-OTHER",
      gatewayPaymentId: "pay_op_1",
      operationType: "REFUND",
      amountPaise: 1000,
      currency: "INR",
      provider: "RAZORPAY",
      idempotencyKey: "op_idem_1",
      requestPayloadHash: "hash_op_1",
      initiatedBy: "usr_global_admin"
    });

    // 2.4 invalid pagination returns clean integers
    const pgRes = await request(app)
      .get("/api/payment-cases?page=abc&limit=0")
      .set("Authorization", `Bearer ${globalAdminToken}`);
    expect(pgRes.status).toBe(200);
    expect(pgRes.body.data.pagination.page).toBe(1);
    expect(pgRes.body.data.pagination.limit).toBe(50);

    // 2.6 mismatched caseId on recheck returns 404
    const recheckRes = await request(app)
      .post("/api/payment-cases/CASE-FRESH-1/provider/operations/OP-A-1/recheck")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({});
    expect(recheckRes.status).toBe(404);

    // 2.7 arbitrary service token expiry rejected
    const badExpRes = await request(app)
      .post("/api/auth/service-token")
      .send({ serviceId: "svc_x", clientSecret: "y", expiresIn: "365d" });
    expect(badExpRes.status).toBe(400);

    // 3.6 & 3.11 classify records real actor sub & GET classification returns explicit isStale
    const clsPost = await request(app)
      .post("/api/payment-cases/CASE-FRESH-1/classify")
      .set("Authorization", `Bearer ${globalAdminToken}`)
      .send({});
    expect(clsPost.status).toBe(200);
    expect(clsPost.body.data.isStale).toBe(false);

    const clsAudit = await AuditLog.findOne({ action: "EVIDENCE_CLASSIFIED", entityId: "CASE-FRESH-1" }).lean();
    expect(clsAudit.actorId).toBe("usr_global_admin");

    const clsGet = await request(app)
      .get("/api/payment-cases/CASE-FRESH-1/classification")
      .set("Authorization", `Bearer ${globalAdminToken}`);
    expect(clsGet.status).toBe(200);
    expect(clsGet.body.data.isStale).toBe(false);

    // Mutate material state -> classification must now report isStale: true
    await PaymentCase.updateOne({ caseId: "CASE-FRESH-1" }, { $set: { orderStatus: "ORDER_CANCELLED" } });
    const clsStale = await request(app)
      .get("/api/payment-cases/CASE-FRESH-1/classification")
      .set("Authorization", `Bearer ${globalAdminToken}`);
    expect(clsStale.status).toBe(200);
    expect(clsStale.body.data.isStale).toBe(true);
  });

  it("refuses default global ADMIN account seeding in production and defaults DEMO_MODE to false", async () => {
    const prodEnv = validateEnv({
      NODE_ENV: "production",
      MONGODB_URI: "mongodb://127.0.0.1:27017/reconai_prod_check",
      JWT_SECRET: "prod-jwt-secret-key-at-least-32-chars-x1!",
      SERVICE_TOKEN_SECRET: "prod-service-secret-key-at-least-32-chars-x2!",
      POLICY_TOKEN_SECRET: "prod-policy-secret-key-at-least-32-chars-x3!"
    });
    expect(prodEnv.DEMO_MODE).toBe(false);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(initDefaultAccounts()).rejects.toMatchObject({ statusCode: 403 });
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});
