import crypto from "crypto";
import { AppError } from "../../utils/AppError.js";

/**
 * ReconAI 2.0 - RFC 6238 TOTP Two-Factor Authentication Service
 *
 * Uses Node.js built-in crypto exclusively (zero external dependencies):
 * - RFC 4648 Base32 secret generation & decoding
 * - RFC 6238 SHA-1 6-digit TOTP with 30-second step & ±1 clock skew window
 * - AES-256-GCM encryption at rest for TOTP secrets
 * - SHA-256 hashed single-use recovery codes (plaintext returned once)
 * - Replay protection via caller-persisted lastUsedStep
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;
const RECOVERY_CODE_COUNT = 8;

let devFallbackKey = null;

function resolveEncryptionKey() {
  const explicitKey = process.env.TOTP_ENCRYPTION_KEY;
  if (explicitKey && explicitKey.length >= 32) {
    return crypto.createHash("sha256").update(explicitKey).digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new AppError(
      "TOTP_ENCRYPTION_KEY (>= 32 chars) must be configured in production",
      500,
      "TOTP_KEY_MISSING"
    );
  }
  if (process.env.JWT_SECRET) {
    return crypto.createHash("sha256").update(`totp:${process.env.JWT_SECRET}`).digest();
  }
  if (!devFallbackKey) {
    devFallbackKey = crypto.randomBytes(32);
  }
  return devFallbackKey;
}

export function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";

  for (let i = 0; i < buffer.length; i += 1) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(str) {
  const clean = String(str || "")
    .toUpperCase()
    .replace(/=+$/g, "")
    .replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];

  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error("Invalid base32 character in TOTP secret");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function encryptTotpSecret(plaintextBase32) {
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextBase32, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptTotpSecret(encoded) {
  if (!encoded || typeof encoded !== "string") {
    throw new Error("Missing encrypted TOTP secret");
  }
  const parts = encoded.split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted TOTP secret");
  }
  const [ivHex, tagHex, ctHex] = parts;
  const key = resolveEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ctHex, "hex")),
    decipher.final()
  ]);
  return decrypted.toString("utf8");
}

export function computeHotp(secretBase32, counter) {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  let c = BigInt(counter);
  for (let i = 7; i >= 0; i -= 1) {
    buf[i] = Number(c & 0xffn);
    c >>= 8n;
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const code = binary % 10 ** TOTP_DIGITS;
  return String(code).padStart(TOTP_DIGITS, "0");
}

export function getTotpStep(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
}

/**
 * Verifies a 6-digit TOTP code against secretBase32 with ±1 step tolerance
 * and strict replay protection against lastUsedStep.
 *
 * @returns {{ valid: boolean, matchedStep?: number, replayed?: boolean }}
 */
export function verifyTotpCode({
  secretBase32,
  code,
  lastUsedStep = null,
  nowMs = Date.now()
}) {
  const normalizedCode = String(code || "").trim();
  if (!/^\d{6}$/.test(normalizedCode)) {
    return { valid: false };
  }

  const currentStep = getTotpStep(nowMs);
  const codeBuf = Buffer.from(normalizedCode, "utf8");

  for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta += 1) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = computeHotp(secretBase32, step);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (codeBuf.length === expectedBuf.length && crypto.timingSafeEqual(codeBuf, expectedBuf)) {
      if (lastUsedStep !== null && lastUsedStep !== undefined && step <= lastUsedStep) {
        return { valid: false, replayed: true, matchedStep: step };
      }
      return { valid: true, matchedStep: step };
    }
  }

  return { valid: false };
}

export function buildOtpAuthUri({ secretBase32, email, issuer = "ReconAI" }) {
  const encodedIssuer = encodeURIComponent(issuer);
  const encodedLabel = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${encodedLabel}?secret=${secretBase32}&issuer=${encodedIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}

export function hashRecoveryCode(code) {
  const normalized = String(code || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  const codes = [];
  const hashes = [];
  for (let i = 0; i < count; i += 1) {
    const raw = crypto.randomBytes(6).toString("hex").toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    codes.push(formatted);
    hashes.push(hashRecoveryCode(formatted));
  }
  return { codes, hashes };
}
