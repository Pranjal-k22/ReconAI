import mongoose from "mongoose";

const mlAnomalyScoreSchema = new mongoose.Schema(
  {
    scoreId: {
      type: String,
      required: true,
      trim: true
    },
    tenantId: {
      type: String,
      required: true,
      trim: true
    },
    paymentCaseId: {
      type: String,
      trim: true,
      default: null
    },
    gatewayPaymentId: {
      type: String,
      trim: true,
      default: null
    },
    merchantOrderId: {
      type: String,
      trim: true,
      default: null
    },
    sourceImportBatchId: {
      type: String,
      trim: true,
      default: null
    },
    modelVersion: {
      type: String,
      required: true,
      trim: true
    },
    anomalyScore: {
      type: Number,
      required: true,
      min: 0,
      max: 1
    },
    riskCategory: {
      type: String,
      required: true,
      enum: ["LOW", "MEDIUM", "HIGH"]
    },
    topContributingFeatures: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },
    scoreStatus: {
      type: String,
      required: true,
      enum: ["SCORED", "FALLBACK_UNAVAILABLE", "INVALID_INPUT"],
      default: "SCORED"
    },
    advisoryOnly: {
      type: Boolean,
      default: true,
      immutable: true
    },
    scoredAt: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: true }
);

mlAnomalyScoreSchema.index({ scoreId: 1 }, { unique: true });
mlAnomalyScoreSchema.index({ tenantId: 1, scoredAt: -1 });
mlAnomalyScoreSchema.index({ tenantId: 1, riskCategory: 1, scoredAt: -1 });
mlAnomalyScoreSchema.index({ tenantId: 1, paymentCaseId: 1, scoredAt: -1 });
mlAnomalyScoreSchema.index({ tenantId: 1, gatewayPaymentId: 1 });

export const MLAnomalyScore =
  mongoose.models.MLAnomalyScore ||
  mongoose.model("MLAnomalyScore", mlAnomalyScoreSchema);

export default MLAnomalyScore;
