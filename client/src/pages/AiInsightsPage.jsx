import React, { useEffect, useState, useCallback } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { getAiDecisionAnalytics } from "../api/analyticsApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { LoadingState } from "../components/common/LoadingState";
import { ErrorState } from "../components/common/ErrorState";

export default function AiInsightsPage() {
  const { isAuthenticated, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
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
      setData(await getAiDecisionAnalytics());
    } catch (err) {
      setError(err.message || "Failed to load AI insights.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (authLoading) return;
    load();
  }, [authLoading, load]);

  if (loading) return <LoadingState message="Loading AI advisory vs human decision metrics..." />;
  if (error || !data) return <ErrorState title="AI Insights Error" message={error || "No data"} onRetry={load} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Insights & Human Oversight"
        subtitle="Separates advisory AI recommendations from final human decisions and Safe Hold counts."
        action={<Button variant="secondary" icon={RefreshCw} onClick={load}>Refresh</Button>}
      />

      <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-center gap-2">
        <ShieldAlert className="w-4 h-4 flex-shrink-0" />
        <span>{data.advisoryNotice}</span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Total Investigations", val: data.investigations.totalInvestigations },
          { label: "Live Model Runs", val: data.investigations.liveCount },
          { label: "Fallback Deterministic", val: data.investigations.fallbackCount },
          { label: "Active Safe Hold Cases", val: data.safeHoldCaseCount }
        ].map((c) => (
          <Card key={c.label}>
            <div className="text-[11px] text-slate-500">{c.label}</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{c.val}</div>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card header={<h3 className="text-sm font-semibold text-slate-800">Advisory Recommendations (AI)</h3>}>
          {(data.byRecommendation || []).length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">No AI investigation runs yet.</div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {data.byRecommendation.map((r) => (
                <li key={r.suggestedNextStep} className="py-2 flex justify-between">
                  <span className="font-mono text-slate-700">{r.suggestedNextStep}</span>
                  <span className="font-bold text-slate-900">{r.count}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card header={<h3 className="text-sm font-semibold text-slate-800">Final Human Decisions</h3>}>
          {(data.humanDecisions || []).length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">No human exception decisions recorded yet.</div>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {data.humanDecisions.map((d) => (
                <li key={d.decision} className="py-2 flex justify-between">
                  <span className="font-mono text-slate-700">{d.decision}</span>
                  <span className="font-bold text-slate-900">{d.count}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
