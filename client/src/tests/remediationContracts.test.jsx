import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import * as AuthContextModule from "../context/AuthContext";
import * as casesApi from "../api/casesApi";
import * as auditApi from "../api/auditApi";
import * as exceptionApi from "../api/exceptionApi";
import { Pagination } from "../components/common/Pagination";
import { RoleGuard } from "../components/common/RoleGuard";
import { CaseDetailPage } from "../pages/CaseDetailPage";
import AuditTrailPage from "../pages/AuditTrailPage";
import ExceptionsPage from "../pages/ExceptionsPage";

describe("Frontend Contract Remediation Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
      user: { role: "ADMIN", tenantId: null },
      isAuthenticated: true,
      loading: false
    });
  });

  it("Pagination renders API { total, pages } accurately", () => {
    render(
      <Pagination
        pagination={{ page: 1, limit: 10, total: 40, pages: 4 }}
        onPageChange={() => {}}
      />
    );
    expect(screen.getByText(/Page 1 of 4/i)).toBeInTheDocument();
    expect(screen.getByText("40")).toBeInTheDocument();
  });

  it("RoleGuard message dynamically reflects allowedRoles", () => {
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
      user: { role: "SHOP", tenantId: "tenant_a" },
      isAuthenticated: true,
      loading: false
    });
    render(
      <RoleGuard allowedRoles={["CUSTOMER"]}>
        <div>Protected</div>
      </RoleGuard>
    );
    expect(screen.getByText(/limited to CUSTOMER\./i)).toBeInTheDocument();
  });

  it("AuditTrailPage reads data.logs and renders real audit rows", async () => {
    vi.spyOn(auditApi, "getAuditEvents").mockResolvedValue({
      logs: [
        {
          eventId: "AUD-TEST-1",
          timestamp: "2026-12-25T12:00:00.000Z",
          actorId: "usr_admin",
          actorType: "HUMAN",
          action: "EVIDENCE_CLASSIFIED",
          entityType: "PaymentCase",
          entityId: "CASE-DEMO-22"
        }
      ],
      pagination: { page: 1, limit: 15, total: 1, pages: 1 }
    });

    render(
      <MemoryRouter initialEntries={["/audit"]}>
        <AuditTrailPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("CASE-DEMO-22")).toBeInTheDocument();
      expect(screen.getByText("usr_admin")).toBeInTheDocument();
    });
  });

  it("ExceptionsPage maps totalOpen, underReview, resolved, openFinancialImpactPaise, type, and confidence", async () => {
    vi.spyOn(exceptionApi, "getExceptionSummary").mockResolvedValue({
      totalOpen: 12,
      underReview: 3,
      resolved: 5,
      openFinancialImpactPaise: 250000
    });
    vi.spyOn(exceptionApi, "getExceptions").mockResolvedValue({
      exceptions: [
        {
          exceptionId: "EXC-1",
          merchantOrderId: "ORD-1",
          type: "AMOUNT_MISMATCH",
          severity: "HIGH",
          confidence: 0.45,
          financialImpactPaise: 50000,
          status: "OPEN",
          createdAt: "2026-12-25T12:00:00.000Z"
        }
      ],
      pagination: { page: 1, limit: 10, total: 12, pages: 2 }
    });

    render(
      <MemoryRouter initialEntries={["/exceptions"]}>
        <ExceptionsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("EXC-1")).toBeInTheDocument();
      expect(screen.getByText("45.00%")).toBeInTheDocument();
      expect(screen.getByText(/Page 1 of 2/i)).toBeInTheDocument();
    });
  });

  it("CaseDetailPage shows actual/expected amounts, FRESHNESS UNKNOWN when isStale omitted, and claim createdAt", async () => {
    vi.spyOn(casesApi, "fetchPaymentCaseById").mockResolvedValue({
      data: {
        caseId: "CASE-AMT-1",
        tenantId: "tenant_a",
        expectedAmountPaise: 150000,
        actualAmountPaise: null,
        isSafeHold: false
      }
    });
    vi.spyOn(casesApi, "fetchCaseClassification").mockResolvedValue({
      data: {
        scenarioId: "SCN_1",
        reasonCode: "OK",
        recordHash: "abcdef1234567890"
      }
    });
    vi.spyOn(casesApi, "fetchCaseLifecycleEvents").mockResolvedValue({ data: [] });
    vi.spyOn(casesApi, "fetchCaseInvestigations").mockResolvedValue({ data: [] });
    vi.spyOn(casesApi, "fetchCasePolicyDecisions").mockResolvedValue({ data: [] });
    vi.spyOn(casesApi, "fetchCaseProviderOperations").mockResolvedValue({ data: [] });
    vi.spyOn(casesApi, "fetchCaseClaims").mockResolvedValue({
      data: [
        {
          claimId: "clm_1",
          claimType: "DEBIT_NOT_CONFIRMED",
          referenceValue: "ord_1",
          createdAt: "2026-12-25T10:30:00.000Z"
        }
      ]
    });

    render(
      <MemoryRouter initialEntries={["/cases/CASE-AMT-1"]}>
        <Routes>
          <Route path="/cases/:caseId" element={<CaseDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText("₹1,500.00")).toBeInTheDocument();
      expect(screen.getByText("Unavailable")).toBeInTheDocument();
      expect(screen.getByTestId("classification-freshness-badge")).toHaveTextContent("FRESHNESS UNKNOWN");
      expect(screen.getByText("clm_1")).toBeInTheDocument();
      expect(screen.queryByText("Timestamp unavailable")).not.toBeInTheDocument();
    });
  });

  it("AuthContext no longer exports hardcoded DEMO_CREDENTIALS", () => {
    expect(AuthContextModule.DEMO_CREDENTIALS).toBeUndefined();
  });
});
