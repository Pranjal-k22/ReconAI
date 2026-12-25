import api from "./axios";

export async function downloadReportCsv(reportType, params = {}) {
  const res = await api.get(`/exports/${encodeURIComponent(reportType)}`, {
    params,
    responseType: "blob"
  });
  return res.data;
}

export function triggerBrowserDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
