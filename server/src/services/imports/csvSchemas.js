/**
 * Canonical CSV Import Schema Definitions & Sample Templates.
 * Aligned directly with existing ReconAI MongoDB models:
 *  - MerchantOrder
 *  - GatewayPayment
 *  - SettlementRecord
 */

export const SUPPORTED_CURRENCIES = Object.freeze(["INR"]);

export const CSV_SCHEMA_SPECS = Object.freeze({
  MERCHANT_ORDERS: {
    sourceType: "MERCHANT_ORDERS",
    label: "Merchant Orders CSV",
    description: "Order records exported from the merchant store or ERP.",
    naturalKeyField: "merchantOrderId",
    requiredLogicalFields: ["merchantOrderId", "amount", "currency", "status"],
    columns: [
      {
        canonical: "merchantOrderId",
        label: "Merchant Order ID",
        required: true,
        aliases: ["merchantorderid", "merchant_order_id", "order_id", "orderid"],
        description: "Unique merchant order identifier."
      },
      {
        canonical: "customerReference",
        label: "Customer / External Reference",
        required: false,
        aliases: ["customerreference", "customer_reference", "external_order_reference", "merchant_reference"],
        description: "Optional non-PII external reference."
      },
      {
        canonical: "amountPaise",
        label: "Order Amount (Paise)",
        required: false,
        aliases: ["orderamountpaise", "order_amount_paise", "amount_paise", "amountpaise"],
        description: "Exact integer amount in paise. Provide either this or amount (rupees)."
      },
      {
        canonical: "amountRupees",
        label: "Order Amount (INR)",
        required: false,
        aliases: ["amount", "order_amount", "amount_inr"],
        description: "Decimal rupee string with at most 2 fractional digits."
      },
      {
        canonical: "currency",
        label: "Currency",
        required: true,
        aliases: ["currency", "curr"],
        description: "ISO currency code (currently INR)."
      },
      {
        canonical: "status",
        label: "Order Status",
        required: true,
        aliases: ["status", "order_status", "orderstatus"],
        description: "One of CREATED, PENDING, PAID, PARTIALLY_PAID, CANCELLED, REFUNDED, FAILED, UNKNOWN."
      },
      {
        canonical: "createdAtSource",
        label: "Created At (ISO-8601 UTC)",
        required: false,
        aliases: ["createdatsource", "created_at", "createdat", "order_created_at"],
        description: "ISO-8601 timestamp with timezone (e.g., 2026-12-20T10:00:00Z)."
      },
      {
        canonical: "notes",
        label: "Notes",
        required: false,
        aliases: ["notes", "description", "remarks"],
        description: "Optional inert reference note (max 500 chars)."
      }
    ],
    sampleCsv:
      "merchantOrderId,orderAmountPaise,currency,status,createdAt,customerReference,notes\n" +
      "CSV-ORD-1001,150000,INR,PAID,2026-12-20T10:00:00Z,EXT-1001,Sample paid order\n" +
      "CSV-ORD-1002,250000,INR,CANCELLED,2026-12-20T11:30:00Z,EXT-1002,Sample cancelled order\n"
  },

  GATEWAY_PAYMENTS: {
    sourceType: "GATEWAY_PAYMENTS",
    label: "Gateway Payments CSV",
    description: "Payment capture/failure records exported from the payment gateway.",
    naturalKeyField: "gatewayPaymentId",
    requiredLogicalFields: ["gatewayPaymentId", "amount", "currency", "status"],
    columns: [
      {
        canonical: "gatewayPaymentId",
        label: "Gateway Payment ID",
        required: true,
        aliases: ["gatewaypaymentid", "gateway_payment_id", "payment_id", "transaction_id"],
        description: "Unique gateway payment identifier."
      },
      {
        canonical: "merchantOrderId",
        label: "Merchant Order ID",
        required: false,
        aliases: ["merchantorderid", "merchant_order_id", "order_id", "order_reference"],
        description: "Linked merchant order identifier."
      },
      {
        canonical: "amountPaise",
        label: "Payment Amount (Paise)",
        required: false,
        aliases: ["paymentamountpaise", "payment_amount_paise", "amount_paise", "amountpaise"],
        description: "Exact integer amount in paise."
      },
      {
        canonical: "amountRupees",
        label: "Payment Amount (INR)",
        required: false,
        aliases: ["amount", "payment_amount", "amount_inr"],
        description: "Decimal rupee string with at most 2 fractional digits."
      },
      {
        canonical: "currency",
        label: "Currency",
        required: true,
        aliases: ["currency", "curr"],
        description: "ISO currency code (currently INR)."
      },
      {
        canonical: "status",
        label: "Payment Status",
        required: true,
        aliases: ["status", "payment_status", "paymentstatus"],
        description: "One of CREATED, AUTHORIZED, CAPTURED, FAILED, REFUNDED, PARTIALLY_REFUNDED, UNKNOWN."
      },
      {
        canonical: "method",
        label: "Payment Method",
        required: false,
        aliases: ["method", "payment_method"],
        description: "One of CARD, UPI, NETBANKING, WALLET, EMI, BANK_TRANSFER, OTHER, UNKNOWN."
      },
      {
        canonical: "feePaise",
        label: "Fee (Paise)",
        required: false,
        aliases: ["feepaise", "fee_paise", "fee_amount_paise"],
        description: "Exact integer gateway fee in paise."
      },
      {
        canonical: "feeRupees",
        label: "Fee (INR)",
        required: false,
        aliases: ["fee", "fee_amount"],
        description: "Decimal gateway fee in rupees."
      },
      {
        canonical: "taxPaise",
        label: "Tax (Paise)",
        required: false,
        aliases: ["taxpaise", "tax_paise", "tax_amount_paise"],
        description: "Exact integer tax in paise."
      },
      {
        canonical: "taxRupees",
        label: "Tax (INR)",
        required: false,
        aliases: ["tax", "tax_amount"],
        description: "Decimal tax in rupees."
      },
      {
        canonical: "refundAmountPaise",
        label: "Refund Amount (Paise)",
        required: false,
        aliases: ["refundamountpaise", "refund_amount_paise", "amount_refunded_paise"],
        description: "Exact integer refunded amount in paise."
      },
      {
        canonical: "gatewayCreatedAt",
        label: "Payment Timestamp (ISO-8601 UTC)",
        required: false,
        aliases: ["gatewaycreatedat", "gateway_created_at", "payment_created_at", "captured_at", "created_at", "payment_date"],
        description: "ISO-8601 timestamp with timezone."
      }
    ],
    sampleCsv:
      "gatewayPaymentId,merchantOrderId,paymentAmountPaise,feePaise,taxPaise,currency,status,method,gatewayCreatedAt\n" +
      "CSV-PAY-1001,CSV-ORD-1001,150000,3000,540,INR,CAPTURED,UPI,2026-12-20T10:02:00Z\n" +
      "CSV-PAY-1002,CSV-ORD-1002,250000,5000,900,INR,CAPTURED,CARD,2026-12-20T11:45:00Z\n"
  },

  SETTLEMENTS: {
    sourceType: "SETTLEMENTS",
    label: "Bank Settlements CSV",
    description: "Settlement payout and UTR records from bank/gateway settlement reports.",
    naturalKeyField: "settlementRecordId",
    requiredLogicalFields: ["settlementRecordId", "settlementId", "grossAmount", "netAmount", "currency"],
    columns: [
      {
        canonical: "settlementRecordId",
        label: "Settlement Record ID",
        required: true,
        aliases: ["settlementrecordid", "settlement_record_id", "record_id"],
        description: "Unique settlement line-item identifier."
      },
      {
        canonical: "settlementId",
        label: "Settlement Batch ID",
        required: true,
        aliases: ["settlementid", "settlement_id", "payout_id"],
        description: "Settlement batch identifier."
      },
      {
        canonical: "entityId",
        label: "Gateway Payment ID",
        required: false,
        aliases: ["entityid", "entity_id", "gateway_payment_id", "payment_reference", "payment_id"],
        description: "Linked gateway payment identifier."
      },
      {
        canonical: "merchantOrderId",
        label: "Merchant Order ID",
        required: false,
        aliases: ["merchantorderid", "merchant_order_id", "order_id"],
        description: "Linked merchant order identifier."
      },
      {
        canonical: "grossAmountPaise",
        label: "Gross Amount (Paise)",
        required: false,
        aliases: ["grossamountpaise", "gross_amount_paise"],
        description: "Exact integer gross settlement amount in paise."
      },
      {
        canonical: "grossAmountRupees",
        label: "Gross Amount (INR)",
        required: false,
        aliases: ["gross_amount", "gross"],
        description: "Decimal gross settlement amount in rupees."
      },
      {
        canonical: "feePaise",
        label: "Fee (Paise)",
        required: false,
        aliases: ["feepaise", "fee_paise", "fee_amount_paise"],
        description: "Exact integer fee in paise."
      },
      {
        canonical: "feeRupees",
        label: "Fee (INR)",
        required: false,
        aliases: ["fee", "fee_amount"],
        description: "Decimal fee in rupees."
      },
      {
        canonical: "taxPaise",
        label: "Tax (Paise)",
        required: false,
        aliases: ["taxpaise", "tax_paise", "tax_amount_paise"],
        description: "Exact integer tax in paise."
      },
      {
        canonical: "taxRupees",
        label: "Tax (INR)",
        required: false,
        aliases: ["tax", "tax_amount"],
        description: "Decimal tax in rupees."
      },
      {
        canonical: "netAmountPaise",
        label: "Net Amount (Paise)",
        required: false,
        aliases: ["netamountpaise", "net_amount_paise"],
        description: "Exact integer net settlement amount in paise."
      },
      {
        canonical: "netAmountRupees",
        label: "Net Amount (INR)",
        required: false,
        aliases: ["net_amount", "net"],
        description: "Decimal net settlement amount in rupees."
      },
      {
        canonical: "currency",
        label: "Currency",
        required: true,
        aliases: ["currency", "curr"],
        description: "ISO currency code (currently INR)."
      },
      {
        canonical: "settledAt",
        label: "Settled At (ISO-8601 UTC)",
        required: false,
        aliases: ["settledat", "settled_at", "settlement_date"],
        description: "ISO-8601 timestamp with timezone."
      },
      {
        canonical: "utr",
        label: "Bank UTR / Reference",
        required: false,
        aliases: ["utr", "bank_reference", "bank_ref"],
        description: "Bank settlement reference / UTR."
      },
      {
        canonical: "type",
        label: "Record Type",
        required: false,
        aliases: ["type", "settlement_type", "settlement_status"],
        description: "One of PAYMENT, REFUND, ADJUSTMENT, TRANSFER, FEE, OTHER, UNKNOWN."
      }
    ],
    sampleCsv:
      "settlementRecordId,settlementId,entityId,merchantOrderId,grossAmountPaise,feePaise,taxPaise,netAmountPaise,currency,settledAt,utr,type\n" +
      "CSV-STL-1001,SETL-20261220,CSV-PAY-1001,CSV-ORD-1001,150000,3000,540,146460,INR,2026-12-21T10:00:00Z,UTR20261221001,PAYMENT\n"
  }
});

export function getCsvSchemaSpec(sourceType) {
  const key = String(sourceType || "").trim().toUpperCase();
  return CSV_SCHEMA_SPECS[key] || null;
}

export function buildAliasMap(spec) {
  const map = new Map();
  for (const col of spec.columns) {
    map.set(col.canonical.toLowerCase(), col.canonical);
    for (const alias of col.aliases) {
      map.set(alias.toLowerCase().trim(), col.canonical);
    }
  }
  return map;
}
