import api from "./axios";

export const getMlStatus = () => api.get("/ml/status").then((r) => r.data.data);

export const getMlAnomalies = (params = {}) =>
  api.get("/ml/anomalies", { params }).then((r) => r.data.data);

export const triggerMlScoring = (payload = {}, tenantId) =>
  api
    .post("/ml/score", payload, { params: tenantId ? { tenantId } : undefined })
    .then((r) => r.data.data);
