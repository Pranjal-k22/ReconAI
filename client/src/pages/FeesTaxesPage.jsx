import React, { useEffect, useState, useCallback } from "react";
import { RefreshCw } from "lucide-react";
import { getFeeAnalytics } from "../api/analyticsApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { LoadingState } from "../components/common/LoadingState";
import { ErrorState } from "../components/common/ErrorState";
import { formatINRFromPaise } from "../utils/money";

export default function FeesTaxesPage() {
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
      setData(await getFeeAnalytics());
    } catch (err) {
      setError(err.message || "Failed to load fee & tax analytics.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (authLoading) return;
    load();
  }, [authLoading, load]);

  if (loading) return <LoadingState message="Analyzing gateway fees and taxes..." />;
  if (error || !data) return <ErrorState title="Fees & Taxes Error" message={error || "No data"} onRetry={load} />;

  const s = data.summary;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Fees & Taxes Analysis"
        subtitle="Integer-paise comparison of expected gateway fees/taxes versus settled charges."
        action={<Button variant="secondary" icon={RefreshCw} onClick={load}>Refresh</Button>}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: "Expected Gateway Fee", val: formatINRFromPaise(s.expectedFeePaise) },
          { label: "Actual Settled Fee", val: formatINRFromPaise(s.actualFeePaise) },
          { label: "Fee Difference (Actual - Expected)", val: formatINRFromPaise(s.feeDifferencePaise) },
          { label: "Absolute Fee Delta", val: formatINRFromPaise(s.absFeeDifferencePaise) },
          { label: "Expected Tax", val: formatINRFromPaise(s.expectedTaxPaise) },
          { label: "Actual Settled Tax", val: formatINRFromPaise(s.actualTaxPaise) },
          { label: "Tax Difference", val: formatINRFromPaise(s.taxDifferencePaise) },
          { label: "Matched Settlement Rows", val: `${s.matchedRecords} / ${s.records}` }
        ].map((c) => (
          <Card key={c.label}>
            <div className="text-[11px] text-slate-500">{c.label}</div>
            <div className="text-xl font-bold text-slate-900 mt-1">{c.val}</div>
          </Card>
        ))}
      </div>

      <Card header={<h3 className="text-sm font-semibold text-slate-800">Daily Fee & Tax Trend</h3>}>
        {(data.trend || []).length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">No fee/tax settlement data recorded.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
              <thead className="bg-slate-50 text-slate-500 uppercase text-[11px]">
                <tr>
                  <th className="px-3 py-2">Date (UTC)</th>
                  <th className="px-3 py-2">Gross</th>
                  <th className="px-3 py-2">Fee</th>
                  <th className="px-3 py-2">Tax</th>
                  <th className="px-3 py-2">Net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.trend.map((t) => (
                  <tr key={t.date}>
                    <td className="px-3 py-2 font-mono">{t.date}</td>
                    <td className="px-3 py-2">{formatINRFromPaise(t.grossPaise)}</td>
                    <td className="px-3 py-2">{formatINRFromPaise(t.feePaise)}</td>
                    <td className="px-3 py-2">{formatINRFromPaise(t.taxPaise)}</td>
                    <td className="px-3 py-2 font-semibold">{formatINRFromPaise(t.netPaise)}</td>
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
