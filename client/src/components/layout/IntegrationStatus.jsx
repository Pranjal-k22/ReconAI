import React, { useEffect, useState } from "react";
import { getIntegrationStatus } from "../../api/integrationApi";
import { useAuth } from "../../context/AuthContext";
import { Badge } from "../common/Badge";

export function IntegrationStatus() {
  const { isAuthenticated, loading: authLoading, user } = useAuth();
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);

  const canQueryStatus =
    isAuthenticated && (user?.role === "ADMIN" || user?.role === "SHOP");

  useEffect(() => {
    if (authLoading || !canQueryStatus) {
      setStatus(null);
      setLoading(false);
      return;
    }

    let isMounted = true;
    setLoading(true);
    async function fetchStatus() {
      try {
        const data = await getIntegrationStatus();
        if (isMounted) setStatus(data);
      } catch {
        if (isMounted) setStatus(null);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    fetchStatus();
    return () => {
      isMounted = false;
    };
  }, [authLoading, canQueryStatus]);

  if (authLoading || !canQueryStatus) {
    return null;
  }

  if (loading || !status) {
    return (
      <div className="flex items-center gap-2">
        <Badge variant="gray">Checking backend status...</Badge>
      </div>
    );
  }

  const { gemini, razorpay, database } = status;

  return (
    <div className="flex items-center gap-2 text-xs flex-wrap">
      <Badge variant={database?.status === "connected" ? "emerald" : "rose"}>
        DB: {database?.status || "Unknown"}
      </Badge>

      <Badge variant={gemini?.configured ? "emerald" : "amber"}>
        Gemini: {gemini?.mode === "LIVE" ? "Configured" : "Fallback Mode"}
      </Badge>

      <Badge variant={razorpay?.configured ? "indigo" : "gray"}>
        Razorpay: {razorpay?.configured ? "Test Mode" : "Not Configured"}
      </Badge>
    </div>
  );
}
