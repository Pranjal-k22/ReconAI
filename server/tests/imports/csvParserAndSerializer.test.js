import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  parseRupeesStringToPaise,
  parseExplicitPaise,
  parseStrictIsoDate,
  streamAndValidateCsv
} from "../../src/services/imports/csvParser.js";
import { serializeRowsToCsv, neutralizeFormulaCell } from "../../src/services/exports/csvSerializer.js";

const tempFiles = [];
function writeTempCsv(content) {
  const fp = path.join(os.tmpdir(), `reconai-csv-test-${Date.now()}-${Math.random().toString(36).slice(2)}.csv`);
  fs.writeFileSync(fp, content, "utf8");
  tempFiles.push(fp);
  return fp;
}

afterEach(() => {
  while (tempFiles.length) {
    const f = tempFiles.pop();
    try { fs.unlinkSync(f); } catch {}
  }
});

describe("Exact Monetary & Date Parsers", () => {
  it("converts decimal rupee strings to exact integer paise without float drift", () => {
    expect(parseRupeesStringToPaise("1499.50").value).toBe(149950);
    expect(parseRupeesStringToPaise("19.99").value).toBe(1999);
    expect(parseRupeesStringToPaise("0.01").value).toBe(1);
    expect(parseRupeesStringToPaise("100").value).toBe(10000);
    expect(parseRupeesStringToPaise("100.123").error).toMatch(/2 fraction/);
    expect(parseRupeesStringToPaise("-5.00").error).toBeTruthy();
    expect(parseRupeesStringToPaise("99999999999999999").error).toMatch(/safe integer/);
  });

  it("validates explicit paise integers strictly", () => {
    expect(parseExplicitPaise("150000").value).toBe(150000);
    expect(parseExplicitPaise("150.5").error).toMatch(/integer/);
    expect(parseExplicitPaise("-10").error).toBeTruthy();
    expect(parseExplicitPaise("100 INR").error).toBeTruthy();
  });

  it("requires explicit ISO-8601 timezone and never substitutes now", () => {
    expect(parseStrictIsoDate("2026-12-20T10:00:00Z").value).toBeInstanceOf(Date);
    expect(parseStrictIsoDate("2026-12-20T15:30:00+05:30").value).toBeInstanceOf(Date);
    expect(parseStrictIsoDate("20/12/2026").error).toBeTruthy();
    expect(parseStrictIsoDate("not-a-date").error).toBeTruthy();
    expect(parseStrictIsoDate("").value).toBeNull();
  });
});

