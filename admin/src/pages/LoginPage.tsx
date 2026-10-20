import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { ApiError } from "../api";

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [loginName, setLoginName] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const mustChangePassword = await login(loginName, password, totpCode || undefined);
      navigate(mustChangePassword ? "/security" : "/requests", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "TOTP_REQUIRED") {
        setNeedsTotp(true);
        setError("Введите код двухфакторной аутентификации");
      } else {
        setError(err instanceof Error ? err.message : "Не удалось войти");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={onSubmit}>
        <h1>SlotGuard</h1>
        <p className="muted">Вход в админ-панель</p>

        {error && <div className="message message-error">{error}</div>}

        <label>Логин</label>
        <input value={loginName} onChange={(e) => setLoginName(e.target.value)} autoFocus required />

        <label>Пароль</label>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />

        {needsTotp && (
          <>
            <label>Код 2FA</label>
            <input
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              autoComplete="one-time-code"
              maxLength={20}
              autoFocus
            />
            <p className="muted" style={{ margin: 0 }}>
              6 цифр из приложения или резервный код (например, abcde-fghjk)
            </p>
          </>
        )}

        <button className="btn-primary" type="submit" disabled={loading}>
          {loading ? "Входим..." : "Войти"}
        </button>
      </form>
    </div>
  );
}
