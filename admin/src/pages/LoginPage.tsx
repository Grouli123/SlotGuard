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
        <div className="brand" role="img" aria-label="Ла Ви" />
        <h1>Вход в кабинет</h1>

        {error && <div className="message message-error">{error}</div>}

        <label htmlFor="login">Логин</label>
        <input id="login" autoComplete="username" value={loginName} onChange={(e) => setLoginName(e.target.value)} autoFocus required />

        <label htmlFor="password">Пароль</label>
        <input id="password" autoComplete="current-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />

        {needsTotp && (
          <>
            <label htmlFor="otp">Код 2FA</label>
            <input
              id="otp" value={totpCode}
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
