import crypto from "crypto";
import path from "path";
import { ImportBatch } from "../../models/ImportBatch.js";
import { ImportBatchRow } from "../../models/ImportBatchRow.js";
import { MerchantOrder } from "../../models/MerchantOrder.js";
import { GatewayPayment } from "../../models/GatewayPayment.js";
import { SettlementRecord } from "../../models/SettlementRecord.js";
import { ReconciliationResult } from "../../models/ReconciliationResult.js";
import { ExceptionCase } from "../../models/ExceptionCase.js";
import { createAuditEvent } from "../audit/auditService.js";
import { runReconciliationBatch } from "../reconciliation/reconciliationService.js";
import { streamAndValidateCsv } from "./csvParser.js";
import { getCsvSchemaSpec } from "./csvSchemas.js";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../utils/AppError.js";

let activeConcurrentImports = 0;

function generateImportBatchId(sourceType) {
  const prefix = sourceType === "MERCHANT_ORDERS" ? "ORD" : sourceType === "GATEWAY_PAYMENTS" ? "PAY" : "STL";
  const ts = new Date().toISOString().replace(/[-:T.]/g, "").slice(0, 14);
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `IMP-${prefix}-${ts}-${rand}`;
}

function getDomainModel(sourceType) {
  if (sourceType === "MERCHANT_ORDERS") return { Model: MerchantOrder, keyField: "merchantOrderId" };
  if (sourceType === "GATEWAY_PAYMENTS") return { Model: GatewayPayment, keyField: "gatewayPaymentId" };
  return { Model: SettlementRecord, keyField: "settlementRecordId" };
}

function sanitizeOriginalFilename(filename) {
  const base = path.basename(String(filename || "upload.csv"));
  return base.replace(/[^\w.\- ()]/g, "_").slice(0, 255) || "upload.csv";
}

function parsePagination(page, limit, maxLimit = 100, defaultLimit = 25) {
  const pNum = Number(page);
  const lNum = Number(limit);
  const p = Number.isInteger(pNum) && pNum >= 1 ? pNum : 1;
  const l = Number.isInteger(lNum) && lNum >= 1 ? Math.min(maxLimit, lNum) : defaultLimit;
  return { p, l, skip: (p - 1) * l };
}

function resolveBatchTenant(tenantId, contextLabel) {
  if (!tenantId || typeof tenantId !== "string" || !tenantId.trim()) {
    throw AppError.badRequest(
      `An explicit tenantId is required for ${contextLabel}. Global admins must specify a tenant context.`
    );
  }
  const clean = tenantId.trim();
  if (clean === "unassigned_provider_quarantine") {
    throw AppError.forbidden("Protected quarantine sentinel tenant cannot be imported into");
  }
  return clean;
}

/**
 * Validates and previews a CSV upload without committing domain records.
 */
