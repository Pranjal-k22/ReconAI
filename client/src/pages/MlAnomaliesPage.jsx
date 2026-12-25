import React, { useEffect, useState, useCallback } from "react";
import { RefreshCw, ShieldAlert, Play } from "lucide-react";
import { getMlAnomalies, triggerMlScoring } from "../api/mlApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { Badge } from "../components/common/Badge";
import { LoadingState } from "../components/common/LoadingState";
import { ErrorState } from "../components/common/ErrorState";
import { useToast } from "../components/common/ToastContext";

export default function MlAnomaliesPage() {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const { addToast } = useToast();
  const isAdmin = String(user?.role || "").toUpperCase() === "ADMIN";
  const [loading, setLoading] = useState(true);
  const [scoring, setScoring] = useState(false);
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);

  const load = useCallback(async () => {
    if (!isAuthenticated) {
      setLoading(false);
      setError("Authentication required. Missing token.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setData(await getMlAnomalies());
    } catch (err) {
      setError(err.message || "Failed to load ML anomaly scores.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (authLoading) return;
    load();
  }, [authLoading, load]);

  const handleRunScoring = async () => {
    setScoring(true);
    try {
      const res = await triggerMlScoring({}, !user?.tenantId ? "tenant_default" : undefined);
      addToast(res.message || `Scored ${res.scored} transaction(s).`, res.status === "SCORED" ? "success" : "info");
      load();
    } catch (err) {
      addToast(err.message || "ML scoring unavailable.", "error");
    } finally {
      setScoring(false);
    }
  };

  if (loading) return <LoadingState message="Loading experimental ML anomaly scores..." />;
  if (error || !data) return <ErrorState title="ML Anomalies Error" message={error || "No data"} onRetry={load} />;

  const s = data.summary;
  const active = data.config?.mode === "ACTIVE_ADVISORY";

  return (
    <div className="space-y-6">
      <PageHeader
        title="ML Anomaly Detection"
        subtitle="Optional Isolation Forest scoring layer for unusual payment and settlement patterns."
        action={
          <div className="flex items-center gap-2">
            {isAdmin && (
              <Button variant="secondary" icon={Play} loading={scoring} onClick={handleRunScoring}>
                Run Advisory Scoring
              </Button>
            )}
            <Button variant="secondary" icon={RefreshCw} onClick={load}>Refresh</Button>
          </div>
        }
      />

      <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-center justify-between flex-wrap gap-2">
        <span className="inline-flex items-center gap-2 font-semibold">
          <ShieldAlert className="w-4 h-4 flex-shrink-0" />
          Experimental ML Advisory — Does Not Authorize Financial Actions
        </span>
        <Badge variant={active ? "emerald" : "amber"}>
          {active ? "Service Enabled (Advisory)" : "Disabled by Default"}
        </Badge>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[
          { label: "Transactions Scored", val: s.totalScored },
          { label: "High Risk", val: s.highRisk },
          { label: "Medium Risk", val: s.mediumRisk },
          { label: "Low Risk", val: s.lowRisk },
          { label: "Model Version", val: s.latestModelVersion }
        ].map((c) => (
          <Card key={c.label}>
            <div className="text-[11px] text-slate-500">{c.label}</div>
            <div className="text-lg font-bold text-slate-900 mt-1">{c.val}</div>
          </Card>
        ))}
      </div>

      <Card header={<h3 className="text-sm font-semibold text-slate-800">Scored Transactions</h3>}>
        {(data.items || []).length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            No anomaly scores persisted yet. When `ML_ANOMALY_SCORING_ENABLED=false` or the optional Python FastAPI service is offline, normal deterministic reconciliation continues unaffected.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase text-[11px]">
                <tr>
                  <th className="px-3 py-2">Payment ID</th>
                  <th className="px-3 py-2">Score</th>
                  <th className="px-3 py-2">Risk</th>
                  <th className="px-3 py-2">Model</th>
                  <th className="px-3 py-2">Batch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((item) => (
                  <tr key={item.scoreId}>
                    <td className="px-3 py-2 font-mono">{item.gatewayPaymentId}</td>
                    <td className="px-3 py-2 font-semibold">{item.anomalyScore}</td>
                    <td className="px-3 py-2">
                      <Badge variant={item.riskCategory === "HIGH" ? "rose" : item.riskCategory === "MEDIUM" ? "amber" : "emerald"}>
                        {item.riskCategory}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 font-mono">{item.modelVersion}</td>
                    <td className="px-3 py-2 font-mono text-slate-500">{item.sourceImportBatchId || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
