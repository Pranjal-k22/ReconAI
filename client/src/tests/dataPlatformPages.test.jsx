import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import * as AuthContextModule from "../context/AuthContext";
import * as ToastContextModule from "../components/common/ToastContext";
import * as importApi from "../api/importApi";
import * as analyticsApi from "../api/analyticsApi";
import * as mlApi from "../api/mlApi";
import ImportDataPage from "../pages/ImportDataPage";
import AnalyticsOverviewPage from "../pages/AnalyticsOverviewPage";
import MlAnomaliesPage from "../pages/MlAnomaliesPage";
import ReportsPage from "../pages/ReportsPage";

describe("Data Platform Frontend Pages", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
      user: { role: "ADMIN", tenantId: "tenant_a" },
      isAuthenticated: true,
      loading: false
    });
    vi.spyOn(ToastContextModule, "useToast").mockReturnValue({
      addToast: vi.fn()
    });
  });

  it("ImportDataPage renders 3 source types, stepper, and import history", async () => {
    vi.spyOn(importApi, "listImportBatches").mockResolvedValue({
      batches: [
        {
          importBatchId: "IMP-ORD-1",
          sourceType: "MERCHANT_ORDERS",
          originalFilename: "orders.csv",
          validRows: 10,
          invalidRows: 1,
          duplicateRows: 0,
          committedRows: 10,
          status: "COMMITTED"
        }
      ],
      pagination: { page: 1, limit: 10, total: 1, pages: 1 }
    });

    render(
      <MemoryRouter>
        <ImportDataPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("Merchant Orders CSV")).toBeInTheDocument();
      expect(screen.getByText("Gateway Payments CSV")).toBeInTheDocument();
      expect(screen.getByText("Bank Settlements CSV")).toBeInTheDocument();
      expect(screen.getByText("IMP-ORD-1")).toBeInTheDocument();
    });
  });

  it("AnalyticsOverviewPage renders real KPIs and Unavailable when delay/rate null", async () => {
    vi.spyOn(analyticsApi, "getAnalyticsOverview").mockResolvedValue({
      kpis: {
        totalImportedRecords: 20,
        totalReconciliationOutcomes: 0,
        matchedTransactions: 0,
        unmatchedTransactions: 0,
        exceptionsDetected: 0,
        reconciliationSuccessRatePct: null,
        totalMismatchExposurePaise: 0,
        totalFeeDiscrepancyPaise: 500,
        pendingExceptionCount: 0,
        medianSettlementDelayHours: null
      },
      denominatorNote: "Test denominator note"
    });
    vi.spyOn(analyticsApi, "getVolumeAnalytics").mockResolvedValue({ series: [] });
    vi.spyOn(analyticsApi, "getMismatchAnalytics").mockResolvedValue({ byCategory: [] });
    vi.spyOn(analyticsApi, "getSettlementAnalytics").mockResolvedValue({ delay: { distribution: [] } });

    render(
      <MemoryRouter>
        <AnalyticsOverviewPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("20")).toBeInTheDocument();
      expect(screen.getAllByText("Unavailable").length).toBe(2);
      expect(screen.getByText("₹5.00")).toBeInTheDocument();
    });
  });

  it("MlAnomaliesPage displays mandatory advisory banner and disabled badge", async () => {
    vi.spyOn(mlApi, "getMlAnomalies").mockResolvedValue({
      config: { mode: "DISABLED_ADVISORY", modelVersion: "isolation_forest_v1" },
      summary: { totalScored: 0, highRisk: 0, mediumRisk: 0, lowRisk: 0, latestModelVersion: "isolation_forest_v1" },
      items: []
    });

    render(
      <MemoryRouter>
        <MlAnomaliesPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Experimental ML Advisory — Does Not Authorize Financial Actions/i)).toBeInTheDocument();
      expect(screen.getByText(/Disabled by Default/i)).toBeInTheDocument();
    });
  });

  it("ReportsPage renders safe export cards and template download actions", () => {
    render(
      <MemoryRouter>
        <ReportsPage />
      </MemoryRouter>
    );
    expect(screen.getByText(/Formula-injection neutralized/i)).toBeInTheDocument();
    expect(screen.getByText("Analytics Summary KPIs")).toBeInTheDocument();
    expect(screen.getByText("Settlements Report")).toBeInTheDocument();
    expect(screen.getByText("MERCHANT_ORDERS Template")).toBeInTheDocument();
  });
});
