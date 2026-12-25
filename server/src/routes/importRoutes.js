import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import multer from "multer";
import { z } from "zod";
import { authenticate, requireRoles, requireTenantScope } from "../middleware/authMiddleware.js";
import { ROLES } from "../services/auth/tokenService.js";
import { getCsvSchemaSpec, CSV_SCHEMA_SPECS } from "../services/imports/csvSchemas.js";
import {
  previewCsvImport,
  listImportBatches,
  getImportBatchById,
  getImportBatchRows,
  commitImportBatch,
  reconcileImportBatch,
  getImportBatchResults,
  cancelImportBatch
} from "../services/imports/csvImportService.js";
import { getEnv } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const router = express.Router();

const uploadDir = path.join(os.tmpdir(), "reconai-csv-uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, _file, cb) => {
    const safeName = `csv-${Date.now()}-${crypto.randomBytes(12).toString("hex")}.csv`;
    cb(null, safeName);
  }
});

const csvFileFilter = (_req, file, cb) => {
  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();
  const allowedMimes = new Set([
    "text/csv",
    "application/csv",
    "text/plain",
    "application/vnd.ms-excel"
  ]);
  if (ext !== ".csv") {
    return cb(AppError.badRequest("Only .csv files are accepted"));
  }
  if (mime && !allowedMimes.has(mime)) {
    return cb(AppError.badRequest(`Unsupported file MIME type '${mime}'. Upload a UTF-8 CSV file.`));
  }
  cb(null, true);
};

function createCsvUploadMiddleware() {
  const env = getEnv();
  return multer({
    storage,
    fileFilter: csvFileFilter,
    limits: {
      fileSize: env.CSV_MAX_FILE_SIZE_BYTES,
      files: 1
    }
  }).single("file");
}

function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Best-effort cleanup of temp file
  }
}

const reconcileBodySchema = z
  .object({
    companionBatchIds: z.array(z.string().trim().min(1).max(128)).max(10).optional(),
    name: z.string().trim().min(1).max(160).optional()
  })
  .strict();

const cancelBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional()
  })
  .strict();

function resolveTenantForWrite(req) {
  // Never trust tenantId from CSV rows or body; derive strictly from authenticated JWT/account
  if (req.user.tenantId) return req.user.tenantId;
  if (req.tenantFilter) return req.tenantFilter;
  throw AppError.badRequest(
    "Explicit tenant context is required for CSV import mutations (global admins must pass ?tenantId=<tenant>)."
  );
}

router.use(authenticate);
router.use(requireTenantScope);

// List available CSV schemas (metadata only)
router.get(
  "/schemas",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (_req, res) => {
    const schemas = Object.values(CSV_SCHEMA_SPECS).map((s) => ({
      sourceType: s.sourceType,
      label: s.label,
      description: s.description,
      naturalKeyField: s.naturalKeyField,
      columns: s.columns
    }));
    res.status(200).json({ success: true, data: schemas });
  })
);

// Download sample CSV template
router.get(
  "/templates/:sourceType",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (req, res) => {
    const spec = getCsvSchemaSpec(req.params.sourceType);
    if (!spec) {
      throw AppError.notFound(`Unknown CSV template type '${req.params.sourceType}'`);
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${spec.sourceType.toLowerCase()}_template.csv"`
    );
    res.status(200).send(spec.sampleCsv);
  })
);

