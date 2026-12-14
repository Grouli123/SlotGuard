import { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { api, login as apiLogin, logout as apiLogout } from "./api";

interface AuthContextValue {
  isAuthenticated: boolean;
  /** true — пароль слабый, нужно сменить его в «Безопасности». */
  login: (login: string, password: string, totpCode?: string) => Promise<boolean>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    api
      .get<{ authenticated: boolean }>("/admin/session")
      .then((r) => {
        if (live) setIsAuthenticated(r.authenticated === true);
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);
  if (loading) return <p>Проверка сессии…</p>;

  async function login(loginName: string, password: string, totpCode?: string) {
    const mustChange = await apiLogin(loginName, password, totpCode);
    setIsAuthenticated(true);
    return mustChange;
  }

  function logout() {
    void apiLogout()
      .then(() => setIsAuthenticated(false))
      .catch(() => window.alert("Выход не подтверждён. Повторите запрос или очистите cookies админки."));
  }

  return <AuthContext.Provider value={{ isAuthenticated, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <>{children}</>;
}
