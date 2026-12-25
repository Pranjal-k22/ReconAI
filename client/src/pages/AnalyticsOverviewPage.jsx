import React, { useEffect, useState, useCallback } from "react";
import { Link } from "react-router-dom";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend
} from "recharts";
import { RefreshCw } from "lucide-react";
import {
  getAnalyticsOverview,
  getVolumeAnalytics,
  getMismatchAnalytics,
  getSettlementAnalytics
} from "../api/analyticsApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { LoadingState } from "../components/common/LoadingState";
import { ErrorState } from "../components/common/ErrorState";
import { formatINRFromPaise } from "../utils/money";

export default function AnalyticsOverviewPage() {
  const { isAuthenticated, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [granularity, setGranularity] = useState("day");

  const [overview, setOverview] = useState(null);
  const [volume, setVolume] = useState(null);
  const [mismatches, setMismatches] = useState(null);
  const [settlements, setSettlements] = useState(null);

  const loadData = useCallback(async () => {
    if (!isAuthenticated) {
      setLoading(false);
      setError("Authentication required. Missing token.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = {};
      if (from) params.from = new Date(from).toISOString();
      if (to) params.to = new Date(to).toISOString();
      const [ov, vol, mis, stl] = await Promise.all([
        getAnalyticsOverview(params),
        getVolumeAnalytics({ ...params, granularity }),
        getMismatchAnalytics(params),
        getSettlementAnalytics(params)
      ]);
      setOverview(ov);
      setVolume(vol);
      setMismatches(mis);
      setSettlements(stl);
    } catch (err) {
      setError(err.message || "Unable to load analytics metrics.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, from, to, granularity]);

  useEffect(() => {
    if (authLoading) return;
    loadData();
  }, [authLoading, loadData]);

  if (loading) return <LoadingState message="Computing MongoDB analytics aggregations..." />;
  if (error || !overview) {
    return <ErrorState title="Analytics Error" message={error || "No data"} onRetry={loadData} />;
  }

  const k = overview.kpis;
  const kpiCards = [
    { label: "Imported Records", value: k.totalImportedRecords, note: "CSV committed rows" },
    { label: "Recon Outcomes", value: k.totalReconciliationOutcomes, note: "Unique orders" },
    { label: "Matched", value: k.matchedTransactions, note: "Auto-reconciled" },
    { label: "Unmatched", value: k.unmatchedTransactions, note: "Requires review" },
    { label: "Exceptions", value: k.exceptionsDetected, note: "Total cases" },
    {
      label: "Recon Success Rate",
      value: k.reconciliationSuccessRatePct === null ? "Unavailable" : `${k.reconciliationSuccessRatePct}%`,
      note: "Matched / Total outcomes"
    },
    { label: "Mismatch Exposure", value: formatINRFromPaise(k.totalMismatchExposurePaise), note: "Active exceptions" },
    { label: "Fee Discrepancy", value: formatINRFromPaise(k.totalFeeDiscrepancyPaise), note: "Absolute delta" },
    { label: "Pending Exceptions", value: k.pendingExceptionCount, note: "OPEN + UNDER_REVIEW" },
    {
      label: "Median Settlement Delay",
      value: k.medianSettlementDelayHours === null ? "Unavailable" : `${k.medianSettlementDelayHours}h`,
      note: "Where timestamps exist"
    }
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics Overview"
        subtitle="Tenant-scoped financial reconciliation metrics computed directly via MongoDB aggregations."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-md text-xs" />
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-md text-xs" />
            <select value={granularity} onChange={(e) => setGranularity(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-md text-xs">
              <option value="day">Daily</option>
              <option value="week">Weekly</option>
              <option value="month">Monthly</option>
            </select>
            <Button variant="secondary" icon={RefreshCw} onClick={loadData}>Refresh</Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {kpiCards.map((c) => (
          <div key={c.label} className="p-4 bg-white border border-slate-200 rounded-xl shadow-xs">
            <div className="text-[11px] font-medium text-slate-500">{c.label}</div>
            <div className="text-xl font-bold text-slate-900 mt-1">{c.value}</div>
            <div className="text-[10px] text-slate-400 mt-0.5">{c.note}</div>
          </div>
        ))}
      </div>

      <p className="text-[11px] text-slate-500">{overview.denominatorNote}</p>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card header={<h3 className="text-sm font-semibold text-slate-800">Transaction Volume ({granularity})</h3>}>
          {(volume?.series || []).length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">No transaction data in selected window.</div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={volume.series}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="period" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="count" name="Transactions" stroke="#4f46e5" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card header={<h3 className="text-sm font-semibold text-slate-800">Mismatch Categories</h3>}>
          {(mismatches?.byCategory || []).length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">No mismatch exceptions recorded.</div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={mismatches.byCategory}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="category" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Cases" fill="#e11d48" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card header={<h3 className="text-sm font-semibold text-slate-800">Settlement Delay Distribution</h3>}>
          {(settlements?.delay?.distribution || []).length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">Settlement delay unavailable (missing paired timestamps).</div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={settlements.delay.distribution}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Settlements" fill="#0d9488" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>

        <Card header={<h3 className="text-sm font-semibold text-slate-800">Quick Drill-Downs</h3>}>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <Link to="/transactions" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-800">Explore Transactions →</Link>
            <Link to="/exceptions" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-800">Review Exceptions →</Link>
            <Link to="/settlements" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-800">Settlement Analytics →</Link>
            <Link to="/fees" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-800">Fees & Taxes →</Link>
            <Link to="/ai-insights" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-800">AI Insights →</Link>
            <Link to="/reports" className="p-3 rounded-lg border border-slate-200 hover:bg-slate-50 font-medium text-slate-800">Export CSV Reports →</Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
