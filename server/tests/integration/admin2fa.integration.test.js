import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import app from "../../src/app.js";
import { UserAccount, hashPassword } from "../../src/models/UserAccount.js";
import { AuditLog } from "../../src/models/AuditLog.js";
import { InvestigationRateLimit } from "../../src/models/InvestigationRateLimit.js";
import { ROLES } from "../../src/services/auth/tokenService.js";
import { computeHotp, getTotpStep } from "../../src/services/auth/totpService.js";

const TEST_URI =
  process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_admin_2fa";

describe("Priority 3 — Admin RFC 6238 TOTP Two-Factor Authentication (Real MongoDB)", () => {
  const ADMIN_PASS = "AdminStrong#2026";
  const SHOP_PASS = "ShopStrong#2026";

  beforeAll(async () => {
    await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([
      UserAccount.init(),
      AuditLog.init(),
      InvestigationRateLimit.init()
    ]);
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  });

  beforeEach(async () => {
    await Promise.all([
      UserAccount.deleteMany({}),
      AuditLog.deleteMany({}),
      InvestigationRateLimit.deleteMany({})
    ]);

    const adminCred = hashPassword(ADMIN_PASS);
    const shopCred = hashPassword(SHOP_PASS);

    await UserAccount.create([
      {
        userId: "admin_2fa_1",
        email: "admin2fa@reconai.test",
        passwordHash: adminCred.hash,
        passwordSalt: adminCred.salt,
        role: ROLES.ADMIN,
        tenantId: "tenant_2fa",
        isActive: true,
        authVersion: 1
      },
      {
        userId: "shop_2fa_1",
        email: "shop2fa@reconai.test",
        passwordHash: shopCred.hash,
        passwordSalt: shopCred.salt,
        role: ROLES.SHOP,
        tenantId: "tenant_2fa",
        isActive: true,
        authVersion: 1
      }
    ]);
  });

  it("completes full enrollment, blocks missing/invalid/replayed TOTP, supports single-use recovery with session invalidation, rate-limits failures, and blocks non-ADMIN", async () => {
    // 1. Non-ADMIN cannot enroll
    const shopLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "shop2fa@reconai.test", password: SHOP_PASS });
    expect(shopLogin.status).toBe(200);
    const shopEnroll = await request(app)
      .post("/api/auth/2fa/enroll")
      .set("Authorization", `Bearer ${shopLogin.body.data.token}`);
    expect(shopEnroll.status).toBe(403);

    // 2. Admin logs in and enrolls
    const login1 = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS });
    expect(login1.status).toBe(200);
    const token1 = login1.body.data.token;

    const enrollRes = await request(app)
      .post("/api/auth/2fa/enroll")
      .set("Authorization", `Bearer ${token1}`);
    expect(enrollRes.status).toBe(200);
    const { secret, otpAuthUri } = enrollRes.body.data;
    expect(secret).toBeTruthy();
    expect(otpAuthUri).toContain("otpauth://totp/");

    // Secret must be encrypted at rest (not plaintext)
    const rawDoc = await UserAccount.findOne({ userId: "admin_2fa_1" }).lean();
    expect(rawDoc.twoFactor.pendingSecretEnc).toBeTruthy();
    expect(rawDoc.twoFactor.pendingSecretEnc).not.toContain(secret);

    // 3. Verify enrollment with step - 1 so next login can use current step without colliding
    const enrollStep = getTotpStep() - 1;
    const enrollCode = computeHotp(secret, enrollStep);
    const verifyRes = await request(app)
      .post("/api/auth/2fa/verify-enrollment")
      .set("Authorization", `Bearer ${token1}`)
      .send({ totpCode: enrollCode });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.enabled).toBe(true);
    expect(verifyRes.body.data.recoveryCodes).toHaveLength(8);
    const recoveryCode = verifyRes.body.data.recoveryCodes[0];

    // 4. Login without factor -> 401 TWO_FACTOR_REQUIRED
    const missingFactor = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS });
    expect(missingFactor.status).toBe(401);
    expect(missingFactor.body.requires2FA).toBe(true);

    // 5. Replaying enrollment step -> rejected
    const replayEnroll = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, totpCode: enrollCode });
    expect(replayEnroll.status).toBe(401);

    // 6. Valid login with current step succeeds
    const loginStep = getTotpStep();
    const loginCode = computeHotp(secret, loginStep);
    const login2 = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, totpCode: loginCode });
    expect(login2.status).toBe(200);
    const token2 = login2.body.data.token;

    // 7. Replaying same login TOTP code -> rejected
    const replayLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, totpCode: loginCode });
    expect(replayLogin.status).toBe(401);

    // 8. Recovery code works ONCE, invalidates prior sessions (authVersion bumped)
    const recoveryLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, recoveryCode });
    expect(recoveryLogin.status).toBe(200);
    const tokenAfterRecovery = recoveryLogin.body.data.token;

    // Old token invalidated immediately
    const oldMe = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token2}`);
    expect(oldMe.status).toBe(401);

    // Same recovery code rejected on second use
    const recoveryReuse = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, recoveryCode });
    expect(recoveryReuse.status).toBe(401);

    // 9. Rate limiting triggers 429 after repeated invalid attempts
    // (Already recorded 3 failures above: replayEnroll, replayLogin, recoveryReuse)
    const fail4 = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, totpCode: "000000" });
    expect(fail4.status).toBe(401);
    const fail5 = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, totpCode: "000000" });
    expect([401, 429]).toContain(fail5.status);
    const fail6 = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS, totpCode: "000000" });
    expect(fail6.status).toBe(429);

    // 10. Disable 2FA using remaining recovery code & invalidate session
    const disableRes = await request(app)
      .post("/api/auth/2fa/disable")
      .set("Authorization", `Bearer ${tokenAfterRecovery}`)
      .send({ recoveryCode: verifyRes.body.data.recoveryCodes[1] });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.data.sessionsInvalidated).toBe(true);

    const postDisableMe = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${tokenAfterRecovery}`);
    expect(postDisableMe.status).toBe(401);

    // Verify audit trail recorded all key 2FA events
    const actions = (await AuditLog.find({ entityId: "admin_2fa_1" }).lean()).map((a) => a.action);
    expect(actions).toContain("ADMIN_2FA_ENROLLED");
    expect(actions).toContain("ADMIN_2FA_VERIFIED");
    expect(actions).toContain("ADMIN_2FA_FAILED");
    expect(actions).toContain("ADMIN_2FA_RECOVERY_USED");
    expect(actions).toContain("ADMIN_2FA_DISABLED");
  });

  it("restricts login to 2FA_ENROLL_ONLY scope when ADMIN_REQUIRE_2FA=true and admin is unenrolled", async () => {
    const prev = process.env.ADMIN_REQUIRE_2FA;
    process.env.ADMIN_REQUIRE_2FA = "true";
    try {
      const loginRes = await request(app)
        .post("/api/auth/login")
        .send({ email: "admin2fa@reconai.test", password: ADMIN_PASS });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.twoFactorEnrollmentRequired).toBe(true);
      const token = loginRes.body.data.token;

      // Normal API access blocked
      const blocked = await request(app)
        .get("/api/payment-cases")
        .set("Authorization", `Bearer ${token}`);
      expect(blocked.status).toBe(403);

      // Enrollment endpoint permitted
      const enroll = await request(app)
        .post("/api/auth/2fa/enroll")
        .set("Authorization", `Bearer ${token}`);
      expect(enroll.status).toBe(200);
    } finally {
      if (prev === undefined) delete process.env.ADMIN_REQUIRE_2FA;
      else process.env.ADMIN_REQUIRE_2FA = prev;
    }
  });
});
