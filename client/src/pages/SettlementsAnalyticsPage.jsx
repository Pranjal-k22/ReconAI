import React, { useEffect, useState, useCallback } from "react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from "recharts";
import { RefreshCw } from "lucide-react";
import { getSettlementAnalytics } from "../api/analyticsApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { LoadingState } from "../components/common/LoadingState";
import { ErrorState } from "../components/common/ErrorState";
import { formatINRFromPaise } from "../utils/money";

export default function SettlementsAnalyticsPage() {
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
      setData(await getSettlementAnalytics());
    } catch (err) {
      setError(err.message || "Failed to load settlement analytics.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (authLoading) return;
    load();
  }, [authLoading, load]);

  if (loading) return <LoadingState message="Computing settlement analytics..." />;
  if (error || !data) return <ErrorState title="Settlements Error" message={error || "No data"} onRetry={load} />;

  const s = data.summary;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Settlement Analytics"
        subtitle="Gross, fee, tax, net payouts, and capture-to-settlement delay computed strictly where timestamps exist."
        action={<Button variant="secondary" icon={RefreshCw} onClick={load}>Refresh</Button>}
      />

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {[
          { label: "Total Settlements", val: s.totalSettlements },
          { label: "Total Gross", val: formatINRFromPaise(s.totalGrossPaise) },
          { label: "Total Fees", val: formatINRFromPaise(s.totalFeePaise) },
          { label: "Total Tax", val: formatINRFromPaise(s.totalTaxPaise) },
          { label: "Total Net", val: formatINRFromPaise(s.totalNetPaise) },
          {
            label: "Median Delay",
            val: data.delay?.medianDelayHours === null ? "Unavailable" : `${data.delay.medianDelayHours}h`
          }
        ].map((c) => (
          <div key={c.label} className="p-4 bg-white border border-slate-200 rounded-xl">
            <div className="text-[11px] text-slate-500">{c.label}</div>
            <div className="text-lg font-bold text-slate-900 mt-1">{c.val}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card header={<h3 className="text-sm font-semibold text-slate-800">Delay Distribution (n={data.delay?.sampleSize || 0})</h3>}>
          {(data.delay?.distribution || []).length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">Delay unavailable (no paired payment/settlement timestamps).</div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.delay.distribution}>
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

        <Card header={<h3 className="text-sm font-semibold text-slate-800">Daily Settlement Volume</h3>}>
          {(data.trend || []).length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">No settlement trend records.</div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.trend}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Count" fill="#4f46e5" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