export async function previewCsvImport({
  filePath,
  originalFilename,
  fileSize,
  sourceType,
  tenantId,
  actorId,
  idempotencyKey = null
}) {
  const env = getEnv();
  const cleanTenantId = resolveBatchTenant(tenantId, "CSV import preview");
  const spec = getCsvSchemaSpec(sourceType);
  if (!spec) {
    throw AppError.badRequest(
      `Unsupported sourceType '${sourceType}'. Allowed: MERCHANT_ORDERS, GATEWAY_PAYMENTS, SETTLEMENTS`
    );
  }

  // Idempotency replay check before parsing
  const cleanIdem = idempotencyKey ? String(idempotencyKey).trim() : null;
  if (cleanIdem) {
    const existing = await ImportBatch.findOne({
      tenantId: cleanTenantId,
      idempotencyKey: cleanIdem
    }).lean();
    if (existing) {
      const previewRows = await ImportBatchRow.find({
        tenantId: cleanTenantId,
        importBatchId: existing.importBatchId
      })
        .sort({ rowNumber: 1 })
        .limit(env.CSV_MAX_PREVIEW_ROWS)
        .lean();
      return {
        isReplay: true,
        batch: existing,
        acceptedPreview: previewRows.filter((r) => r.validationStatus === "VALID" || r.validationStatus === "WARNING"),
        validationErrors: existing.validationErrorsSummary || []
      };
    }
  }

  if (activeConcurrentImports >= env.CSV_MAX_CONCURRENT_IMPORTS) {
    throw new AppError(
      `Too many concurrent CSV imports in progress (limit: ${env.CSV_MAX_CONCURRENT_IMPORTS}). Please retry shortly.`,
      429,
      "IMPORT_CONCURRENCY_LIMIT"
    );
  }

  activeConcurrentImports += 1;
  const importBatchId = generateImportBatchId(spec.sourceType);
  const safeFilename = sanitizeOriginalFilename(originalFilename);

  await createAuditEvent({
    actorType: "HUMAN",
    actorId: actorId || "unknown-admin",
    tenantId: cleanTenantId,
    action: "CSV_UPLOAD_STARTED",
    entityType: "ImportBatch",
    entityId: importBatchId,
    metadata: { sourceType: spec.sourceType, originalFilename: safeFilename, fileSize }
  });

  try {
    const parsed = await streamAndValidateCsv({
      filePath,
      sourceType: spec.sourceType,
      tenantId: cleanTenantId,
      importBatchId,
      maxRows: env.CSV_MAX_ROWS,
      maxRecordSizeBytes: env.CSV_MAX_RECORD_SIZE_BYTES
    });

    // Check against existing DB records for duplicates
    const { Model, keyField } = getDomainModel(spec.sourceType);
    const candidateKeys = [
      ...new Set(
        parsed.rows
          .filter((r) => (r.validationStatus === "VALID" || r.validationStatus === "WARNING") && r.naturalKey)
          .map((r) => r.naturalKey)
      )
    ];

    const existingKeySet = new Set();
    const crossTenantConflictSet = new Set();

    if (candidateKeys.length > 0) {
      const chunkSize = 1000;
      for (let i = 0; i < candidateKeys.length; i += chunkSize) {
        const slice = candidateKeys.slice(i, i + chunkSize);
        const existingDocs = await Model.find({ [keyField]: { $in: slice } })
          .select({ [keyField]: 1, tenantId: 1 })
          .lean();
        for (const doc of existingDocs) {
          if (doc.tenantId === cleanTenantId) {
            existingKeySet.add(doc[keyField]);
          } else {
            crossTenantConflictSet.add(doc[keyField]);
          }
        }
      }
    }

    let validRows = 0;
    let invalidRows = 0;
    let duplicateRows = parsed.withinFileDuplicates;
    let warningRows = 0;
    let againstExistingDuplicates = 0;
    const errorSummary = [];

    for (const row of parsed.rows) {
      if (row.validationStatus === "VALID" || row.validationStatus === "WARNING") {
        if (row.naturalKey && existingKeySet.has(row.naturalKey)) {
          row.validationStatus = "DUPLICATE";
          row.duplicateReference = `EXISTING_TENANT:${row.naturalKey}`;
          againstExistingDuplicates += 1;
          duplicateRows += 1;
          row.validationErrors.push({
            rowNumber: row.rowNumber,
            columnName: keyField,
            errorCode: "DUPLICATE_EXISTING_RECORD",
            understandableMessage: `${keyField} '${row.naturalKey}' already exists in your tenant records and will not be overwritten.`,
            severity: "ERROR"
          });
        } else if (row.naturalKey && crossTenantConflictSet.has(row.naturalKey)) {
          row.validationStatus = "INVALID";
          invalidRows += 1;
          row.validationErrors.push({
            rowNumber: row.rowNumber,
            columnName: keyField,
            errorCode: "IDENTIFIER_CONFLICT",
            understandableMessage: `${keyField} '${row.naturalKey}' is unavailable. Use a unique prefixed identifier.`,
            severity: "ERROR"
          });
        } else {
          validRows += 1;
          if (row.validationStatus === "WARNING") warningRows += 1;
        }
      } else if (row.validationStatus === "INVALID") {
        invalidRows += 1;
      }

      if (errorSummary.length < 200) {
        for (const err of row.validationErrors) {
          if (errorSummary.length < 200) errorSummary.push(err);
        }
      }
    }

    const totalRows = parsed.rows.length;
    const status = validRows > 0 ? "PREVIEWED" : "VALIDATION_FAILED";

    const batchDoc = await ImportBatch.create({
      importBatchId,
      tenantId: cleanTenantId,
      sourceType: spec.sourceType,
      originalFilename: safeFilename,
      fileSize,
      contentHash: parsed.contentHash,
      idempotencyKey: cleanIdem,
      schemaVersion: "1.0",
      status,
      totalRows,
      validRows,
      invalidRows,
      duplicateRows,
      warningRows,
      detectedHeaders: parsed.detectedHeaders,
      duplicateSummary: {
        withinFile: parsed.withinFileDuplicates,
        againstExisting: againstExistingDuplicates
      },
      validationErrorsSummary: errorSummary,
      createdBy: actorId || "unknown-admin",
      previewedAt: new Date()
    });

    // Persist rows in controlled chunks
    const rowChunkSize = 500;
    for (let i = 0; i < parsed.rows.length; i += rowChunkSize) {
      await ImportBatchRow.insertMany(parsed.rows.slice(i, i + rowChunkSize), { ordered: true });
    }

    await createAuditEvent({
      actorType: "HUMAN",
      actorId: actorId || "unknown-admin",
      tenantId: cleanTenantId,
      action: status === "PREVIEWED" ? "CSV_UPLOAD_VALIDATED" : "CSV_UPLOAD_REJECTED",
      entityType: "ImportBatch",
      entityId: importBatchId,
      metadata: {
        sourceType: spec.sourceType,
        totalRows,
        validRows,
        invalidRows,
        duplicateRows,
        warningRows,
        contentHash: parsed.contentHash
      }
    });

    const acceptedPreview = parsed.rows
      .filter((r) => r.validationStatus === "VALID" || r.validationStatus === "WARNING")
      .slice(0, env.CSV_MAX_PREVIEW_ROWS)
      .map((r) => ({
        rowNumber: r.rowNumber,
        naturalKey: r.naturalKey,
        validationStatus: r.validationStatus,
        normalizedData: r.normalizedData,
        warnings: r.validationErrors.filter((e) => e.severity === "WARNING")
      }));

    return {
      isReplay: false,
      batch: batchDoc.toObject(),
      acceptedPreview,
      validationErrors: errorSummary
    };
  } catch (err) {
    await createAuditEvent({
      actorType: "HUMAN",
      actorId: actorId || "unknown-admin",
      tenantId: cleanTenantId,
      action: "CSV_UPLOAD_REJECTED",
      entityType: "ImportBatch",
      entityId: importBatchId,
      reason: err.message,
      metadata: { sourceType: spec.sourceType, originalFilename: safeFilename }
    }).catch(() => {});
    throw err;
  } finally {
    activeConcurrentImports = Math.max(0, activeConcurrentImports - 1);
  }
}