// Upload & validate CSV (preview only; zero writes to domain tables)
router.post(
  "/:sourceType/preview",
  requireRoles(ROLES.ADMIN),
  (req, res, next) => {
    const upload = createCsvUploadMiddleware();
    upload(req, res, (err) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return next(AppError.badRequest(`CSV file exceeds maximum size limit (${getEnv().CSV_MAX_FILE_SIZE_BYTES} bytes)`));
        }
        return next(err);
      }
      next();
    });
  },
  asyncHandler(async (req, res) => {
    const filePath = req.file?.path;
    try {
      if (!req.file) {
        throw AppError.badRequest("CSV file is required (multipart field name 'file')");
      }

      // Quick magic-byte guard against binary/Excel files disguised as .csv
      const fd = fs.openSync(filePath, "r");
      const headerBuf = Buffer.alloc(4);
      const bytesRead = fs.readSync(fd, headerBuf, 0, 4, 0);
      fs.closeSync(fd);
      if (bytesRead >= 2 && headerBuf[0] === 0x50 && headerBuf[1] === 0x4b) {
        throw AppError.badRequest("Binary/ZIP/Excel files are not allowed. Upload a plain UTF-8 CSV file.");
      }

      const tenantId = resolveTenantForWrite(req);
      const idempotencyKey = req.headers["idempotency-key"] || null;
      const result = await previewCsvImport({
        filePath,
        originalFilename: req.file.originalname,
        fileSize: req.file.size,
        sourceType: req.params.sourceType,
        tenantId,
        actorId: req.user.sub || req.user.userId,
        idempotencyKey
      });

      res.status(result.isReplay ? 200 : 201).json({
        success: true,
        data: result
      });
    } finally {
      safeUnlink(filePath);
    }
  })
);

// List paginated import batches
router.get(
  "/",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (req, res) => {
    const data = await listImportBatches({
      tenantId: req.tenantFilter || null,
      sourceType: req.query.sourceType,
      status: req.query.status,
      page: req.query.page,
      limit: req.query.limit
    });
    res.status(200).json({ success: true, data });
  })
);

// Get batch metadata
router.get(
  "/:batchId",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (req, res) => {
    const batch = await getImportBatchById(req.params.batchId, req.tenantFilter || null);
    res.status(200).json({ success: true, data: batch });
  })
);

// Get paginated row validation results
router.get(
  "/:batchId/rows",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (req, res) => {
    const data = await getImportBatchRows(req.params.batchId, {
      tenantId: req.tenantFilter || null,
      validationStatus: req.query.validationStatus,
      page: req.query.page,
      limit: req.query.limit
    });
    res.status(200).json({ success: true, data });
  })
);

// Commit valid rows from previewed batch into domain collections
router.post(
  "/:batchId/commit",
  requireRoles(ROLES.ADMIN),
  asyncHandler(async (req, res) => {
    const result = await commitImportBatch({
      batchId: req.params.batchId,
      tenantId: req.user.tenantId || req.tenantFilter || null,
      actorId: req.user.sub || req.user.userId
    });
    res.status(200).json({ success: true, data: result });
  })
);

// Trigger explicit reconciliation scoped to this batch (+ optional companion batches)
router.post(
  "/:batchId/reconcile",
  requireRoles(ROLES.ADMIN),
  asyncHandler(async (req, res) => {
    const parsed = reconcileBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw AppError.badRequest("Invalid reconcile payload", parsed.error.errors);
    }
    const result = await reconcileImportBatch({
      batchId: req.params.batchId,
      tenantId: req.user.tenantId || req.tenantFilter || null,
      companionBatchIds: parsed.data.companionBatchIds || [],
      runName: parsed.data.name || null,
      actorId: req.user.sub || req.user.userId
    });
    res.status(200).json({ success: true, data: result });
  })
);

// Get linked reconciliation results
router.get(
  "/:batchId/results",
  requireRoles(ROLES.ADMIN, ROLES.SHOP, ROLES.AUDITOR),
  asyncHandler(async (req, res) => {
    const data = await getImportBatchResults(req.params.batchId, req.tenantFilter || null);
    res.status(200).json({ success: true, data });
  })
);

// Cancel previewed / failed batch safely
router.post(
  "/:batchId/cancel",
  requireRoles(ROLES.ADMIN),
  asyncHandler(async (req, res) => {
    const parsed = cancelBodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      throw AppError.badRequest("Invalid cancel payload", parsed.error.errors);
    }
    const batch = await cancelImportBatch({
      batchId: req.params.batchId,
      tenantId: req.user.tenantId || req.tenantFilter || null,
      actorId: req.user.sub || req.user.userId,
      reason: parsed.data.reason || "Cancelled by administrator"
    });
    res.status(200).json({ success: true, data: batch });
  })
);

export default router;
