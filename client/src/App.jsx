import React, { Suspense, lazy } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { ThemeProvider } from "./context/ThemeContext";
import { ToastProvider } from "./components/common/ToastContext";
import { AuthProvider } from "./context/AuthContext";
import { AppLayout } from "./components/layout/AppLayout";
import { LoadingState } from "./components/common/LoadingState";
import { RoleGuard } from "./components/common/RoleGuard";

const LandingPage = lazy(() => import("./pages/LandingPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const FinanceControllerPage = lazy(() => import("./pages/FinanceControllerPage"));
const ReconciliationRunsPage = lazy(() => import("./pages/ReconciliationRunsPage"));
const ReconciliationDetailPage = lazy(() => import("./pages/ReconciliationDetailPage"));
const ExceptionsPage = lazy(() => import("./pages/ExceptionsPage"));
const ExceptionDetailPage = lazy(() => import("./pages/ExceptionDetailPage"));
const AuditTrailPage = lazy(() => import("./pages/AuditTrailPage"));
const ImportDataPage = lazy(() => import("./pages/ImportDataPage"));
const RazorpaySyncPage = lazy(() => import("./pages/RazorpaySyncPage"));
const EvaluationPage = lazy(() => import("./pages/EvaluationPage"));
const AnalyticsOverviewPage = lazy(() => import("./pages/AnalyticsOverviewPage"));
const TransactionsPage = lazy(() => import("./pages/TransactionsPage"));
const SettlementsAnalyticsPage = lazy(() => import("./pages/SettlementsAnalyticsPage"));
const FeesTaxesPage = lazy(() => import("./pages/FeesTaxesPage"));
const AiInsightsPage = lazy(() => import("./pages/AiInsightsPage"));
const MlAnomaliesPage = lazy(() => import("./pages/MlAnomaliesPage"));
const ReportsPage = lazy(() => import("./pages/ReportsPage"));
const CasesListPage = lazy(() => import("./pages/CasesListPage"));
const CaseDetailPage = lazy(() => import("./pages/CaseDetailPage"));
const MyClaimsPage = lazy(() => import("./pages/MyClaimsPage"));
const NotFoundPage = lazy(() => import("./pages/NotFoundPage"));

export default function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <ToastProvider>
            <Suspense fallback={<LoadingState message="Loading ReconAI view..." />}>
            <Routes>
              {/* Flagship ReconAI 2.0 Spatial AI Landing Page */}
              <Route path="/" element={<LandingPage />} />

              {/* Internal Finance Controller & Operations App */}
              <Route path="/app" element={<AppLayout />}>
                <Route index element={<DashboardPage />} />
                <Route path="cases" element={<CasesListPage />} />
                <Route path="cases/:caseId" element={<CaseDetailPage />} />
                <Route path="finance-controller" element={<FinanceControllerPage />} />
                <Route path="runs" element={<ReconciliationRunsPage />} />
                <Route path="runs/:runId" element={<ReconciliationDetailPage />} />
                <Route path="exceptions" element={<ExceptionsPage />} />
                <Route path="exceptions/:exceptionId" element={<ExceptionDetailPage />} />
                <Route path="audit" element={<AuditTrailPage />} />
                <Route path="import" element={<ImportDataPage />} />
                <Route path="razorpay" element={<RazorpaySyncPage />} />
                <Route path="evaluation" element={<EvaluationPage />} />
                <Route path="analytics" element={<AnalyticsOverviewPage />} />
                <Route path="transactions" element={<TransactionsPage />} />
                <Route path="settlements" element={<SettlementsAnalyticsPage />} />
                <Route path="fees" element={<FeesTaxesPage />} />
                <Route path="ai-insights" element={<AiInsightsPage />} />
                <Route path="ml-anomalies" element={<MlAnomaliesPage />} />
                <Route path="reports" element={<ReportsPage />} />
                <Route
                  path="my-claims"
                  element={
                    <RoleGuard allowedRoles={["CUSTOMER"]}>
                      <MyClaimsPage />
                    </RoleGuard>
                  }
                />
              </Route>

              {/* Direct convenience routes for existing bookmarks */}
              <Route element={<AppLayout />}>
                <Route path="/cases" element={<CasesListPage />} />
                <Route path="/cases/:caseId" element={<CaseDetailPage />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/finance-controller" element={<FinanceControllerPage />} />
                <Route path="/runs" element={<ReconciliationRunsPage />} />
                <Route path="/runs/:runId" element={<ReconciliationDetailPage />} />
                <Route path="/exceptions" element={<ExceptionsPage />} />
                <Route path="/exceptions/:exceptionId" element={<ExceptionDetailPage />} />
                <Route path="/audit" element={<AuditTrailPage />} />
                <Route path="/import" element={<ImportDataPage />} />
                <Route path="/razorpay" element={<RazorpaySyncPage />} />
                <Route path="/evaluation" element={<EvaluationPage />} />
                <Route path="/analytics" element={<AnalyticsOverviewPage />} />
                <Route path="/transactions" element={<TransactionsPage />} />
                <Route path="/settlements" element={<SettlementsAnalyticsPage />} />
                <Route path="/fees" element={<FeesTaxesPage />} />
                <Route path="/ai-insights" element={<AiInsightsPage />} />
                <Route path="/ml-anomalies" element={<MlAnomaliesPage />} />
                <Route path="/reports" element={<ReportsPage />} />
                <Route
                  path="/my-claims"
                  element={
                    <RoleGuard allowedRoles={["CUSTOMER"]}>
                      <MyClaimsPage />
                    </RoleGuard>
                  }
                />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
            </Suspense>
          </ToastProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}
