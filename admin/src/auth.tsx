import { createContext, useContext, useState, ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { getAccessToken, login as apiLogin, logout as apiLogout } from "./api";

interface AuthContextValue {
  isAuthenticated: boolean;
  /** true — пароль слабый, нужно сменить его в «Безопасности». */
  login: (login: string, password: string, totpCode?: string) => Promise<boolean>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isAuthenticated, setIsAuthenticated] = useState(() => !!getAccessToken());

  async function login(loginName: string, password: string, totpCode?: string) {
    const mustChange = await apiLogin(loginName, password, totpCode);
    setIsAuthenticated(true);
    return mustChange;
  }

  function logout() {
    void apiLogout();
    setIsAuthenticated(false);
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
