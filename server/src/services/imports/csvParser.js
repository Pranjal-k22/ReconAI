import fs from "fs";
import crypto from "crypto";
import { parse } from "csv-parse";
import { AppError } from "../../utils/AppError.js";
import {
  SUPPORTED_CURRENCIES,
  getCsvSchemaSpec,
  buildAliasMap
} from "./csvSchemas.js";

const ORDER_STATUSES = new Set([
  "CREATED",
  "PENDING",
  "PAID",
  "PARTIALLY_PAID",
  "CANCELLED",
  "REFUNDED",
  "FAILED",
  "UNKNOWN"
]);

const PAYMENT_STATUSES = new Set([
  "CREATED",
  "AUTHORIZED",
  "CAPTURED",
  "FAILED",
  "REFUNDED",
  "PARTIALLY_REFUNDED",
  "UNKNOWN"
]);

const PAYMENT_METHODS = new Set([
  "CARD",
  "UPI",
  "NETBANKING",
  "WALLET",
  "EMI",
  "BANK_TRANSFER",
  "OTHER",
  "UNKNOWN"
]);

const SETTLEMENT_TYPES = new Set([
  "PAYMENT",
  "REFUND",
  "ADJUSTMENT",
  "TRANSFER",
  "FEE",
  "OTHER",
  "UNKNOWN"
]);

const ISO_WITH_TZ_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2}))$/;

/**
 * Exact string-based decimal rupee -> integer paise conversion (ZERO floating-point math).
 */
export function parseRupeesStringToPaise(raw, { allowNegative = false } = {}) {
  if (raw === null || raw === undefined) {
    return { error: "Amount value is missing" };
  }
  const str = String(raw).trim();
  if (str === "") {
    return { error: "Amount value is empty" };
  }
  const pattern = allowNegative ? /^-?\d+(?:\.\d{1,2})?$/ : /^\d+(?:\.\d{1,2})?$/;
  if (!pattern.test(str)) {
    return {
      error: allowNegative
        ? "Invalid rupee format (expected decimal with up to 2 fraction digits)"
        : "Invalid rupee format (expected non-negative decimal with up to 2 fraction digits)"
    };
  }
  const isNeg = str.startsWith("-");
  const unsigned = isNeg ? str.slice(1) : str;
  const [intPart, fracPart = ""] = unsigned.split(".");
  const paddedFrac = (fracPart + "00").slice(0, 2);

  try {
    const big = BigInt(intPart) * 100n + BigInt(paddedFrac);
    const signedBig = isNeg ? -big : big;
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    if (signedBig > maxSafe || signedBig < -maxSafe) {
      return { error: "Amount exceeds JavaScript safe integer paise limit" };
    }
    return { value: Number(signedBig) };
  } catch {
    return { error: "Amount could not be parsed safely" };
  }
}

/**
 * Strict integer paise parser (rejects decimals, strings with spaces/units, unsafe ints).
 */
export function parseExplicitPaise(raw, { allowNegative = false } = {}) {
  if (raw === null || raw === undefined) {
    return { error: "Paise value is missing" };
  }
  const str = String(raw).trim();
  if (str === "") {
    return { error: "Paise value is empty" };
  }
  const pattern = allowNegative ? /^-?\d+$/ : /^\d+$/;
  if (!pattern.test(str)) {
    return {
      error: allowNegative
        ? "Paise field must be an integer without decimals"
        : "Paise field must be a non-negative integer without decimals"
    };
  }
  try {
    const big = BigInt(str);
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    if (big > maxSafe || big < -maxSafe) {
      return { error: "Paise value exceeds safe integer limit" };
    }
    return { value: Number(big) };
  } catch {
    return { error: "Paise value could not be parsed safely" };
  }
}

/**
 * Strict ISO-8601 UTC date parser. Rejects ambiguous formats and never substitutes Date.now().
 */
export function parseStrictIsoDate(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    return { value: null };
  }
  const str = String(raw).trim();
  if (!ISO_WITH_TZ_REGEX.test(str)) {
    return {
      error: "Date must be ISO-8601 with explicit timezone (e.g., 2026-12-20T10:00:00Z)"
    };
  }
  const d = new Date(str);
  if (Number.isNaN(d.getTime())) {
    return { error: "Date value is invalid" };
  }
  return { value: d };
}

function sanitizeNote(val, maxLen = 500) {
  if (val === null || val === undefined) return null;
  const cleaned = String(val).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  return cleaned ? cleaned.slice(0, maxLen) : null;
}

