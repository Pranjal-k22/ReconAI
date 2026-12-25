/**
 * Safe RFC-4180 CSV Serializer with Formula-Injection Neutralization.
 *
 * Untrusted text values starting with '=', '+', '-', '@', '\t', or '\r'
 * are prefixed with a single quote (') so spreadsheets never execute them as formulas.
 * Validated numeric fields passed with { numeric: true } remain unprefixed numbers.
 */

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function neutralizeFormulaCell(value) {
  const str = String(value);
  return FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
}

export function escapeCsvCell(value, { numeric = false } = {}) {
  if (value === null || value === undefined) {
    return "";
  }
  if (numeric && typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  }
  const safeStr = numeric ? String(value) : neutralizeFormulaCell(value);
  if (/[",\r\n]/.test(safeStr)) {
    return `"${safeStr.replace(/"/g, '""')}"`;
  }
  return safeStr;
}

/**
 * Serializes an array of row objects using an explicit column definition list.
 * Each column: { key, header, numeric?: boolean, get?: (row) => any }
 */
export function serializeRowsToCsv(columns, rows = []) {
  const headerLine = columns.map((c) => escapeCsvCell(c.header, { numeric: false })).join(",");
  const lines = [headerLine];

  for (const row of rows) {
    const line = columns
      .map((col) => {
        const rawVal = typeof col.get === "function" ? col.get(row) : row?.[col.key];
        return escapeCsvCell(rawVal, { numeric: Boolean(col.numeric) });
      })
      .join(",");
    lines.push(line);
  }

  return `${lines.join("\r\n")}\r\n`;
}
