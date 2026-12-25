import React, { useState } from "react";
import { FileDown, Download, ShieldCheck } from "lucide-react";
import { downloadReportCsv, triggerBrowserDownload } from "../api/exportApi";
import { downloadCsvTemplate } from "../api/importApi";
import { PageHeader } from "../components/common/PageHeader";
import { Card } from "../components/common/Card";
import { Button } from "../components/common/Button";
import { useToast } from "../components/common/ToastContext";

const REPORT_TYPES = [
  { key: "analytics-summary", label: "Analytics Summary KPIs", desc: "All 10 headline reconciliation KPIs in CSV." },
  { key: "import-batches", label: "Import Batches", desc: "CSV upload history, counts, statuses, and linked runs." },
  { key: "reconciliation-runs", label: "Reconciliation Runs", desc: "Run totals, matched counts, exceptions, and durations." },
  { key: "matched", label: "Matched Transactions", desc: "Auto-reconciled order outcomes in integer paise." },
  { key: "exceptions", label: "Exceptions & Mismatches", desc: "Exception categories, severities, exposure, and decisions." },
  { key: "settlements", label: "Settlements Report", desc: "Gross, fee, tax, net amounts, UTRs, and settled timestamps." },
  { key: "fees", label: "Fee & Tax Discrepancy Report", desc: "Gateway fee/tax records for verification." },
  { key: "ml-anomalies", label: "ML Anomaly Scores (Advisory)", desc: "Experimental ML advisory scores when present." }
];

export default function ReportsPage() {
  const { addToast } = useToast();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busyKey, setBusyKey] = useState(null);

  const handleExport = async (key) => {
    setBusyKey(key);
    try {
      const params = {};
      if (from) params.from = new Date(from).toISOString();
      if (to) params.to = new Date(to).toISOString();
      const blob = await downloadReportCsv(key, params);
      triggerBrowserDownload(blob, `reconai_${key}_${new Date().toISOString().slice(0, 10)}.csv`);
      addToast(`Exported ${key} CSV.`, "success");
    } catch (err) {
      addToast(err.message || "Export failed.", "error");
    } finally {
      setBusyKey(null);
    }
  };

  const handleTemplate = async (type) => {
    try {
      const blob = await downloadCsvTemplate(type);
      triggerBrowserDownload(blob, `${type.toLowerCase()}_template.csv`);
      addToast(`Downloaded ${type} template.`, "success");
    } catch (err) {
      addToast(err.message || "Template download failed.", "error");
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports & Safe CSV Exports"
        subtitle="Tenant-scoped, audit-logged CSV exports with formula-injection protection and exact integer-paise columns."
      />

      <Card>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-semibold text-slate-700">Optional Date Filter (UTC):</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-md" />
          <span className="text-slate-400">to</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-md" />
          <span className="ml-auto inline-flex items-center gap-1.5 text-emerald-700">
            <ShieldCheck className="w-4 h-4" /> Formula-injection neutralized
          </span>
        </div>
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {REPORT_TYPES.map((r) => (
          <Card key={r.key}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-sm font-semibold text-slate-900">{r.label}</h4>
                <p className="text-xs text-slate-500 mt-1">{r.desc}</p>
              </div>
              <Button
                variant="secondary"
                icon={FileDown}
                loading={busyKey === r.key}
                onClick={() => handleExport(r.key)}
              >
                Export CSV
              </Button>
            </div>
          </Card>
        ))}
      </div>

      <Card header={<h3 className="text-sm font-semibold text-slate-800">Import CSV Templates</h3>}>
        <div className="flex flex-wrap gap-2">
          {["MERCHANT_ORDERS", "GATEWAY_PAYMENTS", "SETTLEMENTS"].map((t) => (
            <Button key={t} variant="secondary" icon={Download} onClick={() => handleTemplate(t)}>
              {t} Template
            </Button>
          ))}
        </div>
      </Card>
    </div>
  );
}
