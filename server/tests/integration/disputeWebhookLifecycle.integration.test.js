import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import crypto from "crypto";
import mongoose from "mongoose";
import { ingestRazorpayWebhook } from "../../src/services/webhook/webhookService.js";
import { MerchantOrder } from "../../src/models/MerchantOrder.js";
import { GatewayPayment } from "../../src/models/GatewayPayment.js";
import { PaymentCase } from "../../src/models/PaymentCase.js";
import { PaymentLifecycleEvent } from "../../src/models/PaymentLifecycleEvent.js";
import { AuditLog } from "../../src/models/AuditLog.js";

const TEST_URI =
  process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/reconai_test_dispute_wh";
const WEBHOOK_SECRET = "test_dispute_wh_secret_2026_secure";

function signBody(bodyObj, secret = WEBHOOK_SECRET) {
  const rawBody = Buffer.from(JSON.stringify(bodyObj), "utf8");
  const signature = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return { rawBody, signature };
}

describe("Priority 5 — Dispute Webhook Lifecycle (Real MongoDB)", () => {
  const TENANT = "tenant_dispute_01";

  beforeAll(async () => {
    await mongoose.connect(TEST_URI, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([
      MerchantOrder.init(),
      GatewayPayment.init(),
      PaymentCase.init(),
      PaymentLifecycleEvent.init(),
      AuditLog.init()
    ]);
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
      PaymentLifecycleEvent.deleteMany({}),
      AuditLog.deleteMany({})
    ]);

    await MerchantOrder.create({
      merchantOrderId: "ORD_DISP_1",
      tenantId: TENANT,
      amountPaise: 50000,
      currency: "INR",
      status: "PAID"
    });
    await GatewayPayment.create({
      gatewayPaymentId: "pay_disp_1",
      tenantId: TENANT,
      merchantOrderId: "ORD_DISP_1",
      amountPaise: 50000,
      currency: "INR",
      status: "CAPTURED"
    });
    await PaymentCase.create({
      caseId: "CASE-DISP-1",
      tenantId: TENANT,
      merchantOrderId: "ORD_DISP_1",
      gatewayPaymentId: "pay_disp_1",
      discrepancyCategory: "STATUS_MISMATCH",
      orderStatus: "ORDER_PAID",
      captureStatus: "CAPTURE_CAPTURED",
      disputeStatus: "DISPUTE_NONE",
      resolutionCaseStatus: "CASE_DETECTED"
    });
  });

  async function sendDisputeEvent({ eventName, eventId, createdAt, paymentId = "pay_disp_1", disputeId = "disp_001", secret = WEBHOOK_SECRET }) {
    const payload = {
      entity: "event",
      account_id: "acc_disp_test",
      event: eventName,
      contains: ["dispute"],
      created_at: createdAt,
      payload: {
        dispute: {
          entity: {
            id: disputeId,
            payment_id: paymentId,
            amount: 50000,
            currency: "INR",
            status: eventName.split(".")[1]
          }
        }
      }
    };
    const { rawBody, signature } = signBody(payload, secret);
    return ingestRazorpayWebhook({
      rawBody,
      headers: {
        "x-razorpay-signature": signature,
        "x-razorpay-event-id": eventId
      },
      payload,
      customSecret: WEBHOOK_SECRET
    });
  }

  it("handles dispute.created -> duplicate -> dispute.won -> out-of-order dispute.created / dispute.lost with audit trail", async () => {
    const baseTs = Math.floor(Date.now() / 1000) - 600;

    // 1. Invalid signature rejected
    await expect(
      sendDisputeEvent({ eventName: "dispute.created", eventId: "evt_bad_sig", createdAt: baseTs, secret: "wrong" })
    ).rejects.toThrow(/Invalid webhook signature/i);

    // 2. dispute.created places case in DISPUTE_FORMAL_CHARGEBACK + CASE_SAFE_HOLD
    const r1 = await sendDisputeEvent({ eventName: "dispute.created", eventId: "evt_disp_1", createdAt: baseTs });
    expect(r1.success).toBe(true);
    let c = await PaymentCase.findOne({ caseId: "CASE-DISP-1" }).lean();
    expect(c.disputeStatus).toBe("DISPUTE_FORMAL_CHARGEBACK");
    expect(c.resolutionCaseStatus).toBe("CASE_SAFE_HOLD");
    expect(c.safeHoldCode).toBe("FORMAL_DISPUTE");

    // 3. Duplicate delivery acknowledged safely
    const rDup = await sendDisputeEvent({ eventName: "dispute.created", eventId: "evt_disp_1", createdAt: baseTs });
    expect(rDup.status).toBe("DUPLICATE_ACKNOWLEDGED");

    // 4. dispute.won transitions to DISPUTE_WON while keeping CASE_SAFE_HOLD for human review
    const rWon = await sendDisputeEvent({ eventName: "dispute.won", eventId: "evt_disp_2", createdAt: baseTs + 60 });
    expect(rWon.success).toBe(true);
    c = await PaymentCase.findOne({ caseId: "CASE-DISP-1" }).lean();
    expect(c.disputeStatus).toBe("DISPUTE_WON");
    expect(c.resolutionCaseStatus).toBe("CASE_SAFE_HOLD");

    // 5. Out-of-order dispute.created must NOT regress terminal DISPUTE_WON
    await sendDisputeEvent({ eventName: "dispute.created", eventId: "evt_disp_3", createdAt: baseTs + 120 });
    c = await PaymentCase.findOne({ caseId: "CASE-DISP-1" }).lean();
    expect(c.disputeStatus).toBe("DISPUTE_WON");

    // 6. Conflicting terminal dispute.lost must NOT flip DISPUTE_WON
    await sendDisputeEvent({ eventName: "dispute.lost", eventId: "evt_disp_4", createdAt: baseTs + 180 });
    c = await PaymentCase.findOne({ caseId: "CASE-DISP-1" }).lean();
    expect(c.disputeStatus).toBe("DISPUTE_WON");

    // Verify append-only audit trail
    const disputeAudits = await AuditLog.find({ action: "DISPUTE_LIFECYCLE_UPDATED", entityId: "CASE-DISP-1" }).lean();
    expect(disputeAudits.length).toBeGreaterThanOrEqual(4);
  });

  it("handles dispute.lost and quarantines unknown webhook event types", async () => {
    const baseTs = Math.floor(Date.now() / 1000) - 300;
    await sendDisputeEvent({ eventName: "dispute.created", eventId: "evt_l_1", createdAt: baseTs });
    await sendDisputeEvent({ eventName: "dispute.lost", eventId: "evt_l_2", createdAt: baseTs + 60 });

    const c = await PaymentCase.findOne({ caseId: "CASE-DISP-1" }).lean();
    expect(c.disputeStatus).toBe("DISPUTE_LOST");
    expect(c.resolutionCaseStatus).toBe("CASE_SAFE_HOLD");
    expect(c.safeHoldCode).toBe("FORMAL_DISPUTE");

    // Unknown event quarantined safely
    const unknownRes = await sendDisputeEvent({
      eventName: "dispute.unsupported_custom_event",
      eventId: "evt_unk_1",
      createdAt: baseTs + 120
    });
    expect(unknownRes.status).toBe("QUARANTINED_UNSUPPORTED_EVENT_TYPE");
  });

  it("never overwrites Case 22 LATE_CAPTURE_CANCELLED_ORDER safeHoldCode on dispute events", async () => {
    await MerchantOrder.create({
      merchantOrderId: "ORD_C22_DISP",
      tenantId: TENANT,
      amountPaise: 75000,
      currency: "INR",
      status: "CANCELLED"
    });
    await GatewayPayment.create({
      gatewayPaymentId: "pay_c22_disp",
      tenantId: TENANT,
      merchantOrderId: "ORD_C22_DISP",
      amountPaise: 75000,
      currency: "INR",
      status: "CAPTURED"
    });
    await PaymentCase.create({
      caseId: "CASE-22-DISP",
      tenantId: TENANT,
      merchantOrderId: "ORD_C22_DISP",
      gatewayPaymentId: "pay_c22_disp",
      discrepancyCategory: "CANCELLED_ORDER_CAPTURED",
      orderStatus: "ORDER_CANCELLED",
      captureStatus: "CAPTURE_CAPTURED",
      disputeStatus: "DISPUTE_NONE",
      resolutionCaseStatus: "CASE_SAFE_HOLD",
      safeHoldCode: "LATE_CAPTURE_CANCELLED_ORDER"
    });

    const baseTs = Math.floor(Date.now() / 1000) - 200;
    await sendDisputeEvent({ eventName: "dispute.created", eventId: "evt_c22_1", createdAt: baseTs, paymentId: "pay_c22_disp" });
    await sendDisputeEvent({ eventName: "dispute.won", eventId: "evt_c22_2", createdAt: baseTs + 60, paymentId: "pay_c22_disp" });

    const c22 = await PaymentCase.findOne({ caseId: "CASE-22-DISP" }).lean();
    expect(c22.resolutionCaseStatus).toBe("CASE_SAFE_HOLD");
    expect(c22.safeHoldCode).toBe("LATE_CAPTURE_CANCELLED_ORDER");
    expect(c22.discrepancyCategory).toBe("CANCELLED_ORDER_CAPTURED");
    expect(c22.disputeStatus).toBe("DISPUTE_WON");
  });
});