describe("Streaming CSV Parser Validation", () => {
  it("handles UTF-8 BOM, quoted commas, escaped quotes, and ignores forged tenantId", async () => {
    const fp = writeTempCsv(
      '\uFEFFmerchantOrderId,tenantId,amount,currency,status,createdAt,notes\n' +
      'ORD-CSV-1,evil_tenant,1500.50,INR,PAID,2026-12-20T10:00:00Z,"Customer said ""hello, world"""\n' +
      'ORD-CSV-2,evil_tenant,250,INR,CANCELLED,2026-12-20T11:00:00Z,\n'
    );
    const res = await streamAndValidateCsv({
      filePath: fp,
      sourceType: "MERCHANT_ORDERS",
      tenantId: "tenant_real",
      importBatchId: "IMP-TEST-1"
    });
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].normalizedData.tenantId).toBe("tenant_real");
    expect(res.rows[0].normalizedData.amountPaise).toBe(150050);
    expect(res.rows[0].normalizedData.notes).toBe('Customer said "hello, world"');
    expect(res.rows[0].validationStatus).toBe("WARNING");
    expect(res.rows[0].validationErrors[0].errorCode).toBe("TENANT_COLUMN_IGNORED");
  });

  it("flags duplicates within file, invalid currencies, and invalid dates", async () => {
    const fp = writeTempCsv(
      "gatewayPaymentId,merchantOrderId,paymentAmountPaise,currency,status,gatewayCreatedAt\n" +
      "PAY-1,ORD-1,10000,INR,CAPTURED,2026-12-20T10:00:00Z\n" +
      "PAY-1,ORD-1,10000,INR,CAPTURED,2026-12-20T10:00:00Z\n" +
      "PAY-2,ORD-2,10000,USD,CAPTURED,2026-12-20T10:00:00Z\n" +
      "PAY-3,ORD-3,10000,INR,CAPTURED,bad-date\n"
    );
    const res = await streamAndValidateCsv({
      filePath: fp,
      sourceType: "GATEWAY_PAYMENTS",
      tenantId: "tenant_a",
      importBatchId: "IMP-TEST-2"
    });
    expect(res.withinFileDuplicates).toBe(1);
    expect(res.rows[0].validationStatus).toBe("VALID");
    expect(res.rows[1].validationStatus).toBe("DUPLICATE");
    expect(res.rows[2].validationStatus).toBe("INVALID");
    expect(res.rows[2].validationErrors.some((e) => e.errorCode === "UNSUPPORTED_CURRENCY")).toBe(true);
    expect(res.rows[3].validationStatus).toBe("INVALID");
    expect(res.rows[3].validationErrors.some((e) => e.errorCode === "INVALID_DATE")).toBe(true);
  });

  it("rejects duplicate headers, missing required headers, and oversized row counts", async () => {
    const dupFp = writeTempCsv("merchantOrderId,merchantOrderId,amount,currency,status\n1,1,10,INR,PAID\n");
    await expect(
      streamAndValidateCsv({ filePath: dupFp, sourceType: "MERCHANT_ORDERS", tenantId: "t", importBatchId: "b" })
    ).rejects.toThrow(/Duplicate CSV header/);

    const missFp = writeTempCsv("merchantOrderId,currency\n1,INR\n");
    await expect(
      streamAndValidateCsv({ filePath: missFp, sourceType: "MERCHANT_ORDERS", tenantId: "t", importBatchId: "b" })
    ).rejects.toThrow(/Missing required CSV columns/);

    const manyFp = writeTempCsv(
      "merchantOrderId,amount,currency,status\nO1,10,INR,PAID\nO2,10,INR,PAID\nO3,10,INR,PAID\n"
    );
    await expect(
      streamAndValidateCsv({ filePath: manyFp, sourceType: "MERCHANT_ORDERS", tenantId: "t", importBatchId: "b", maxRows: 2 })
    ).rejects.toThrow(/maximum allowed row count/);
  });

  it("validates settlements CSV including negative netAmount adjustments", async () => {
    const fp = writeTempCsv(
      "settlementRecordId,settlementId,entityId,merchantOrderId,grossAmountPaise,feePaise,taxPaise,netAmountPaise,currency,settledAt,utr,type\n" +
      "STL-1,SETL-1,PAY-1,ORD-1,100000,2000,360,97640,INR,2026-12-21T10:00:00Z,UTR001,PAYMENT\n" +
      "STL-2,SETL-1,PAY-2,ORD-2,1000,2000,360,-1360,INR,2026-12-21T10:00:00Z,UTR002,ADJUSTMENT\n"
    );
    const res = await streamAndValidateCsv({
      filePath: fp,
      sourceType: "SETTLEMENTS",
      tenantId: "tenant_a",
      importBatchId: "IMP-STL-1"
    });
    expect(res.rows[0].validationStatus).toBe("VALID");
    expect(res.rows[1].validationStatus).toBe("VALID");
    expect(res.rows[1].normalizedData.netAmountPaise).toBe(-1360);
  });
});

describe("Safe CSV Export Serializer & Formula Injection Protection", () => {
  it("neutralizes dangerous formula prefixes on text cells while keeping numeric fields unprefixed", () => {
    expect(neutralizeFormulaCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(neutralizeFormulaCell("+1+1")).toBe("'+1+1");
    expect(neutralizeFormulaCell("-2+3")).toBe("'-2+3");
    expect(neutralizeFormulaCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(neutralizeFormulaCell("\tmalicious")).toBe("'\tmalicious");

    const csv = serializeRowsToCsv(
      [
        { key: "note", header: "note" },
        { key: "amountPaise", header: "amountPaise", numeric: true },
        { key: "diffPaise", header: "diffPaise", numeric: true }
      ],
      [{ note: '=HYPERLINK("http://evil")', amountPaise: 150000, diffPaise: -500 }]
    );
    expect(csv).toContain("note,amountPaise,diffPaise\r\n");
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")",150000,-500');
  });
});