function resolveMonetaryField(row, paiseField, rupeeField, { required = false, allowNegative = false } = {}) {
  const hasPaise = row[paiseField] !== undefined && String(row[paiseField]).trim() !== "";
  const hasRupees = row[rupeeField] !== undefined && String(row[rupeeField]).trim() !== "";

  if (hasPaise && hasRupees) {
    return { error: `Ambiguous amount: provide either ${paiseField} or ${rupeeField}, not both` };
  }
  if (hasPaise) {
    return parseExplicitPaise(row[paiseField], { allowNegative });
  }
  if (hasRupees) {
    return parseRupeesStringToPaise(row[rupeeField], { allowNegative });
  }
  if (required) {
    return { error: `Missing required amount (${paiseField} or ${rupeeField})` };
  }
  return { value: 0 };
}

function validateNormalizedRow(sourceType, mapped, rowNumber, tenantId, importBatchId) {
  const errors = [];
  const pushErr = (columnName, errorCode, understandableMessage, severity = "ERROR") => {
    errors.push({ rowNumber, columnName, errorCode, understandableMessage, severity });
  };

  if (mapped._hasTenantColumn) {
    pushErr(
      "tenantId",
      "TENANT_COLUMN_IGNORED",
      "tenantId column in CSV is ignored; tenant scope is derived strictly from your authenticated session.",
      "WARNING"
    );
  }

  const currency = String(mapped.currency || "").trim().toUpperCase();
  if (!currency) {
    pushErr("currency", "MISSING_REQUIRED", "currency is required");
  } else if (!SUPPORTED_CURRENCIES.includes(currency)) {
    pushErr("currency", "UNSUPPORTED_CURRENCY", `Unsupported currency '${currency}'. Supported: ${SUPPORTED_CURRENCIES.join(", ")}`);
  }

  if (sourceType === "MERCHANT_ORDERS") {
    const merchantOrderId = String(mapped.merchantOrderId || "").trim();
    if (!merchantOrderId) {
      pushErr("merchantOrderId", "MISSING_REQUIRED", "merchantOrderId is required");
    } else if (merchantOrderId.length > 128) {
      pushErr("merchantOrderId", "INVALID_LENGTH", "merchantOrderId exceeds 128 characters");
    }

    const amountRes = resolveMonetaryField(mapped, "amountPaise", "amountRupees", { required: true, allowNegative: false });
    if (amountRes.error) {
      pushErr("amount", "INVALID_AMOUNT", amountRes.error);
    }

    const status = String(mapped.status || "").trim().toUpperCase();
    if (!ORDER_STATUSES.has(status)) {
      pushErr("status", "INVALID_ENUM", `Invalid order status '${mapped.status || ""}'`);
    }

    const dateRes = parseStrictIsoDate(mapped.createdAtSource);
    if (dateRes.error) {
      pushErr("createdAtSource", "INVALID_DATE", dateRes.error);
    }

    return {
      naturalKey: merchantOrderId || null,
      errors,
      normalizedData: {
        merchantOrderId,
        tenantId,
        customerReference: sanitizeNote(mapped.customerReference, 128),
        amountPaise: amountRes.value ?? 0,
        currency,
        status,
        source: "CSV",
        createdAtSource: dateRes.value || null,
        notes: sanitizeNote(mapped.notes, 500),
        importBatchId
      }
    };
  }

  if (sourceType === "GATEWAY_PAYMENTS") {
    const gatewayPaymentId = String(mapped.gatewayPaymentId || "").trim();
    if (!gatewayPaymentId) {
      pushErr("gatewayPaymentId", "MISSING_REQUIRED", "gatewayPaymentId is required");
    } else if (gatewayPaymentId.length > 128) {
      pushErr("gatewayPaymentId", "INVALID_LENGTH", "gatewayPaymentId exceeds 128 characters");
    }

    const amountRes = resolveMonetaryField(mapped, "amountPaise", "amountRupees", { required: true, allowNegative: false });
    if (amountRes.error) pushErr("amount", "INVALID_AMOUNT", amountRes.error);

    const feeRes = resolveMonetaryField(mapped, "feePaise", "feeRupees", { required: false, allowNegative: false });
    if (feeRes.error) pushErr("fee", "INVALID_AMOUNT", feeRes.error);

    const taxRes = resolveMonetaryField(mapped, "taxPaise", "taxRupees", { required: false, allowNegative: false });
    if (taxRes.error) pushErr("tax", "INVALID_AMOUNT", taxRes.error);

    const refundRes = mapped.refundAmountPaise !== undefined && String(mapped.refundAmountPaise).trim() !== ""
      ? parseExplicitPaise(mapped.refundAmountPaise, { allowNegative: false })
      : { value: 0 };
    if (refundRes.error) pushErr("refundAmountPaise", "INVALID_AMOUNT", refundRes.error);

    const status = String(mapped.status || "").trim().toUpperCase();
    if (!PAYMENT_STATUSES.has(status)) {
      pushErr("status", "INVALID_ENUM", `Invalid payment status '${mapped.status || ""}'`);
    }

    const methodRaw = String(mapped.method || "").trim().toUpperCase();
    const method = methodRaw || "UNKNOWN";
    if (!PAYMENT_METHODS.has(method)) {
      pushErr("method", "INVALID_ENUM", `Invalid payment method '${mapped.method}'`);
    }

    const dateRes = parseStrictIsoDate(mapped.gatewayCreatedAt);
    if (dateRes.error) pushErr("gatewayCreatedAt", "INVALID_DATE", dateRes.error);

    return {
      naturalKey: gatewayPaymentId || null,
      errors,
      normalizedData: {
        gatewayPaymentId,
        tenantId,
        merchantOrderId: sanitizeNote(mapped.merchantOrderId, 128),
        amountPaise: amountRes.value ?? 0,
        currency,
        status,
        method,
        feePaise: feeRes.value ?? 0,
        taxPaise: taxRes.value ?? 0,
        refundAmountPaise: refundRes.value ?? 0,
        gatewayCreatedAt: dateRes.value || null,
        source: "CSV",
        importBatchId
      }
    };
  }

  // SETTLEMENTS
  const settlementRecordId = String(mapped.settlementRecordId || "").trim();
  if (!settlementRecordId) {
    pushErr("settlementRecordId", "MISSING_REQUIRED", "settlementRecordId is required");
  }
  const settlementId = String(mapped.settlementId || "").trim();
  if (!settlementId) {
    pushErr("settlementId", "MISSING_REQUIRED", "settlementId is required");
  }

  const grossRes = resolveMonetaryField(mapped, "grossAmountPaise", "grossAmountRupees", { required: true, allowNegative: false });
  if (grossRes.error) pushErr("grossAmount", "INVALID_AMOUNT", grossRes.error);

  const feeRes = resolveMonetaryField(mapped, "feePaise", "feeRupees", { required: false, allowNegative: false });
  if (feeRes.error) pushErr("fee", "INVALID_AMOUNT", feeRes.error);

  const taxRes = resolveMonetaryField(mapped, "taxPaise", "taxRupees", { required: false, allowNegative: false });
  if (taxRes.error) pushErr("tax", "INVALID_AMOUNT", taxRes.error);

  const netRes = resolveMonetaryField(mapped, "netAmountPaise", "netAmountRupees", { required: true, allowNegative: true });
  if (netRes.error) pushErr("netAmount", "INVALID_AMOUNT", netRes.error);

  const typeRaw = String(mapped.type || "").trim().toUpperCase();
  const type = typeRaw || "PAYMENT";
  if (!SETTLEMENT_TYPES.has(type)) {
    pushErr("type", "INVALID_ENUM", `Invalid settlement type '${mapped.type}'`);
  }

  const dateRes = parseStrictIsoDate(mapped.settledAt);
  if (dateRes.error) pushErr("settledAt", "INVALID_DATE", dateRes.error);

  return {
    naturalKey: settlementRecordId || null,
    errors,
    normalizedData: {
      settlementRecordId,
      settlementId,
      tenantId,
      entityId: sanitizeNote(mapped.entityId, 128),
      merchantOrderId: sanitizeNote(mapped.merchantOrderId, 128),
      grossAmountPaise: grossRes.value ?? 0,
      feePaise: feeRes.value ?? 0,
      taxPaise: taxRes.value ?? 0,
      netAmountPaise: netRes.value ?? 0,
      currency,
      settledAt: dateRes.value || null,
      utr: sanitizeNote(mapped.utr, 128),
      type,
      source: "CSV",
      importBatchId
    }
  };
}

