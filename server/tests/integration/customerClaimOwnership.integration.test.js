import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import app from "../../src/app.js";
import { UserAccount, hashPassword } from "../../src/models/UserAccount.js";
import { MerchantOrder } from "../../src/models/MerchantOrder.js";
import { GatewayPayment } from "../../src/models/GatewayPayment.js";
import { PaymentCase } from "../../src/models/PaymentCase.js";
import { CustomerClaim } from "../../src/models/CustomerClaim.js";
import { PaymentLifecycleEvent } from "../../src/models/PaymentLifecycleEvent.js";
import { AuditLog } from "../../src/models/AuditLog.js";
import { InvestigationRateLimit } from "../../src/models/InvestigationRateLimit.js";
import { signUserToken, ROLES } from "../../src/services/auth/tokenService.js";

const TEST_URI =
  process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_claim_ownership";

describe("Priority 2 — Customer ID Claim Linking & Authenticated Ownership (Real MongoDB)", () => {
  const TENANT_A = "tenant_own_a";
  const TENANT_B = "tenant_own_b";
  let adminAToken;
  let globalAdminToken;
  let shopAToken;
  let custA1Token;
  let custA2Token;
  let custB1Token;

  beforeAll(async () => {
    await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([
      UserAccount.init(),
      MerchantOrder.init(),
      GatewayPayment.init(),
      PaymentCase.init(),
      CustomerClaim.init(),
      AuditLog.init(),
      InvestigationRateLimit.init()
    ]);

    const { hash, salt } = hashPassword("StrongPass#2026");
    const users = [
      { userId: "usr_admin_a", email: "admin.a@own.test", role: ROLES.ADMIN, tenantId: TENANT_A, customerId: null },
      { userId: "usr_admin_global", email: "admin.g@own.test", role: ROLES.ADMIN, tenantId: null, customerId: null },
      { userId: "usr_shop_a", email: "shop.a@own.test", role: ROLES.SHOP, tenantId: TENANT_A, customerId: null },
      { userId: "usr_cust_a1", email: "c1.a@own.test", role: ROLES.CUSTOMER, tenantId: TENANT_A, customerId: "cust_a1" },
      { userId: "usr_cust_a2", email: "c2.a@own.test", role: ROLES.CUSTOMER, tenantId: TENANT_A, customerId: "cust_a2" },
      { userId: "usr_cust_b1", email: "c1.b@own.test", role: ROLES.CUSTOMER, tenantId: TENANT_B, customerId: "cust_b1" }
    ];

    for (const u of users) {
      await UserAccount.findOneAndUpdate(
        { userId: u.userId },
        { ...u, passwordHash: hash, passwordSalt: salt, isActive: true, authVersion: 1 },
        { upsert: true }
      );
    }

    adminAToken = signUserToken({ userId: "usr_admin_a", role: ROLES.ADMIN, tenantId: TENANT_A, authVersion: 1 });
    globalAdminToken = signUserToken({ userId: "usr_admin_global", role: ROLES.ADMIN, tenantId: null, authVersion: 1 });
    shopAToken = signUserToken({ userId: "usr_shop_a", role: ROLES.SHOP, tenantId: TENANT_A, authVersion: 1 });
    custA1Token = signUserToken({ userId: "usr_cust_a1", role: ROLES.CUSTOMER, tenantId: TENANT_A, customerId: "cust_a1", authVersion: 1 });
    custA2Token = signUserToken({ userId: "usr_cust_a2", role: ROLES.CUSTOMER, tenantId: TENANT_A, customerId: "cust_a2", authVersion: 1 });
    custB1Token = signUserToken({ userId: "usr_cust_b1", role: ROLES.CUSTOMER, tenantId: TENANT_B, customerId: "cust_b1", authVersion: 1 });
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
      CustomerClaim.collection.deleteMany({}),
      PaymentLifecycleEvent.deleteMany({}),
      InvestigationRateLimit.deleteMany({})
    ]);
  });

  it("rejects unauthorized, SHOP, CUSTOMER callers, forged body tenantId, and global admin without X-Tenant-Id", async () => {
    const payload = {
      merchantOrderId: "ORD_OWN_001",
      customerId: "cust_a1",
      amountPaise: 50000
    };

    expect((await request(app).post("/api/orders").send(payload)).status).toBe(401);
    expect((await request(app).post("/api/orders").set("Authorization", `Bearer ${shopAToken}`).send(payload)).status).toBe(403);
    expect((await request(app).post("/api/orders").set("Authorization", `Bearer ${custA1Token}`).send(payload)).status).toBe(403);
    expect((await request(app).post("/api/orders").set("Authorization", `Bearer ${adminAToken}`).send({ ...payload, tenantId: TENANT_B })).status).toBe(400);
    expect((await request(app).post("/api/orders").set("Authorization", `Bearer ${adminAToken}`).set("X-Tenant-Id", TENANT_B).send(payload)).status).toBe(403);
    expect((await request(app).post("/api/orders").set("Authorization", `Bearer ${globalAdminToken}`).send(payload)).status).toBe(400);
    expect((await request(app).post("/api/orders").set("Authorization", `Bearer ${globalAdminToken}`).set("X-Tenant-Id", "unassigned_provider_quarantine").send(payload)).status).toBe(400);
  });

  it("links authenticated order + payment ownership and allows only the owning customer to link a claim", async () => {
    // 1. Authenticated admin creates order bound to cust_a1
    const orderRes = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        merchantOrderId: "ORD_OWN_LINK_1",
        customerId: "cust_a1",
        amountPaise: 120000,
        status: "PENDING"
      });
    expect(orderRes.status).toBe(201);
    expect(orderRes.body.data.tenantId).toBe(TENANT_A);
    expect(orderRes.body.data.customerId).toBe("cust_a1");

    // 2. Link payment inherits tenantId & customerId strictly from order
    const payRes = await request(app)
      .post("/api/orders/ORD_OWN_LINK_1/link-payment")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        gatewayPaymentId: "pay_own_link_1",
        amountPaise: 120000,
        status: "CAPTURED"
      });
    expect(payRes.status).toBe(201);
    expect(payRes.body.data.customerId).toBe("cust_a1");

    // 3. Correct customer accesses order -> 200; wrong customer & cross-tenant -> 404
    expect((await request(app).get("/api/orders/ORD_OWN_LINK_1").set("Authorization", `Bearer ${custA1Token}`)).status).toBe(200);
    expect((await request(app).get("/api/orders/ORD_OWN_LINK_1").set("Authorization", `Bearer ${custA2Token}`)).status).toBe(404);
    expect((await request(app).get("/api/orders/ORD_OWN_LINK_1").set("Authorization", `Bearer ${custB1Token}`)).status).toBe(404);

    // 4. Owning customer submits claim -> LINKED internally, generic RECEIVED externally
    const claimBody = {
      claimType: "DEBIT_NOT_CONFIRMED",
      reference: "ORD_OWN_LINK_1",
      claimedAmountPaise: 120000,
      description: "Amount debited from my bank account."
    };
    const ownClaimRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${custA1Token}`)
      .set("Idempotency-Key", "idem_own_cust_a1_001")
      .send(claimBody);
    expect(ownClaimRes.status).toBe(201);
    expect(Object.keys(ownClaimRes.body).sort()).toEqual(["claimId", "receivedAt", "status"]);

    const storedOwn = await CustomerClaim.findOne({ claimId: ownClaimRes.body.claimId }).lean();
    expect(storedOwn.linkStatus).toBe("LINKED");
    expect(storedOwn.linkedCaseId).toBeTruthy();

    const linkedCase = await PaymentCase.findOne({ caseId: storedOwn.linkedCaseId }).lean();
    expect(linkedCase.tenantId).toBe(TENANT_A);
    expect(linkedCase.customerId).toBe("cust_a1");

    // 5. Idempotency: same key + same body -> 200; same key + altered body -> 409
    const replayRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${custA1Token}`)
      .set("Idempotency-Key", "idem_own_cust_a1_001")
      .send(claimBody);
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.claimId).toBe(ownClaimRes.body.claimId);

    const conflictRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${custA1Token}`)
      .set("Idempotency-Key", "idem_own_cust_a1_001")
      .send({ ...claimBody, description: "Different description!" });
    expect(conflictRes.status).toBe(409);

    // 6. Different customer in SAME tenant -> UNLINKED with identical external shape (no oracle!)
    const otherCustRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${custA2Token}`)
      .set("Idempotency-Key", "idem_other_cust_a2_001")
      .send(claimBody);
    expect(otherCustRes.status).toBe(201);
    expect(Object.keys(otherCustRes.body).sort()).toEqual(["claimId", "receivedAt", "status"]);

    const storedOther = await CustomerClaim.findOne({ claimId: otherCustRes.body.claimId }).lean();
    expect(storedOther.linkStatus).toBe("UNLINKED");
    expect(storedOther.linkedCaseId).toBeNull();

    // 7. Cross-tenant customer -> UNLINKED (no oracle!)
    const crossTenantRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${custB1Token}`)
      .set("Idempotency-Key", "idem_cross_cust_b1_001")
      .send(claimBody);
    expect(crossTenantRes.status).toBe(201);
    const storedCross = await CustomerClaim.findOne({ claimId: crossTenantRes.body.claimId }).lean();
    expect(storedCross.linkStatus).toBe("UNLINKED");
    expect(storedCross.linkedCaseId).toBeNull();
  });

  it("keeps legacy orders with missing customerId safely UNLINKED and blocks link-payment", async () => {
    await MerchantOrder.create({
      merchantOrderId: "ORD_NO_CUST_1",
      tenantId: TENANT_A,
      customerId: null,
      amountPaise: 50000,
      status: "PAID",
      source: "CSV"
    });

    const linkRes = await request(app)
      .post("/api/orders/ORD_NO_CUST_1/link-payment")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        gatewayPaymentId: "pay_no_cust_1",
        amountPaise: 50000,
        status: "CAPTURED"
      });
    expect(linkRes.status).toBe(409);

    const claimRes = await request(app)
      .post("/api/claims")
      .set("Authorization", `Bearer ${custA1Token}`)
      .set("Idempotency-Key", "idem_missing_owner_001")
      .send({
        claimType: "DEBIT_NOT_CONFIRMED",
        reference: "ORD_NO_CUST_1",
        claimedAmountPaise: 50000,
        description: "Checking legacy order without customerId."
      });
    expect(claimRes.status).toBe(201);
    const stored = await CustomerClaim.findOne({ claimId: claimRes.body.claimId }).lean();
    expect(stored.linkStatus).toBe("UNLINKED");
    expect(stored.linkedCaseId).toBeNull();
  });
});
