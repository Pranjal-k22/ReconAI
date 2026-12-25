import api from "./axios";

export async function getCsvSchemas() {
  const res = await api.get("/imports/schemas");
  return res.data.data;
}

export async function downloadCsvTemplate(sourceType) {
  const res = await api.get(`/imports/templates/${encodeURIComponent(sourceType)}`, {
    responseType: "blob"
  });
  return res.data;
}

export async function previewCsvUpload(sourceType, file, { idempotencyKey, tenantId } = {}) {
  const formData = new FormData();
  formData.append("file", file);
  const headers = { "Content-Type": "multipart/form-data" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const params = tenantId ? { tenantId } : undefined;
  const res = await api.post(`/imports/${encodeURIComponent(sourceType)}/preview`, formData, {
    headers,
    params
  });
  return res.data.data;
}

export async function listImportBatches(params = {}) {
  const res = await api.get("/imports", { params });
  return res.data.data;
}

export async function getImportBatch(batchId) {
  const res = await api.get(`/imports/${encodeURIComponent(batchId)}`);
  return res.data.data;
}

export async function getImportBatchRows(batchId, params = {}) {
  const res = await api.get(`/imports/${encodeURIComponent(batchId)}/rows`, { params });
  return res.data.data;
}

export async function commitImportBatch(batchId, tenantId) {
  const params = tenantId ? { tenantId } : undefined;
  const res = await api.post(`/imports/${encodeURIComponent(batchId)}/commit`, {}, { params });
  return res.data.data;
}

export async function reconcileImportBatch(batchId, payload = {}, tenantId) {
  const params = tenantId ? { tenantId } : undefined;
  const res = await api.post(`/imports/${encodeURIComponent(batchId)}/reconcile`, payload, { params });
  return res.data.data;
}

export async function getImportBatchResults(batchId) {
  const res = await api.get(`/imports/${encodeURIComponent(batchId)}/results`);
  return res.data.data;
}

export async function cancelImportBatch(batchId, reason) {
  const res = await api.post(`/imports/${encodeURIComponent(batchId)}/cancel`, { reason });
  return res.data.data;
}