export async function listImportBatches({ tenantId = null, sourceType, status, page = 1, limit = 20 } = {}) {
  const query = {};
  if (tenantId) query.tenantId = String(tenantId).trim();
  else query.tenantId = { $ne: "unassigned_provider_quarantine" };
  if (sourceType) query.sourceType = String(sourceType).trim().toUpperCase();
  if (status) query.status = String(status).trim().toUpperCase();

  const { p, l, skip } = parsePagination(page, limit, 100, 20);
  const [batches, total] = await Promise.all([
    ImportBatch.find(query).sort({ createdAt: -1 }).skip(skip).limit(l).lean(),
    ImportBatch.countDocuments(query)
  ]);

  return {
    batches,
    pagination: { page: p, limit: l, total, pages: Math.max(1, Math.ceil(total / l)) }
  };
}

export async function getImportBatchById(batchId, tenantId = null) {
  const query = { importBatchId: String(batchId || "").trim() };
  if (tenantId) query.tenantId = String(tenantId).trim();
  else query.tenantId = { $ne: "unassigned_provider_quarantine" };
  const batch = await ImportBatch.findOne(query).lean();
  if (!batch) {
    throw AppError.notFound(`ImportBatch '${batchId}' not found`);
  }
  return batch;
}

export async function getImportBatchRows(batchId, { tenantId = null, validationStatus, page = 1, limit = 50 } = {}) {
  const batch = await getImportBatchById(batchId, tenantId);
  const query = { tenantId: batch.tenantId, importBatchId: batch.importBatchId };
  if (validationStatus) query.validationStatus = String(validationStatus).trim().toUpperCase();

  const { p, l, skip } = parsePagination(page, limit, 100, 50);
  const [rows, total] = await Promise.all([
    ImportBatchRow.find(query).sort({ rowNumber: 1 }).skip(skip).limit(l).lean(),
    ImportBatchRow.countDocuments(query)
  ]);

  return {
    batchId: batch.importBatchId,
    rows,
    pagination: { page: p, limit: l, total, pages: Math.max(1, Math.ceil(total / l)) }
  };
}

/**
 * Atomically commits validated rows from a PREVIEWED batch into domain collections.
 * Idempotent: repeating commit on an already COMMITTED/COMPLETED batch returns the existing batch.
 * Never overwrites existing financial records.
 */
