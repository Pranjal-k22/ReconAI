import { describe, it, expect } from "vitest";
import { evaluateResolutionPolicy } from "../../src/services/policy/resolutionPolicyEvaluator.js";

describe("Guard 8: Rolling 24-hour cumulative refund limit semantics", () => {
  const TENANT_ID = "tenant_truth_01";
  const CASE_ID = "CASE-LIMIT-TRUTH-01";

  const baseValidEvidence = {
    paymentCase: {
      caseId: CASE_ID,
      tenantId: TENANT_ID,
      orderStatus: "ORDER_CREATED",
      captureStatus: "CAPTURE_NONE",
      resolutionCaseStatus: "CASE_DETECTED",
      discrepancyCategory: "STATUS_MISMATCH"
    },
    gatewayPayment: {
      gatewayPaymentId: "pay_limit_01",
      tenantId: TENANT_ID,
      status: "CAPTURED",
      amountPaise: 500000,
      currency: "INR"
    },
    merchantOrder: {
      merchantOrderId: "order_limit_01",
      tenantId: TENANT_ID,
      amountPaise: 500000,
      currency: "INR",
      status: "ORDER_CREATED"
    },
    refundRecords: []
  };

  it("blocks a refund when rolling 24h cumulative refunds plus target exceeds maxCumulativeRefundPaise", () => {
    const result = evaluateResolutionPolicy({
      tenantId: TENANT_ID,
      caseId: CASE_ID,
      actorId: "admin_user",
      actorRole: "ADMIN",
      proposedActionType: "REQUEST_REFUND",
      amountPaise: 30000,
      currency: "INR",
      authoritativeEvidence: baseValidEvidence,
      policyConfig: {
        currency: "INR",
        maxSingleRefundPaise: 50000,
        maxCumulativeRefundPaise: 100000,
        currentCumulativeDailyPaise: 75000
      }
    });

    expect(result.outcomeStatus).toBe("REJECTED_BY_POLICY");
    expect(result.appliedRuleIds).toContain("R_REFUND_EXCEEDS_CUMULATIVE_LIMIT");
    expect(result.appliedRuleIds).not.toContain("R_REFUND_EXCEEDS_SINGLE_LIMIT");
  });

  it("allows a refund when rolling 24h cumulative refunds plus target equals maxCumulativeRefundPaise exactly", () => {
    const result = evaluateResolutionPolicy({
      tenantId: TENANT_ID,
      caseId: CASE_ID,
      actorId: "admin_user",
      actorRole: "ADMIN",
      proposedActionType: "REQUEST_REFUND",
      amountPaise: 25000,
      currency: "INR",
      authoritativeEvidence: baseValidEvidence,
      policyConfig: {
        currency: "INR",
        maxSingleRefundPaise: 50000,
        maxCumulativeRefundPaise: 100000,
        currentCumulativeDailyPaise: 75000
      }
    });

    expect(result.outcomeStatus).toBe("ELIGIBLE_FOR_SIMULATION");
    expect(result.appliedRuleIds).toContain("R_REFUND_ELIGIBLE_FOR_SIMULATION");
  });

  it("fails closed with INSUFFICIENT_EVIDENCE when currentCumulativeDailyPaise is missing or invalid", () => {
    const cases = [
      undefined,
      null,
      -1,
      "0",
      NaN,
      Infinity,
      100.5,
      Number.MAX_SAFE_INTEGER + 10
    ];

    for (const badVal of cases) {
      const result = evaluateResolutionPolicy({
        tenantId: TENANT_ID,
        caseId: CASE_ID,
        actorId: "admin_user",
        actorRole: "ADMIN",
        proposedActionType: "REQUEST_REFUND",
        amountPaise: 10000,
        currency: "INR",
        authoritativeEvidence: baseValidEvidence,
        policyConfig: {
          currency: "INR",
          maxSingleRefundPaise: 50000,
          maxCumulativeRefundPaise: 100000,
          currentCumulativeDailyPaise: badVal
        }
      });

      expect(result.outcomeStatus).toBe("INSUFFICIENT_EVIDENCE");
      expect(result.appliedRuleIds).toContain("R_CUMULATIVE_REFUND_DATA_UNAVAILABLE_FAIL_CLOSED");
    }
  });

  it("rejects without integer overflow when cumulative + target exceeds MAX_SAFE_INTEGER", () => {
    const result = evaluateResolutionPolicy({
      tenantId: TENANT_ID,
      caseId: CASE_ID,
      actorId: "admin_user",
      actorRole: "ADMIN",
      proposedActionType: "REQUEST_REFUND",
      amountPaise: 50000,
      currency: "INR",
      authoritativeEvidence: baseValidEvidence,
      policyConfig: {
        currency: "INR",
        maxSingleRefundPaise: 100000,
        maxCumulativeRefundPaise: Number.MAX_SAFE_INTEGER,
        currentCumulativeDailyPaise: Number.MAX_SAFE_INTEGER - 10
      }
    });

    expect(result.outcomeStatus).toBe("REJECTED_BY_POLICY");
    expect(result.appliedRuleIds).toContain("R_REFUND_EXCEEDS_CUMULATIVE_LIMIT");
  });
});
