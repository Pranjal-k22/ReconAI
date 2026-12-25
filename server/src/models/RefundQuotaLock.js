import mongoose from "mongoose";

/**
 * ReconAI 2.0 - Per-Tenant Refund Quota Lock
 *
 * Lightweight single-document lease lock used to serialize concurrent
 * refund reservation checks against the rolling 24-hour UTC cumulative
 * refund limit. Works on both standalone MongoDB and replica sets.
 */

const refundQuotaLockSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: [true, "tenantId is required"],
      trim: true,
      unique: true,
      index: true
    },
    leaseToken: {
      type: String,
      required: [true, "leaseToken is required"]
    },
    lockedUntil: {
      type: Date,
      required: [true, "lockedUntil is required"],
      index: true
    }
  },
  {
    timestamps: true
  }
);

export const RefundQuotaLock =
  mongoose.models.RefundQuotaLock ||
  mongoose.model("RefundQuotaLock", refundQuotaLockSchema);

export default RefundQuotaLock;
