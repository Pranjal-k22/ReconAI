import mongoose from "mongoose";
import { isNonNegativeSafeInteger } from "./helpers/validators.js";

export const IMPORT_SOURCE_TYPES = Object.freeze([
  "MERCHANT_ORDERS",
  "GATEWAY_PAYMENTS",
  "SETTLEMENTS"
]);

export const IMPORT_BATCH_STATUSES = Object.freeze([
  "UPLOADED",
  "VALIDATING",
  "PREVIEWED",
  "VALIDATION_FAILED",
  "COMMITTING",
  "COMMITTED",
  "PARTIALLY_COMMITTED",
  "COMMIT_FAILED",
  "RECONCILIATION_PENDING",
  "RECONCILING",
  "COMPLETED",
  "RECONCILIATION_FAILED",
  "CANCELLED"
]);

const importBatchSchema = new mongoose.Schema(
  {
    importBatchId: {
      type: String,
      required: [true, "importBatchId is required"],
      trim: true
    },
    tenantId: {
      type: String,
      required: [true, "tenantId is required"],
      trim: true
    },
    sourceType: {
      type: String,
      required: true,
      enum: IMPORT_SOURCE_TYPES
    },
    originalFilename: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255
    },
    fileSize: {
      type: Number,
      required: true,
      validate: {
        validator: isNonNegativeSafeInteger,
        message: "fileSize must be a non-negative safe integer"
      }
    },
    contentHash: {
      type: String,
      required: true,
      trim: true
    },
    idempotencyKey: {
      type: String,
      trim: true,
      default: null
    },
    schemaVersion: {
      type: String,
      required: true,
      default: "1.0"
    },
    status: {
      type: String,
      required: true,
      enum: IMPORT_BATCH_STATUSES,
      default: "UPLOADED"
    },
    totalRows: { type: Number, default: 0, validate: isNonNegativeSafeInteger },
    validRows: { type: Number, default: 0, validate: isNonNegativeSafeInteger },
    invalidRows: { type: Number, default: 0, validate: isNonNegativeSafeInteger },
    duplicateRows: { type: Number, default: 0, validate: isNonNegativeSafeInteger },
    warningRows: { type: Number, default: 0, validate: isNonNegativeSafeInteger },
    committedRows: { type: Number, default: 0, validate: isNonNegativeSafeInteger },
    detectedHeaders: { type: [String], default: [] },
    duplicateSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: { withinFile: 0, againstExisting: 0 }
    },
    validationErrorsSummary: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },
    createdBy: {
      type: String,
      required: true,
      trim: true
    },
    previewedAt: { type: Date, default: null },
    committedAt: { type: Date, default: null },
    reconciledAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    linkedRunId: { type: String, trim: true, default: null },
    linkedBatchIds: { type: [String], default: [] },
    errorSummary: { type: String, default: null }
  },
  { timestamps: true }
);

importBatchSchema.index({ importBatchId: 1 }, { unique: true });
importBatchSchema.index({ tenantId: 1, createdAt: -1 });
importBatchSchema.index({ tenantId: 1, sourceType: 1, createdAt: -1 });
importBatchSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
importBatchSchema.index(
  { tenantId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } }
  }
);

export const ImportBatch =
  mongoose.models.ImportBatch ||
  mongoose.model("ImportBatch", importBatchSchema);

export default ImportBatch;
