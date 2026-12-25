import api from "./axios";

export const getAnalyticsOverview = (params = {}) =>
  api.get("/analytics/overview", { params }).then((r) => r.data.data);

export const getVolumeAnalytics = (params = {}) =>
  api.get("/analytics/volume", { params }).then((r) => r.data.data);

export const getReconciliationAnalytics = (params = {}) =>
  api.get("/analytics/reconciliation", { params }).then((r) => r.data.data);

export const getMismatchAnalytics = (params = {}) =>
  api.get("/analytics/mismatches", { params }).then((r) => r.data.data);

export const getFeeAnalytics = (params = {}) =>
  api.get("/analytics/fees", { params }).then((r) => r.data.data);

export const getSettlementAnalytics = (params = {}) =>
  api.get("/analytics/settlements", { params }).then((r) => r.data.data);

export const getExceptionAnalytics = (params = {}) =>
  api.get("/analytics/exceptions", { params }).then((r) => r.data.data);

export const getAiDecisionAnalytics = (params = {}) =>
  api.get("/analytics/ai-decisions", { params }).then((r) => r.data.data);

export const getTransactionsExplorer = (params = {}) =>
  api.get("/analytics/transactions", { params }).then((r) => r.data.data);
