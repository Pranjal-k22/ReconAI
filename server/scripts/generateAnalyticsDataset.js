import fs from "fs";
import path from "path";
import crypto from "crypto";
import { serializeRowsToCsv } from "../src/services/exports/csvSerializer.js";

/**
 * ReconAI 2.0 - Reproducible Synthetic Transaction Dataset Generator
 *
 * Generates versioned, seeded CSV files across all 3 canonical import formats:
 *  - merchant_orders.csv
 *  - gateway_payments.csv
 *  - settlements.csv
 * Plus:
 *  - manifest.json (seed, version, schemaVersion, counts)
 *  - data-quality-report.json (distributions, missing/dup/invalid percentages)
 *  - ml_features.csv (time-ordered features with explicit synthetic_is_anomaly label for offline evaluation only)
 *
 * Clearly labelled SYNTHETIC — never silently mixed with real financial records.
 */

function createPrng(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function argVal(name, fallback) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const seed = argVal("seed", "RECONAI_ANALYTICS_2026");
const version = argVal("version", "v1.0.0");
const count = Math.max(60, Math.min(5000, Number(argVal("count", "480")) || 480));
const outDir = path.resolve(argVal("outDir", path.join(process.cwd(), "ml", "datasets", version)));

fs.mkdirSync(outDir, { recursive: true });

const rng = createPrng(seed);
const baseMs = Date.parse("2026-10-01T00:00:00.000Z");
const methods = ["UPI", "CARD", "NETBANKING", "WALLET"];

const orders = [];
const payments = [];
const settlements = [];
const mlRows = [];
const scenarioCounts = {};

const bump = (k) => {
  scenarioCounts[k] = (scenarioCounts[k] || 0) + 1;
};

for (let i = 1; i <= count; i++) {
  const dayOffset = Math.floor(((i - 1) / count) * 60); // 60-day chronological window
  const hour = Math.floor(rng() * 24);
  const minute = Math.floor(rng() * 60);
  const created = new Date(baseMs + dayOffset * 86400000 + hour * 3600000 + minute * 60000);
  const pad = String(i).padStart(4, "0");
  const orderId = `DS-ORD-${pad}`;
  const payId = `DS-PAY-${pad}`;
  const stlRecId = `DS-STL-${pad}`;
  const stlBatchId = `SETL-${created.toISOString().slice(0, 10).replace(/-/g, "")}`;

  const baseRupees = 200 + Math.floor(rng() * 4800);
  let amountPaise = baseRupees * 100;
  const method = methods[Math.floor(rng() * methods.length)];
  const expectedFeePaise = Math.round(amountPaise * 0.02);
  const expectedTaxPaise = Math.round(expectedFeePaise * 0.18);

  const roll = rng();
  let scenario = "MATCHED";
  let isSyntheticAnomaly = 0;
  let orderStatus = "PAID";
  let payStatus = "CAPTURED";
  let payAmountPaise = amountPaise;
  let feePaise = expectedFeePaise;
  let taxPaise = expectedTaxPaise;
  let refundPaise = 0;
  let delayHours = 12 + Math.floor(rng() * 24);
  let includePayment = true;
  let includeSettlement = true;
  let note = "SYNTHETIC_DATASET_RECORD";

  if (roll < 0.03) {
    // Case 22 invariant: Late capture on cancelled order
    scenario = "CASE_22_LATE_CAPTURE_CANCELLED_ORDER";
    isSyntheticAnomaly = 1;
    orderStatus = "CANCELLED";
    payStatus = "CAPTURED";
    note = "CASE_22_SYNTHETIC_LATE_CAPTURE";
  } else if (roll < 0.07) {
    scenario = "AMOUNT_MISMATCH";
    isSyntheticAnomaly = 1;
    payAmountPaise = amountPaise + (1000 + Math.floor(rng() * 20000));
  } else if (roll < 0.11) {
    scenario = "FEE_TAX_MISMATCH";
    isSyntheticAnomaly = 1;
    feePaise = Math.round(amountPaise * (0.06 + rng() * 0.04));
    taxPaise = Math.round(feePaise * 0.18);
  } else if (roll < 0.14) {
    scenario = "SETTLEMENT_DELAY";
    isSyntheticAnomaly = 1;
    delayHours = 84 + Math.floor(rng() * 96);
  } else if (roll < 0.17) {
    scenario = "MISSING_PAYMENT";
    includePayment = false;
    includeSettlement = false;
    orderStatus = "PENDING";
  } else if (roll < 0.20) {
    scenario = "MISSING_SETTLEMENT";
    includeSettlement = false;
  } else if (roll < 0.23) {
    scenario = "FAILED_PAYMENT";
    orderStatus = "FAILED";
    payStatus = "FAILED";
    includeSettlement = false;
  } else if (roll < 0.26) {
    scenario = "REFUNDED";
    orderStatus = "REFUNDED";
    payStatus = "REFUNDED";
    refundPaise = amountPaise;
    includeSettlement = false;
  } else if (roll < 0.28) {
    // High-amount outlier anomaly
    scenario = "HIGH_AMOUNT_OUTLIER";
    isSyntheticAnomaly = 1;
    amountPaise = (25000 + Math.floor(rng() * 75000)) * 100;
    payAmountPaise = amountPaise;
    feePaise = Math.round(amountPaise * 0.02);
    taxPaise = Math.round(feePaise * 0.18);
  }

  bump(scenario);

  orders.push({
    merchantOrderId: orderId,
    orderAmountPaise: amountPaise,
    currency: "INR",
    status: orderStatus,
    createdAt: created.toISOString(),
    customerReference: `SYN-REF-${pad}`,
    notes: note
  });

  if (includePayment) {
    const payTime = new Date(created.getTime() + 60000);
    payments.push({
      gatewayPaymentId: payId,
      merchantOrderId: orderId,
      paymentAmountPaise: payAmountPaise,
      feePaise,
      taxPaise,
      refundAmountPaise: refundPaise,
      currency: "INR",
      status: payStatus,
      method,
      gatewayCreatedAt: payTime.toISOString()
    });

    const stlTime = includeSettlement ? new Date(payTime.getTime() + delayHours * 3600000) : null;
    if (includeSettlement) {
      settlements.push({
        settlementRecordId: stlRecId,
        settlementId: stlBatchId,
        entityId: payId,
        merchantOrderId: orderId,
        grossAmountPaise: payAmountPaise,
        feePaise,
        taxPaise,
        netAmountPaise: payAmountPaise - feePaise - taxPaise,
        currency: "INR",
        settledAt: stlTime.toISOString(),
        utr: `SYNUTR${pad}`,
        type: "PAYMENT"
      });
    }

    mlRows.push({
      id: payId,
      timestamp: payTime.toISOString(),
      amount_paise: payAmountPaise,
      fee_paise: feePaise,
      tax_paise: taxPaise,
      fee_pct: payAmountPaise > 0 ? Number(((feePaise / payAmountPaise) * 100).toFixed(4)) : 0,
      refund_ratio: payAmountPaise > 0 ? Number((refundPaise / payAmountPaise).toFixed(4)) : 0,
      settlement_delay_hours: includeSettlement ? delayHours : 0,
      hour_utc: payTime.getUTCHours(),
      day_of_week_utc: payTime.getUTCDay(),
      synthetic_is_anomaly: isSyntheticAnomaly,
      synthetic_scenario: scenario
    });
  }
}

fs.writeFileSync(
  path.join(outDir, "merchant_orders.csv"),
  serializeRowsToCsv(
    [
      { key: "merchantOrderId", header: "merchantOrderId" },
      { key: "orderAmountPaise", header: "orderAmountPaise", numeric: true },
      { key: "currency", header: "currency" },
      { key: "status", header: "status" },
      { key: "createdAt", header: "createdAt" },
      { key: "customerReference", header: "customerReference" },
      { key: "notes", header: "notes" }
    ],
    orders
  )
);

fs.writeFileSync(
  path.join(outDir, "gateway_payments.csv"),
  serializeRowsToCsv(
    [
      { key: "gatewayPaymentId", header: "gatewayPaymentId" },
      { key: "merchantOrderId", header: "merchantOrderId" },
      { key: "paymentAmountPaise", header: "paymentAmountPaise", numeric: true },
      { key: "feePaise", header: "feePaise", numeric: true },
      { key: "taxPaise", header: "taxPaise", numeric: true },
      { key: "refundAmountPaise", header: "refundAmountPaise", numeric: true },
      { key: "currency", header: "currency" },
      { key: "status", header: "status" },
      { key: "method", header: "method" },
      { key: "gatewayCreatedAt", header: "gatewayCreatedAt" }
    ],
    payments
  )
);

fs.writeFileSync(
  path.join(outDir, "settlements.csv"),
  serializeRowsToCsv(
    [
      { key: "settlementRecordId", header: "settlementRecordId" },
      { key: "settlementId", header: "settlementId" },
      { key: "entityId", header: "entityId" },
      { key: "merchantOrderId", header: "merchantOrderId" },
      { key: "grossAmountPaise", header: "grossAmountPaise", numeric: true },
      { key: "feePaise", header: "feePaise", numeric: true },
      { key: "taxPaise", header: "taxPaise", numeric: true },
      { key: "netAmountPaise", header: "netAmountPaise", numeric: true },
      { key: "currency", header: "currency" },
      { key: "settledAt", header: "settledAt" },
      { key: "utr", header: "utr" },
      { key: "type", header: "type" }
    ],
    settlements
  )
);

const mlCsv = serializeRowsToCsv(
  [
    { key: "id", header: "id" },
    { key: "timestamp", header: "timestamp" },
    { key: "amount_paise", header: "amount_paise", numeric: true },
    { key: "fee_paise", header: "fee_paise", numeric: true },
    { key: "tax_paise", header: "tax_paise", numeric: true },
    { key: "fee_pct", header: "fee_pct", numeric: true },
    { key: "refund_ratio", header: "refund_ratio", numeric: true },
    { key: "settlement_delay_hours", header: "settlement_delay_hours", numeric: true },
    { key: "hour_utc", header: "hour_utc", numeric: true },
    { key: "day_of_week_utc", header: "day_of_week_utc", numeric: true },
    { key: "synthetic_is_anomaly", header: "synthetic_is_anomaly", numeric: true },
    { key: "synthetic_scenario", header: "synthetic_scenario" }
  ],
  mlRows
);
fs.writeFileSync(path.join(outDir, "ml_features.csv"), mlCsv);

const amountSorted = payments.map((p) => p.paymentAmountPaise).sort((a, b) => a - b);
const qualityReport = {
  datasetVersion: version,
  synthetic: true,
  generatedAtUtc: new Date().toISOString(),
  seed,
  recordCounts: {
    merchantOrders: orders.length,
    gatewayPayments: payments.length,
    settlements: settlements.length,
    mlFeatureRows: mlRows.length
  },
  missingValuesPct: {
    ordersCreatedAt: 0,
    paymentsMethod: 0,
    settlementUtr: 0
  },
  duplicatePct: { merchantOrders: 0, gatewayPayments: 0, settlements: 0 },
  invalidRecordCount: 0,
  unsupportedCurrencyCount: 0,
  amountDistributionPaise: {
    min: amountSorted[0] || 0,
    median: amountSorted[Math.floor(amountSorted.length / 2)] || 0,
    p95: amountSorted[Math.floor(amountSorted.length * 0.95)] || 0,
    max: amountSorted[amountSorted.length - 1] || 0
  },
  scenarioDistribution: scenarioCounts,
  warnings: [
    "SYNTHETIC_DATASET: Generated deterministically for testing, analytics demos, and offline ML experiments only."
  ]
};

const manifest = {
  datasetVersion: version,
  schemaVersion: "1.0",
  seed,
  synthetic: true,
  generatedAtUtc: qualityReport.generatedAtUtc,
  files: {
    merchantOrders: "merchant_orders.csv",
    gatewayPayments: "gateway_payments.csv",
    settlements: "settlements.csv",
    mlFeatures: "ml_features.csv",
    qualityReport: "data-quality-report.json"
  },
  sha256: {
    mlFeatures: crypto.createHash("sha256").update(mlCsv).digest("hex")
  }
};

fs.writeFileSync(path.join(outDir, "data-quality-report.json"), JSON.stringify(qualityReport, null, 2));
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));

console.log(JSON.stringify({ success: true, outDir, counts: qualityReport.recordCounts, scenarioCounts }, null, 2));
