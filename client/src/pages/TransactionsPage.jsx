import React, { useEffect, useState, useCallback } from "react";
import { RefreshCw, Search } from "lucide-react";
import { getTransactionsExplorer } from "../api/analyticsApi";
import { useAuth } from "../context/AuthContext";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { Badge } from "../components/common/Badge";
import { Pagination } from "../components/common/Pagination";
import { LoadingState } from "../components/common/LoadingState";
import { ErrorState } from "../components/common/ErrorState";
import { formatINRFromPaise } from "../utils/money";
import { formatDate } from "../utils/date";

export default function TransactionsPage() {
  const { isAuthenticated, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [method, setMethod] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 25, total: 0, pages: 1 });

  const load = useCallback(async () => {
    if (!isAuthenticated) {
      setLoading(false);
      setError("Authentication required. Missing token.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await getTransactionsExplorer({
        search: search.trim() || undefined,
        status: status || undefined,
        method: method || undefined,
        page,
        limit: 25
      });
      setRows(data.transactions || []);
      setPagination(data.pagination || { page: 1, limit: 25, total: 0, pages: 1 });
    } catch (err) {
      setError(err.message || "Failed to load transactions.");
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, search, status, method, page]);

  useEffect(() => {
    if (authLoading) return;
    load();
  }, [authLoading, load]);

  if (error) return <ErrorState title="Transactions Error" message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Transactions Explorer"
        subtitle="Tenant-scoped gateway payment records with search, status/method filters, and batch provenance."
        action={<Button variant="secondary" icon={RefreshCw} onClick={load}>Refresh</Button>}
      />

      <Card>
        <div className="flex flex-wrap items-center gap-3 mb-4 text-xs">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder="Search payment or order ID"
              className="pl-8 pr-3 py-1.5 border border-slate-300 rounded-md w-64"
            />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-md">
            <option value="">All Statuses</option>
            <option value="CAPTURED">CAPTURED</option>
            <option value="AUTHORIZED">AUTHORIZED</option>
            <option value="CREATED">CREATED</option>
            <option value="FAILED">FAILED</option>
            <option value="REFUNDED">REFUNDED</option>
          </select>
          <select value={method} onChange={(e) => { setMethod(e.target.value); setPage(1); }} className="px-2 py-1.5 border border-slate-300 rounded-md">
            <option value="">All Methods</option>
            <option value="UPI">UPI</option>
            <option value="CARD">CARD</option>
            <option value="NETBANKING">NETBANKING</option>
            <option value="WALLET">WALLET</option>
          </select>
        </div>

        {loading ? (
          <LoadingState message="Loading transactions..." />
        ) : rows.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">No matching transactions found.</div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
                <thead className="bg-slate-50 text-slate-500 uppercase text-[11px]">
                  <tr>
                    <th className="px-3 py-2">Payment ID</th>
                    <th className="px-3 py-2">Order ID</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Fee / Tax</th>
                    <th className="px-3 py-2">Method</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Batch</th>
                    <th className="px-3 py-2">Created (UTC)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r) => (
                    <tr key={r.gatewayPaymentId} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono">{r.gatewayPaymentId}</td>
                      <td className="px-3 py-2 font-mono">{r.merchantOrderId || "—"}</td>
                      <td className="px-3 py-2 font-semibold">{formatINRFromPaise(r.amountPaise)}</td>
                      <td className="px-3 py-2 text-slate-600">
                        {formatINRFromPaise(r.feePaise)} / {formatINRFromPaise(r.taxPaise)}
                      </td>
                      <td className="px-3 py-2">{r.method}</td>
                      <td className="px-3 py-2"><Badge variant={r.status === "CAPTURED" ? "emerald" : r.status === "FAILED" ? "rose" : "indigo"}>{r.status}</Badge></td>
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-500">{r.importBatchId || "—"}</td>
                      <td className="px-3 py-2 text-slate-500">{formatDate(r.gatewayCreatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination pagination={pagination} onPageChange={setPage} />
          </div>
        )}
      </Card>
    </div>
  );
}
