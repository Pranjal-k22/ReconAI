import mongoose from "mongoose";
import { isGeminiConfigured } from "../ai/geminiService.js";
import { isRazorpayConfigured } from "./razorpayClient.js";
import { getEnv } from "../../config/env.js";

/**
 * Returns safe system integration capability status.
 * NEVER exposes secrets or authorization keys.
 */
export function getIntegrationStatus() {
  const env = getEnv();
  const razorpayMode = (env.RAZORPAY_MODE || process.env.RAZORPAY_MODE || "test").trim().toLowerCase();
  const geminiConfigured = isGeminiConfigured();
  const dbReadyState = mongoose.connection?.readyState;
  const dbStatus =
    dbReadyState === 1
      ? "connected"
      : dbReadyState === 2
      ? "connecting"
      : dbReadyState === 3
      ? "disconnecting"
      : "disconnected";

  return {
    database: {
      status: dbStatus
    },
    gemini: {
      configured: geminiConfigured,
      mode: geminiConfigured ? "LIVE" : "FALLBACK"
    },
    razorpay: {
      configured: isRazorpayConfigured(),
      mode: razorpayMode
    }
  };
}
