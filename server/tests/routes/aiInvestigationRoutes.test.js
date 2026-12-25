import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import app from "../../src/app.js";
import * as exceptionInvestigator from "../../src/services/ai/exceptionInvestigator.js";
import * as exceptionService from "../../src/services/exceptions/exceptionService.js";
import * as costGuard from "../../src/services/ai/investigationCostGuard.js";
import { AppError } from "../../src/utils/AppError.js";
import { signUserToken, ROLES } from "../../src/services/auth/tokenService.js";

describe("AI Investigation API Routes (POST /api/exceptions/:exceptionId/investigate)", () => {
  const adminToken = signUserToken({
    userId: "usr_admin_ai_investigate",
    role: ROLES.ADMIN
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("REJECTS unauthenticated access to /api/exceptions/:exceptionId/investigate with 401", async () => {
    const res = await request(app)
      .post("/api/exceptions/EXC-ROUTE-001/investigate")
      .send({ actorId: "test-api-reviewer" });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it("POST /api/exceptions/:exceptionId/investigate should return 200 with analysis data when authenticated", async () => {
    const mockInvestigation = {
      exceptionId: "EXC-ROUTE-001",
      source: "FALLBACK",
      analysis: {
        summary: "Deterministic fallback explanation for test exception.",
        likelyCause: "Payment discrepancy.",
        evidence: ["Expected: 1000 INR", "Actual: 900 INR"],
        recommendedNextStep: "VERIFY_SOURCE_RECORD",
        riskNotes: [],
        aiConfidence: null
      }
    };

    vi.spyOn(exceptionService, "getExceptionById").mockResolvedValue({
      exceptionId: "EXC-ROUTE-001",
      tenantId: "tenant_default"
    });
    vi.spyOn(costGuard, "reserveInvestigationCostSlot").mockResolvedValue({ allowed: true });
    const investigateSpy = vi
      .spyOn(exceptionInvestigator, "investigateException")
      .mockResolvedValue(mockInvestigation);

    const res = await request(app)
      .post("/api/exceptions/EXC-ROUTE-001/investigate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ actorId: "test-api-reviewer" });

    expect(res.status).toBe(200);
    expect(investigateSpy).toHaveBeenCalledWith({
      exceptionId: "EXC-ROUTE-001",
      actorId: "usr_admin_ai_investigate"
    });
    expect(res.body.success).toBe(true);
    expect(res.body.data.exceptionId).toBe("EXC-ROUTE-001");
    expect(res.body.data.source).toBe("FALLBACK");
    expect(res.body.data.analysis.summary).toBe(mockInvestigation.analysis.summary);
    expect(res.body.data.analysis.recommendedNextStep).toBe("VERIFY_SOURCE_RECORD");
  });

  it("POST /api/exceptions/:exceptionId/investigate should return 404 for non-existent exception", async () => {
    vi.spyOn(exceptionService, "getExceptionById").mockRejectedValue(
      AppError.notFound("ExceptionCase not found for exceptionId 'EXC-NONEXISTENT'")
    );
    vi.spyOn(exceptionInvestigator, "investigateException").mockRejectedValue(
      AppError.notFound("ExceptionCase not found for exceptionId 'EXC-NONEXISTENT'")
    );

    const res = await request(app)
      .post("/api/exceptions/EXC-NONEXISTENT/investigate")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ actorId: "test-api-reviewer" });

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });
});
