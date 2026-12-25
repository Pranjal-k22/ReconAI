import React, { createContext, useContext, useState, useEffect, useCallback } from "react";
import api from "../api/axios";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => {
    try {
      return localStorage.getItem("reconai_token");
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);

  const login = useCallback(async (identifier, password) => {
    try {
      const res = await api.post("/auth/login", { identifier, password });
      const newToken = res.data?.data?.token;
      const userData = res.data?.data?.user;
      if (newToken) {
        try {
          localStorage.setItem("reconai_token", newToken);
        } catch {
          // Ignore storage errors in restricted contexts
        }
        setToken(newToken);
        setUser(userData);
        setIsLoginModalOpen(false);
        return { success: true, user: userData };
      }
      throw new Error("No token returned by server");
    } catch (err) {
      return { success: false, error: err.message || "Login failed" };
    }
  }, []);

  const logout = useCallback(async () => {
    const currentToken = (() => {
      try {
        return localStorage.getItem("reconai_token");
      } catch {
        return null;
      }
    })();

    if (currentToken) {
      try {
        await api.post("/auth/logout");
      } catch {
        // Proceed with local session cleanup even if token was already expired/revoked
      }
    }

    try {
      localStorage.removeItem("reconai_token");
    } catch {
      // Ignore storage errors
    }
    setToken(null);
    setUser(null);
  }, []);

  // Restore existing session strictly via /auth/me — NEVER auto-login with hardcoded credentials
  useEffect(() => {
    let isMounted = true;

    async function initAuth() {
      let existingToken = null;
      try {
        existingToken = localStorage.getItem("reconai_token");
      } catch {
        existingToken = null;
      }

      if (!existingToken) {
        if (isMounted) {
          setToken(null);
          setUser(null);
          setLoading(false);
        }
        return;
      }

      try {
        const res = await api.get("/auth/me");
        if (isMounted) {
          setToken(existingToken);
          setUser(res.data?.data?.user || null);
        }
      } catch {
        // Token invalid, revoked, or expired: clear local session and remain unauthenticated
        try {
          localStorage.removeItem("reconai_token");
        } catch {
          // Ignore
        }
        if (isMounted) {
          setToken(null);
          setUser(null);
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    initAuth();
    return () => {
      isMounted = false;
    };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        token,
        user,
        loading,
        isAuthenticated: Boolean(token && user),
        login,
        logout,
        isLoginModalOpen,
        openLoginModal: () => setIsLoginModalOpen(true),
        closeLoginModal: () => setIsLoginModalOpen(false)
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