export async function commitImportBatch({ batchId, tenantId, actorId }) {
  const query = { importBatchId: String(batchId || "").trim() };
  if (tenantId) query.tenantId = String(tenantId).trim();

  const existing = await ImportBatch.findOne(query).lean();
  if (!existing) {
    throw AppError.notFound(`ImportBatch '${batchId}' not found`);
  }

  // Idempotent return if already committed / reconciled
  if (["COMMITTED", "PARTIALLY_COMMITTED", "RECONCILIATION_PENDING", "RECONCILING", "COMPLETED"].includes(existing.status)) {
    return { isReplay: true, batch: existing };
  }

  // Atomic state lock: only PREVIEWED can transition to COMMITTING
  const locked = await ImportBatch.findOneAndUpdate(
    {
      importBatchId: existing.importBatchId,
      tenantId: existing.tenantId,
      status: "PREVIEWED"
    },
    { $set: { status: "COMMITTING" } },
    { new: true }
  );

  if (!locked) {
    throw AppError.conflict(
      `ImportBatch '${batchId}' cannot be committed from status '${existing.status}'`,
      "INVALID_BATCH_STATE"
    );
  }

  const { Model, keyField } = getDomainModel(locked.sourceType);
  let committedCount = 0;
  let skippedDuplicates = 0;
  let failedCount = 0;

  try {
    const validRows = await ImportBatchRow.find({
      tenantId: locked.tenantId,
      importBatchId: locked.importBatchId,
      validationStatus: { $in: ["VALID", "WARNING"] }
    })
      .sort({ rowNumber: 1 })
      .lean();

    for (const row of validRows) {
      const docData = {
        ...row.normalizedData,
        tenantId: locked.tenantId,
        importBatchId: locked.importBatchId,
        source: "CSV"
      };
      if (locked.sourceType === "MERCHANT_ORDERS" && !docData.createdAtSource) {
        docData.createdAtSource = new Date();
      }
      if (locked.sourceType === "GATEWAY_PAYMENTS" && !docData.gatewayCreatedAt) {
        docData.gatewayCreatedAt = new Date();
      }
      if (locked.sourceType === "SETTLEMENTS" && !docData.settledAt) {
        docData.settledAt = new Date();
      }

      try {
        await Model.create(docData);
        committedCount += 1;
        await ImportBatchRow.updateOne(
          { _id: row._id },
          {
            $set: {
              validationStatus: "COMMITTED",
              committedRecordId: docData[keyField]
            }
          }
        );
      } catch (err) {
        if (err && err.code === 11000) {
          skippedDuplicates += 1;
          await ImportBatchRow.updateOne(
            { _id: row._id },
            {
              $set: {
                validationStatus: "DUPLICATE",
                duplicateReference: `COMMIT_RACE:${docData[keyField]}`
              }
            }
          );
        } else {
          failedCount += 1;
          await ImportBatchRow.updateOne(
            { _id: row._id },
            {
              $set: {
                validationStatus: "INVALID",
                validationErrors: [
                  ...(row.validationErrors || []),
                  {
                    rowNumber: row.rowNumber,
                    columnName: "row",
                    errorCode: "COMMIT_ERROR",
                    understandableMessage: "Row could not be persisted due to validation error.",
                    severity: "ERROR"
                  }
                ]
              }
            }
          );
        }
      }
    }

    const finalStatus =
      failedCount > 0 && committedCount > 0
        ? "PARTIALLY_COMMITTED"
        : committedCount === 0 && failedCount > 0
        ? "COMMIT_FAILED"
        : "COMMITTED";

    locked.status = finalStatus;
    locked.committedRows = committedCount;
    locked.duplicateRows = (locked.duplicateRows || 0) + skippedDuplicates;
    locked.committedAt = new Date();
    if (failedCount > 0) {
      locked.errorSummary = `${failedCount} row(s) failed during commit.`;
    }
    await locked.save();

    await createAuditEvent({
      actorType: "HUMAN",
      actorId: actorId || "unknown-admin",
      tenantId: locked.tenantId,
      action: "CSV_BATCH_COMMITTED",
      entityType: "ImportBatch",
      entityId: locked.importBatchId,
      metadata: {
        sourceType: locked.sourceType,
        committedCount,
        skippedDuplicates,
        failedCount,
        finalStatus
      }
    });

    return { isReplay: false, batch: locked.toObject() };
  } catch (err) {
    locked.status = "COMMIT_FAILED";
    locked.errorSummary = err.message;
    await locked.save();
    throw err;
  }
}

/**
 * Triggers deterministic reconciliation strictly scoped to this tenant and batch (plus optional companion batches).
 */
