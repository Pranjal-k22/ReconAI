import React, { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import {
  Upload,
  Play,
  Database,
  FileSpreadsheet,
  ShieldCheck,
  Download,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  GitCompareArrows,
  Ban
} from "lucide-react";
import { createRun } from "../api/reconciliationApi";
import {
  downloadCsvTemplate,
  previewCsvUpload,
  listImportBatches,
  commitImportBatch,
  reconcileImportBatch,
  cancelImportBatch
} from "../api/importApi";
import { triggerBrowserDownload } from "../api/exportApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { Badge } from "../components/common/Badge";
import { Pagination } from "../components/common/Pagination";
import { useToast } from "../components/common/ToastContext";

const SOURCE_OPTIONS = [
  {
    key: "MERCHANT_ORDERS",
    label: "Merchant Orders CSV",
    required: "merchantOrderId, amount/amountPaise, currency, status",
    optional: "createdAt, customerReference, notes"
  },
  {
    key: "GATEWAY_PAYMENTS",
    label: "Gateway Payments CSV",
    required: "gatewayPaymentId, amount/amountPaise, currency, status",
    optional: "merchantOrderId, method, fee, tax, refundAmountPaise, gatewayCreatedAt"
  },
  {
    key: "SETTLEMENTS",
    label: "Bank Settlements CSV",
    required: "settlementRecordId, settlementId, grossAmount, netAmount, currency",
    optional: "entityId, merchantOrderId, fee, tax, settledAt, utr, type"
  }
];

function statusBadgeVariant(status) {
  if (["COMPLETED", "COMMITTED"].includes(status)) return "emerald";
  if (["PREVIEWED", "RECONCILING", "COMMITTING"].includes(status)) return "indigo";
  if (["VALIDATION_FAILED", "COMMIT_FAILED", "RECONCILIATION_FAILED", "CANCELLED"].includes(status)) return "rose";
  return "amber";
}

export default function ImportDataPage() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const fileInputRef = useRef(null);

  const isAdmin = String(user?.role || "").toUpperCase() === "ADMIN";
  const needsExplicitTenant = isAdmin && !user?.tenantId;

  const [sourceType, setSourceType] = useState("MERCHANT_ORDERS");
  const [targetTenantId, setTargetTenantId] = useState("tenant_default");
  const [selectedFile, setSelectedFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);

  const [validating, setValidating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [previewResult, setPreviewResult] = useState(null);
  const [uploadError, setUploadError] = useState(null);

  const [batches, setBatches] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, pages: 1 });
  const [page, setPage] = useState(1);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [companionIds, setCompanionIds] = useState("");
  const [runningBenchmark, setRunningBenchmark] = useState(false);

  const loadBatches = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoadingBatches(true);
    try {
      const data = await listImportBatches({ page, limit: 10 });
      setBatches(data?.batches || []);
      setPagination(data?.pagination || { page: 1, limit: 10, total: 0, pages: 1 });
    } catch (err) {
      addToast(err.message || "Unable to load import history.", "error");
    } finally {
      setLoadingBatches(false);
    }
  }, [isAuthenticated, page, addToast]);

  useEffect(() => {
    if (authLoading || !isAuthenticated) return;
    loadBatches();
  }, [authLoading, isAuthenticated, loadBatches]);

  const handleTemplateDownload = async (type) => {
    try {
      const blob = await downloadCsvTemplate(type);
      triggerBrowserDownload(blob, `${type.toLowerCase()}_template.csv`);
      addToast(`Downloaded ${type} template.`, "success");
    } catch (err) {
      addToast(err.message || "Template download failed.", "error");
    }
  };

  const handleValidatePreview = async () => {
    if (!selectedFile) {
      setUploadError("Please select a .csv file first.");
      return;
    }
    setUploadError(null);
    setValidating(true);
    try {
      const idemKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `csv_${Date.now()}`;
      const res = await previewCsvUpload(sourceType, selectedFile, {
        idempotencyKey: idemKey,
        tenantId: needsExplicitTenant ? targetTenantId.trim() : undefined
      });
      setPreviewResult(res);
      addToast(
        `Validated ${res.batch.totalRows} row(s): ${res.batch.validRows} valid, ${res.batch.invalidRows} invalid, ${res.batch.duplicateRows} duplicate.`,
        res.batch.validRows > 0 ? "success" : "warning"
      );
      loadBatches();
    } catch (err) {
      setUploadError(err.message || "CSV validation failed.");
    } finally {
      setValidating(false);
    }
  };

  const handleCommitBatch = async (batchId) => {
    setCommitting(true);
    try {
      const res = await commitImportBatch(
        batchId,
        needsExplicitTenant ? targetTenantId.trim() : undefined
      );
      setPreviewResult((prev) =>
        prev && prev.batch.importBatchId === batchId ? { ...prev, batch: res.batch } : prev
      );
      addToast(
        res.isReplay
          ? `Batch ${batchId} was already committed.`
          : `Committed ${res.batch.committedRows} record(s) from ${batchId}.`,
        "success"
      );
      loadBatches();
    } catch (err) {
      addToast(err.message || "Failed to commit batch.", "error");
    } finally {
      setCommitting(false);
    }
  };

  const handleReconcileBatch = async (batchId) => {
    setReconciling(true);
    try {
      const companions = companionIds
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await reconcileImportBatch(
        batchId,
        companions.length > 0 ? { companionBatchIds: companions } : {},
        needsExplicitTenant ? targetTenantId.trim() : undefined
      );
      setPreviewResult((prev) =>
        prev && prev.batch.importBatchId === batchId ? { ...prev, batch: res.batch } : prev
      );
      addToast(`Reconciliation completed! Run ID: ${res.run.runId}`, "success");
      loadBatches();
    } catch (err) {
      addToast(err.message || "Batch reconciliation failed.", "error");
    } finally {
      setReconciling(false);
    }
  };

  const handleCancelBatch = async (batchId) => {
    try {
      await cancelImportBatch(batchId, "Cancelled by operator in UI");
      addToast(`Cancelled batch ${batchId}.`, "info");
      setPreviewResult((prev) =>
        prev && prev.batch.importBatchId === batchId ? null : prev
      );
      loadBatches();
    } catch (err) {
      addToast(err.message || "Unable to cancel batch.", "error");
    }
  };

  const handleRunSyntheticBenchmark = async () => {
    setRunningBenchmark(true);
    try {
      const result = await createRun({
        name: "ReconAI Demo Benchmark",
        sourceMode: "SYNTHETIC"
      });
      addToast(
        `Synthetic benchmark completed! ${result.processedRecords || 120} scenarios processed.`,
        "success"
      );
      navigate(`/runs/${result.runId}`);
    } catch (err) {
      addToast(err.message || "Failed to trigger synthetic benchmark.", "error");
    } finally {
      setRunningBenchmark(false);
    }
  };

  const currentSpec = SOURCE_OPTIONS.find((s) => s.key === sourceType);
  const activeStep = !selectedFile
    ? 1
    : !previewResult
    ? 2
    : previewResult.batch.status === "PREVIEWED"
    ? 4
    : previewResult.batch.status === "COMMITTED"
    ? 6
    : previewResult.batch.status === "COMPLETED"
    ? 7
    : 3;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Data Import & CSV Pipeline"
        subtitle="Validate, preview, commit, and reconcile Merchant Orders, Gateway Payments, and Bank Settlements."
        action={
          <Button variant="secondary" icon={RefreshCw} onClick={loadBatches}>
            Refresh History
          </Button>
        }
      />

      {/* Stepper */}
      <div className="grid grid-cols-2 sm:grid-cols-7 gap-2 text-[11px]">
        {[
          "1. Select Source",
          "2. Upload CSV",
          "3. Validate",
          "4. Review",
          "5. Commit",
          "6. Reconcile",
          "7. Results"
        ].map((label, idx) => {
          const active = idx + 1 <= activeStep;
          return (
            <div
              key={label}
              className={`px-2 py-1.5 rounded-lg border text-center font-medium ${
                active
                  ? "bg-indigo-50 border-indigo-200 text-indigo-800"
                  : "bg-slate-50 border-slate-200 text-slate-400"
              }`}
            >
              {label}
            </div>
          );
        })}
      </div>

      {/* Main CSV Import Card */}
      <Card
        header={
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center space-x-2">
              <FileSpreadsheet className="w-5 h-5 text-indigo-600" />
              <h3 className="text-sm font-semibold text-slate-800">CSV Stream Upload & Validation</h3>
            </div>
            <Badge variant={isAdmin ? "emerald" : "amber"}>
              {isAdmin ? "ADMIN Upload Enabled" : "Read-Only (ADMIN required to upload)"}
            </Badge>
          </div>
        }
      >
        <div className="space-y-5 text-xs">
          {/* Step 1: Source Type Selection */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {SOURCE_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setSourceType(opt.key);
                  setPreviewResult(null);
                  setUploadError(null);
                }}
                className={`p-4 text-left rounded-xl border transition-all ${
                  sourceType === opt.key
                    ? "border-indigo-500 bg-indigo-50/60 ring-1 ring-indigo-500"
                    : "border-slate-200 bg-white hover:border-slate-300"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">{opt.label}</span>
                  <span
                    className="text-[11px] text-indigo-600 hover:underline inline-flex items-center gap-1"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTemplateDownload(opt.key);
                    }}
                  >
                    <Download className="w-3 h-3" /> Template
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-600">
                  <strong>Required:</strong> {opt.required}
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  <strong>Optional:</strong> {opt.optional}
                </p>
              </button>
            ))}
          </div>

          {needsExplicitTenant && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center gap-3">
              <label htmlFor="import-tenant" className="font-semibold text-slate-700">
                Target Tenant ID (Global Admin):
              </label>
              <input
                id="import-tenant"
                type="text"
                value={targetTenantId}
                onChange={(e) => setTargetTenantId(e.target.value)}
                className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-slate-900 font-mono text-xs w-56"
                placeholder="tenant_default"
              />
              <span className="text-[11px] text-slate-500">
                CSV tenantId columns are ignored; records are bound to this authorized scope.
              </span>
            </div>
          )}

          {/* Step 2: Drag & Drop Upload */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) {
                setSelectedFile(f);
                setPreviewResult(null);
                setUploadError(null);
              }
            }}
            className={`border-2 border-dashed rounded-xl p-6 text-center transition-colors ${
              isDragging
                ? "border-indigo-500 bg-indigo-50"
                : "border-slate-300 bg-slate-50/70"
            }`}
          >
            <Upload className="w-8 h-8 text-slate-400 mx-auto mb-2" />
            <p className="font-medium text-slate-800">
              {selectedFile
                ? `Selected: ${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`
                : `Drop your ${currentSpec?.label} here, or browse`}
            </p>
            <p className="text-[11px] text-slate-500 mt-1">
              UTF-8 CSV only · Max 10 MB · Max 50,000 rows · No records are written until you confirm commit.
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setSelectedFile(f);
                  setPreviewResult(null);
                  setUploadError(null);
                }
              }}
            />
            <div className="mt-4 flex items-center justify-center gap-2">
              <Button variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={!isAdmin}>
                Browse CSV File
              </Button>
              <Button
                variant="primary"
                icon={CheckCircle2}
                loading={validating}
                disabled={!isAdmin || !selectedFile}
                onClick={handleValidatePreview}
              >
                Validate & Preview
              </Button>
            </div>
          </div>

          {uploadError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-700 flex items-center gap-2">
              <XCircle className="w-4 h-4 flex-shrink-0" />
              <span>{uploadError}</span>
            </div>
          )}

          {/* Step 3-6: Validation Preview */}
          {previewResult?.batch && (
            <div className="p-4 border border-slate-200 rounded-xl bg-white space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Batch {previewResult.batch.importBatchId}
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    {previewResult.batch.originalFilename} · {previewResult.batch.sourceType}
                  </p>
                </div>
                <Badge variant={statusBadgeVariant(previewResult.batch.status)}>
                  {previewResult.batch.status}
                </Badge>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-[11px] text-slate-500">Total Rows</div>
                  <div className="text-lg font-bold text-slate-900">{previewResult.batch.totalRows}</div>
                </div>
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                  <div className="text-[11px] text-emerald-700">Valid Rows</div>
                  <div className="text-lg font-bold text-emerald-800">{previewResult.batch.validRows}</div>
                </div>
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200">
                  <div className="text-[11px] text-rose-700">Invalid Rows</div>
                  <div className="text-lg font-bold text-rose-800">{previewResult.batch.invalidRows}</div>
                </div>
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200">
                  <div className="text-[11px] text-amber-700">Duplicates</div>
                  <div className="text-lg font-bold text-amber-800">{previewResult.batch.duplicateRows}</div>
                </div>
                <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200">
                  <div className="text-[11px] text-indigo-700">Committed</div>
                  <div className="text-lg font-bold text-indigo-800">{previewResult.batch.committedRows || 0}</div>
                </div>
              </div>

              {previewResult.validationErrors?.length > 0 && (
                <div className="border border-amber-200 bg-amber-50/50 rounded-lg p-3 space-y-1 max-h-48 overflow-y-auto">
                  <div className="font-semibold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" /> Validation Messages ({previewResult.validationErrors.length})
                  </div>
                  {previewResult.validationErrors.slice(0, 25).map((e, i) => (
                    <div key={i} className="text-[11px] text-amber-800 font-mono">
                      Row {e.rowNumber} [{e.columnName}] ({e.errorCode}): {e.understandableMessage}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {previewResult.batch.status === "PREVIEWED" && isAdmin && (
                  <>
                    <Button
                      variant="primary"
                      icon={CheckCircle2}
                      loading={committing}
                      onClick={() => handleCommitBatch(previewResult.batch.importBatchId)}
                    >
                      Confirm & Commit {previewResult.batch.validRows} Valid Row(s)
                    </Button>
                    <Button
                      variant="secondary"
                      icon={Ban}
                      onClick={() => handleCancelBatch(previewResult.batch.importBatchId)}
                    >
                      Cancel Batch
                    </Button>
                  </>
                )}
                {["COMMITTED", "PARTIALLY_COMMITTED", "RECONCILIATION_FAILED"].includes(
                  previewResult.batch.status
                ) &&
                  isAdmin && (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={companionIds}
                        onChange={(e) => setCompanionIds(e.target.value)}
                        placeholder="Optional companion batch IDs (comma-separated)"
                        className="px-3 py-1.5 rounded-md border border-slate-300 text-xs font-mono w-72"
                      />
                      <Button
                        variant="primary"
                        icon={GitCompareArrows}
                        loading={reconciling}
                        onClick={() => handleReconcileBatch(previewResult.batch.importBatchId)}
                      >
                        Start Batch Reconciliation
                      </Button>
                    </div>
                  )}
                {previewResult.batch.linkedRunId && (
                  <Button
                    variant="secondary"
                    onClick={() => navigate(`/runs/${previewResult.batch.linkedRunId}`)}
                  >
                    View Reconciliation Run ({previewResult.batch.linkedRunId})
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Import History */}
      <Card
        header={
          <h3 className="text-sm font-semibold text-slate-800">Import Batch History</h3>
        }
      >
        {loadingBatches ? (
          <div className="py-8 text-center text-xs text-slate-400">Loading import history...</div>
        ) : batches.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">No CSV import batches yet.</div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[11px]">
                  <tr>
                    <th className="px-3 py-2">Batch ID</th>
                    <th className="px-3 py-2">Source</th>
                    <th className="px-3 py-2">File</th>
                    <th className="px-3 py-2">Rows (V/I/D)</th>
                    <th className="px-3 py-2">Committed</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batches.map((b) => (
                    <tr key={b.importBatchId} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono text-slate-800">{b.importBatchId}</td>
                      <td className="px-3 py-2">{b.sourceType}</td>
                      <td className="px-3 py-2 truncate max-w-[180px]">{b.originalFilename}</td>
                      <td className="px-3 py-2 font-mono">
                        {b.validRows}/{b.invalidRows}/{b.duplicateRows}
                      </td>
                      <td className="px-3 py-2 font-mono">{b.committedRows || 0}</td>
                      <td className="px-3 py-2">
                        <Badge variant={statusBadgeVariant(b.status)}>{b.status}</Badge>
                      </td>
                      <td className="px-3 py-2">
                        {b.linkedRunId ? (
                          <button
                            type="button"
                            className="text-indigo-600 hover:underline font-medium"
                            onClick={() => navigate(`/runs/${b.linkedRunId}`)}
                          >
                            View Run
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="text-slate-600 hover:underline font-medium"
                            onClick={() =>
                              setPreviewResult({
                                batch: b,
                                validationErrors: b.validationErrorsSummary || []
                              })
                            }
                          >
                            Inspect
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pagination={pagination} onPageChange={setPage} />
          </div>
        )}
      </Card>

      {/* Preserved Synthetic Benchmark */}
      <Card
        header={
          <div className="flex items-center space-x-2">
            <Database className="w-5 h-5 text-slate-600" />
            <h3 className="text-sm font-semibold text-slate-800">Synthetic Benchmark Dataset (120 Scenarios)</h3>
          </div>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-600">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Deterministic 120-scenario benchmark (GroundTruth isolated from matching engine).</span>
          </div>
          <Button
            variant="secondary"
            icon={Play}
            loading={runningBenchmark}
            disabled={!isAdmin}
            onClick={handleRunSyntheticBenchmark}
          >
            Run Synthetic Benchmark
          </Button>
        </div>
      </Card>
    </div>
  );
}