/**
 * Streams, validates, hashes, and normalizes a CSV file from disk.
 * Never loads the full raw file into memory as a string.
 */
export async function streamAndValidateCsv({
  filePath,
  sourceType,
  tenantId,
  importBatchId,
  maxRows = 50000,
  maxRecordSizeBytes = 65536
}) {
  const spec = getCsvSchemaSpec(sourceType);
  if (!spec) {
    throw AppError.badRequest(`Unsupported CSV source type '${sourceType}'`);
  }
  const aliasMap = buildAliasMap(spec);

  const hash = crypto.createHash("sha256");
  const rawStream = fs.createReadStream(filePath);
  rawStream.on("data", (chunk) => hash.update(chunk));

  let headerResolution = null;
  let detectedHeaders = [];
  let hasTenantColumn = false;
  const rows = [];
  const seenKeys = new Set();
  let withinFileDuplicates = 0;

  const parser = parse({
    bom: true,
    columns: false,
    relax_column_count: false,
    skip_empty_lines: true,
    trim: true,
    max_record_size: maxRecordSizeBytes
  });

  rawStream.pipe(parser);

  let rawRowIdx = 0;
  try {
    for await (const record of parser) {
      rawRowIdx += 1;

      if (rawRowIdx === 1) {
        detectedHeaders = record.map((h) => String(h || "").trim());
        const normalizedHeaderSet = new Set();
        const canonicalSeen = new Map();
        const resolved = [];

        for (const h of detectedHeaders) {
          const lower = h.toLowerCase();
          if (!lower) {
            throw AppError.badRequest("CSV contains an empty header column");
          }
          if (normalizedHeaderSet.has(lower)) {
            throw AppError.badRequest(`Duplicate CSV header detected: '${h}'`);
          }
          normalizedHeaderSet.add(lower);

          if (lower === "tenantid" || lower === "tenant_id") {
            hasTenantColumn = true;
            resolved.push({ raw: h, canonical: null, isTenant: true });
            continue;
          }

          const canonical = aliasMap.get(lower) || null;
          if (canonical) {
            if (canonicalSeen.has(canonical)) {
              throw AppError.badRequest(
                `Conflicting CSV headers map to the same field '${canonical}': '${canonicalSeen.get(canonical)}' and '${h}'`
              );
            }
            canonicalSeen.set(canonical, h);
          }
          resolved.push({ raw: h, canonical, isTenant: false });
        }

        // Verify required logical columns are present
        const present = new Set(canonicalSeen.keys());
        const missing = [];
        for (const reqField of spec.requiredLogicalFields) {
          if (reqField === "amount") {
            if (!present.has("amountPaise") && !present.has("amountRupees")) {
              missing.push("amount (or amountPaise)");
            }
          } else if (reqField === "grossAmount") {
            if (!present.has("grossAmountPaise") && !present.has("grossAmountRupees")) {
              missing.push("grossAmountPaise (or gross_amount)");
            }
          } else if (reqField === "netAmount") {
            if (!present.has("netAmountPaise") && !present.has("netAmountRupees")) {
              missing.push("netAmountPaise (or net_amount)");
            }
          } else if (!present.has(reqField)) {
            missing.push(reqField);
          }
        }

        if (missing.length > 0) {
          throw AppError.badRequest(
            `Missing required CSV columns for ${spec.sourceType}: ${missing.join(", ")}`
          );
        }

        headerResolution = resolved;
        continue;
      }

      const dataRowNumber = rawRowIdx - 1;
      if (dataRowNumber > maxRows) {
        throw AppError.badRequest(`CSV exceeds maximum allowed row count (${maxRows})`);
      }

      const mapped = { _hasTenantColumn: hasTenantColumn };
      for (let i = 0; i < headerResolution.length; i++) {
        const col = headerResolution[i];
        if (col.canonical) {
          mapped[col.canonical] = record[i];
        }
      }

      const { naturalKey, errors, normalizedData } = validateNormalizedRow(
        spec.sourceType,
        mapped,
        dataRowNumber,
        tenantId,
        importBatchId
      );

      const sourceRowHash = crypto
        .createHash("sha256")
        .update(JSON.stringify(record))
        .digest("hex");

      let validationStatus = "VALID";
      let duplicateReference = null;
      const hasError = errors.some((e) => e.severity === "ERROR");
      const hasWarning = errors.some((e) => e.severity === "WARNING");

      if (hasError) {
        validationStatus = "INVALID";
      } else if (naturalKey && seenKeys.has(naturalKey)) {
        validationStatus = "DUPLICATE";
        duplicateReference = `WITHIN_FILE:${naturalKey}`;
        withinFileDuplicates += 1;
        errors.push({
          rowNumber: dataRowNumber,
          columnName: spec.naturalKeyField,
          errorCode: "DUPLICATE_IN_FILE",
          understandableMessage: `Duplicate ${spec.naturalKeyField} '${naturalKey}' within uploaded CSV.`,
          severity: "ERROR"
        });
      } else {
        if (naturalKey) seenKeys.add(naturalKey);
        if (hasWarning) validationStatus = "WARNING";
      }

      rows.push({
        tenantId,
        importBatchId,
        sourceType: spec.sourceType,
        rowNumber: dataRowNumber,
        naturalKey,
        normalizedData,
        sourceRowHash,
        validationStatus,
        validationErrors: errors,
        duplicateReference
      });
    }
  } catch (err) {
    rawStream.destroy();
    if (err.isOperational) throw err;
    throw AppError.badRequest(`Malformed CSV file: ${err.message}`);
  }

  if (!headerResolution) {
    throw AppError.badRequest("CSV file is empty or missing a header row");
  }

  return {
    contentHash: hash.digest("hex"),
    detectedHeaders,
    withinFileDuplicates,
    rows
  };
}