export async function reconcileImportBatch({ batchId, tenantId, companionBatchIds = [], actorId, runName = null }) {
  const batch = await getImportBatchById(batchId, tenantId);

  if (!["COMMITTED", "PARTIALLY_COMMITTED", "RECONCILIATION_FAILED"].includes(batch.status)) {
    throw AppError.conflict(
      `ImportBatch '${batchId}' must be COMMITTED before reconciliation (current status: '${batch.status}')`,
      "INVALID_BATCH_STATE"
    );
  }

  const allBatchIds = [batch.importBatchId];
  if (Array.isArray(companionBatchIds) && companionBatchIds.length > 0) {
    for (const cid of companionBatchIds) {
      const cleanId = String(cid || "").trim();
      if (!cleanId || allBatchIds.includes(cleanId)) continue;
      const companion = await getImportBatchById(cleanId, batch.tenantId);
      if (!["COMMITTED", "PARTIALLY_COMMITTED", "COMPLETED"].includes(companion.status)) {
        throw AppError.conflict(
          `Companion batch '${cleanId}' must be COMMITTED before reconciliation (status: '${companion.status}')`
        );
      }
      allBatchIds.push(companion.importBatchId);
    }
  }

  const locked = await ImportBatch.findOneAndUpdate(
    {
      importBatchId: batch.importBatchId,
      tenantId: batch.tenantId,
      status: { $in: ["COMMITTED", "PARTIALLY_COMMITTED", "RECONCILIATION_FAILED"] }
    },
    { $set: { status: "RECONCILING", linkedBatchIds: allBatchIds } },
    { new: true }
  );
  if (!locked) {
    throw AppError.conflict(`ImportBatch '${batchId}' is already reconciling`);
  }

  await createAuditEvent({
    actorType: "HUMAN",
    actorId: actorId || "unknown-admin",
    tenantId: locked.tenantId,
    action: "CSV_BATCH_RECONCILIATION_REQUESTED",
    entityType: "ImportBatch",
    entityId: locked.importBatchId,
    metadata: { batchIds: allBatchIds }
  });

  try {
    const runDoc = await runReconciliationBatch({
      name: runName || `CSV Import Run (${locked.importBatchId})`,
      sourceMode: "CSV",
      importBatchId: locked.importBatchId,
      batchIds: allBatchIds,
      datasetVersion: `CSV_BATCH_${locked.schemaVersion}`,
      tenantId: locked.tenantId,
      actorId: actorId || "unknown-admin"
    });

    locked.status = "COMPLETED";
    locked.linkedRunId = runDoc.runId;
    locked.reconciledAt = new Date();
    locked.errorSummary = null;
    await locked.save();

    await createAuditEvent({
      actorType: "HUMAN",
      actorId: actorId || "unknown-admin",
      tenantId: locked.tenantId,
      action: "CSV_BATCH_RECONCILIATION_COMPLETED",
      entityType: "ImportBatch",
      entityId: locked.importBatchId,
      runId: runDoc.runId,
      metadata: {
        batchIds: allBatchIds,
        runId: runDoc.runId,
        metrics: runDoc.metrics
      }
    });

    return { batch: locked.toObject(), run: runDoc };
  } catch (err) {
    locked.status = "RECONCILIATION_FAILED";
    locked.errorSummary = err.message;
    await locked.save();
    throw err;
  }
}

export async function getImportBatchResults(batchId, tenantId = null) {
  const batch = await getImportBatchById(batchId, tenantId);
  if (!batch.linkedRunId) {
    return { batch, runId: null, results: [], exceptions: [] };
  }
  const [results, exceptions] = await Promise.all([
    ReconciliationResult.find({ tenantId: batch.tenantId, runId: batch.linkedRunId })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
    ExceptionCase.find({ tenantId: batch.tenantId, runId: batch.linkedRunId })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()
  ]);
  return { batch, runId: batch.linkedRunId, results, exceptions };
}

export async function cancelImportBatch({ batchId, tenantId, actorId, reason = "Cancelled by administrator" }) {
  const batch = await getImportBatchById(batchId, tenantId);
  const cancellable = ["UPLOADED", "PREVIEWED", "VALIDATION_FAILED"];
  if (!cancellable.includes(batch.status)) {
    throw AppError.conflict(
      `ImportBatch '${batchId}' cannot be cancelled from status '${batch.status}'. Committed batches are immutable.`,
      "INVALID_BATCH_STATE"
    );
  }

  const updated = await ImportBatch.findOneAndUpdate(
    { importBatchId: batch.importBatchId, tenantId: batch.tenantId, status: { $in: cancellable } },
    { $set: { status: "CANCELLED", cancelledAt: new Date(), errorSummary: String(reason).slice(0, 500) } },
    { new: true }
  );

  await createAuditEvent({
    actorType: "HUMAN",
    actorId: actorId || "unknown-admin",
    tenantId: batch.tenantId,
    action: "CSV_BATCH_CANCELLED",
    entityType: "ImportBatch",
    entityId: batch.importBatchId,
    reason: String(reason).slice(0, 500)
  });

  return updated.toObject();
}
