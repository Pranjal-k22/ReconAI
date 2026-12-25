import mongoose from "mongoose";
import { IMPORT_SOURCE_TYPES } from "./ImportBatch.js";

const importBatchRowSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: true,
      trim: true
    },
    importBatchId: {
      type: String,
      required: true,
      trim: true
    },
    sourceType: {
      type: String,
      required: true,
      enum: IMPORT_SOURCE_TYPES
    },
    rowNumber: {
      type: Number,
      required: true,
      min: 1
    },
    naturalKey: {
      type: String,
      trim: true,
      default: null
    },
    normalizedData: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    sourceRowHash: {
      type: String,
      required: true,
      trim: true
    },
    validationStatus: {
      type: String,
      required: true,
      enum: ["VALID", "INVALID", "DUPLICATE", "WARNING", "COMMITTED", "SKIPPED"],
      default: "VALID"
    },
    validationErrors: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },
    duplicateReference: {
      type: String,
      default: null
    },
    committedRecordId: {
      type: String,
      default: null
    }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

importBatchRowSchema.index({ tenantId: 1, importBatchId: 1, rowNumber: 1 }, { unique: true });
importBatchRowSchema.index({ tenantId: 1, importBatchId: 1, validationStatus: 1 });
importBatchRowSchema.index({ tenantId: 1, naturalKey: 1 });

export const ImportBatchRow =
  mongoose.models.ImportBatchRow ||
  mongoose.model("ImportBatchRow", importBatchRowSchema);

export default ImportBatchRow;
