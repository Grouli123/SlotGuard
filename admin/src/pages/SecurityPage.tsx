import { FormEvent, useEffect, useState } from "react";
import QRCode from "qrcode";
import { api, setTokens } from "../api";

interface TwoFactorStatus {
  enabled: boolean;
  backup_codes_left: number;
}

// Включение/отключение 2FA отзывает прежние сессии; сервер выдаёт новые токены этой вкладке.
interface TokensResponse {
  access_token: string;
  refresh_token: string;
}

interface SetupResponse {
  secret: string;
  otpauth_url: string;
}

function errorText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

/** Смена пароля: текущий пароль + код 2FA (если включена). Отзывает прежние сессии. */
function ChangePasswordCard({ twoFactorEnabled }: { twoFactorEnabled: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [totp, setTotp] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) return setMessage({ ok: false, text: "Новый пароль и повтор не совпадают" });
    setBusy(true);
    setMessage(null);
    try {
      const tokens = await api.post<TokensResponse>("/admin/password", {
        current_password: current,
        new_password: next,
        totp_code: totp || undefined,
      });
      setTokens(tokens.access_token, tokens.refresh_token);
      setCurrent("");
      setNext("");
      setRepeat("");
      setTotp("");
      setMessage({ ok: true, text: "Пароль изменён. На других устройствах нужно войти заново." });
    } catch (err) {
      setMessage({ ok: false, text: errorText(err, "Не удалось сменить пароль") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" style={{ maxWidth: 640, marginTop: 12 }} onSubmit={submit}>
      <strong>Пароль администратора</strong>
      <p className="muted">Не короче 12 символов, без логина и общеизвестных паролей. Лучше — фраза из нескольких слов.</p>
      {message && (
        <div className={`message ${message.ok ? "message-success" : "message-error"}`} style={{ marginBottom: 12 }}>
          {message.text}
        </div>
      )}
      <div className="form-grid">
        <label>
          Текущий пароль
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </label>
        <label>
          Новый пароль
          <input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required />
        </label>
        <label>
          Повторите новый пароль
          <input type="password" autoComplete="new-password" minLength={12} value={repeat} onChange={(e) => setRepeat(e.target.value)} required />
        </label>
        {twoFactorEnabled && (
          <label>
            Код 2FA
            <input inputMode="numeric" maxLength={20} value={totp} onChange={(e) => setTotp(e.target.value)} required />
          </label>
        )}
      </div>
      <div className="card-actions" style={{ marginTop: 12 }}>
        <button className="btn-primary" type="submit" disabled={busy}>
          Сменить пароль
        </button>
      </div>
    </form>
  );
}

interface BlockedContact {
  id: number;
  kind: "phone" | "telegram" | "vk" | "max";
  value: string;
  reason: string | null;
  createdAt: string;
}

const BLOCK_KIND_LABELS: Record<BlockedContact["kind"], string> = {
  phone: "Телефон",
  telegram: "Telegram",
  vk: "ВКонтакте",
  max: "MAX",
};

/** Чёрный список заявок: с этих телефонов и аккаунтов онлайн-запись не принимается. */
function BlockedContactsCard() {
  const [items, setItems] = useState<BlockedContact[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      setItems(await api.get<BlockedContact[]>("/admin/blocked"));
    } catch (err) {
      setError(errorText(err, "Не удалось загрузить список"));
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function unblock(id: number) {
    if (!window.confirm("Снять блокировку?")) return;
    try {
      await api.delete(`/admin/blocked/${id}`);
      await load();
    } catch (err) {
      setError(errorText(err, "Не удалось снять блокировку"));
    }
  }

  return (
    <div className="card" style={{ maxWidth: 640, marginTop: 12 }}>
      <strong>Заблокированные контакты</strong>
      <p className="muted">Добавляются кнопкой «Отклонить и заблокировать» в заявках — против ложных записей и спама.</p>
      {error && <div className="message message-error">{error}</div>}
      {items && items.length === 0 && <p className="muted">Список пуст.</p>}
      {items?.map((b) => (
        <div className="card-row" key={b.id} style={{ padding: "6px 0" }}>
          <div>
            {BLOCK_KIND_LABELS[b.kind]}: <strong>{b.value}</strong>
            <div className="muted">{b.reason ?? ""} · {new Date(b.createdAt).toLocaleDateString("ru-RU")}</div>
          </div>
          <button className="btn-secondary" onClick={() => unblock(b.id)}>
            Разблокировать
          </button>
        </div>
      ))}
    </div>
  );
}

export function SecurityPage() {
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setup, setSetup] = useState<(SetupResponse & { qr: string }) | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [regenCode, setRegenCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setStatus(await api.get<TwoFactorStatus>("/admin/2fa/status"));
    } catch (err) {
      setError(errorText(err, "Не удалось загрузить статус 2FA"));
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function startSetup() {
    setError(null);
    setBusy(true);
    try {
      const data = await api.post<SetupResponse>("/admin/2fa/setup");
      // QR рисуем в браузере: секрет не уходит во внешние сервисы, CSP не нужно ослаблять.
      const qr = await QRCode.toDataURL(data.otpauth_url, { width: 220, margin: 1 });
      setSetup({ ...data, qr });
      setCode("");
    } catch (err) {
      setError(errorText(err, "Не удалось начать настройку"));
    } finally {
      setBusy(false);
    }
  }

  async function enable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const data = await api.post<TokensResponse & { backup_codes: string[] }>("/admin/2fa/enable", { code });
      setTokens(data.access_token, data.refresh_token);
      setBackupCodes(data.backup_codes);
      setSetup(null);
      setCode("");
      await load();
    } catch (err) {
      setError(errorText(err, "Не удалось включить 2FA"));
    } finally {
      setBusy(false);
    }
  }

  async function disable(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm("Отключить двухфакторную аутентификацию? Резервные коды перестанут действовать.")) return;
    setError(null);
    setBusy(true);
    try {
      const data = await api.post<TokensResponse>("/admin/2fa/disable", { password, code });
      setTokens(data.access_token, data.refresh_token);
      setPassword("");
      setCode("");
      setBackupCodes(null);
      await load();
    } catch (err) {
      setError(errorText(err, "Не удалось отключить 2FA"));
    } finally {
      setBusy(false);
    }
  }

  async function regenerateCodes(e: FormEvent) {
    e.preventDefault();
    if (!window.confirm("Выпустить новые резервные коды? Старые перестанут действовать.")) return;
    setError(null);
    setBusy(true);
    try {
      const data = await api.post<{ backup_codes: string[] }>("/admin/2fa/backup-codes", { code: regenCode });
      setBackupCodes(data.backup_codes);
      setRegenCode("");
      await load();
    } catch (err) {
      setError(errorText(err, "Не удалось выпустить резервные коды"));
    } finally {
      setBusy(false);
    }
  }

  async function copyCodes() {
    if (!backupCodes) return;
    try {
      await navigator.clipboard.writeText(backupCodes.join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Не удалось скопировать — выделите коды и скопируйте вручную");
    }
  }

  return (
    <div>
      <h1>Безопасность</h1>
      <Shield />
      <p className="muted">
        Двухфакторная аутентификация: при входе, кроме пароля, нужен код из приложения на телефоне
        (Google Authenticator, Яндекс Ключ, 1Password и т.п.).
      </p>

      {error && <div className="message message-error" style={{ margin: "12px 0" }}>{error}</div>}

      {status === null && !error && <p className="muted">Загрузка...</p>}

      {status && <ChangePasswordCard twoFactorEnabled={status.enabled} />}
      {status && <BlockedContactsCard />}

      {backupCodes && (
        <div className="card" style={{ maxWidth: 640, marginTop: 12 }}>
          <div className="message message-success" style={{ marginBottom: 12 }}>
            2FA включена. Сохраните резервные коды — они показываются только один раз.
          </div>
          <p className="muted">
            Каждый код можно использовать для входа один раз, если телефона нет под рукой. Храните их отдельно от
            телефона (распечатайте или сохраните в менеджере паролей).
          </p>
          <div className="backup-codes">
            {backupCodes.map((c) => (
              <span key={c}>{c}</span>
            ))}
          </div>
          <div className="card-actions">
            <button className="btn-secondary" onClick={copyCodes}>
              {copied ? "Скопировано" : "Скопировать"}
            </button>
            <button className="btn-primary" onClick={() => setBackupCodes(null)}>
              Я сохранил коды
            </button>
          </div>
        </div>
      )}

      {status && (
        <div className="card" style={{ maxWidth: 640, marginTop: 12 }}>
          <div className="card-row">
            <div>
              <strong>Двухфакторная аутентификация</strong>
              <div className="muted">
                {status.enabled
                  ? `Включена · резервных кодов осталось: ${status.backup_codes_left}`
                  : "Выключена — вход только по паролю"}
              </div>
            </div>
            <span className={status.enabled ? "badge badge-confirmed" : "badge badge-cancelled"}>
              {status.enabled ? "Включена" : "Выключена"}
            </span>
          </div>

          {!status.enabled && !setup && (
            <button className="btn-primary" style={{ marginTop: 16 }} onClick={startSetup} disabled={busy}>
              Включить 2FA
            </button>
          )}

          {!status.enabled && setup && (
            <form onSubmit={enable} style={{ marginTop: 16 }}>
              <p>1. Отсканируйте QR-код приложением-аутентификатором.</p>
              <img src={setup.qr} alt="QR-код для приложения-аутентификатора" width={220} height={220} />
              <p className="muted">
                Не получается отсканировать? Введите ключ вручную: <code className="totp-secret">{setup.secret}</code>
              </p>
              <p>2. Введите 6-значный код из приложения.</p>
              <div className="form-grid">
                <label>
                  Код из приложения
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    autoFocus
                  />
                </label>
              </div>
              <div className="card-actions" style={{ marginTop: 12 }}>
                <button className="btn-primary" type="submit" disabled={busy}>
                  Подтвердить и включить
                </button>
                <button className="btn-secondary" type="button" onClick={() => setSetup(null)} disabled={busy}>
                  Отмена
                </button>
              </div>
            </form>
          )}

          {status.enabled && (
            <form onSubmit={regenerateCodes} style={{ marginTop: 16 }}>
              <p className="muted">
                Резервные коды закончились или могли попасть в чужие руки — выпустите новые (нужен код из приложения).
              </p>
              <div className="form-grid">
                <label>
                  Код из приложения
                  <input
                    value={regenCode}
                    onChange={(e) => setRegenCode(e.target.value)}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                  />
                </label>
              </div>
              <button className="btn-secondary" type="submit" style={{ marginTop: 12 }} disabled={busy}>
                Новые резервные коды
              </button>
            </form>
          )}

          {status.enabled && (
            <form onSubmit={disable} style={{ marginTop: 24 }}>
              <p className="muted">Чтобы отключить 2FA, введите пароль и код из приложения (или резервный код).</p>
              <div className="form-grid">
                <label>
                  Пароль
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </label>
                <label>
                  Код 2FA или резервный код
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    autoComplete="one-time-code"
                    maxLength={20}
                    required
                  />
                </label>
              </div>
              <button className="btn-danger" type="submit" style={{ marginTop: 12 }} disabled={busy}>
                Отключить 2FA
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

type Reading = {state: string; at: number | null};
type BotRow = {role: "admin" | "client"; api: Reading; polling: Reading};
const labels: Record<string,string> = {
  ok:"В норме", unknown:"Нет данных", stale:"Данные устарели", identity:"ID не совпадает",
  webhook:"Неожиданный webhook", unauthorized:"Ошибка авторизации", forbidden:"Доступ запрещён",
  conflict:"Возможен конфликт опроса", network:"Сбой связи", limited:"Лимит запросов",
  error:"Ошибка API", unverified:"Ожидаемый ID не задан"
};
function reading(value: Reading) {
  return (labels[value.state] ?? "Нет данных") + (value.at ? " · " + new Date(value.at).toLocaleTimeString() : "");
}
function Shield() {
  const [rows, setRows] = useState<BotRow[] | null>();
  useEffect(() => {
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const data = await api.get<BotRow[]>("/admin/shield");
        if (active) setRows(data);
      } catch {
        if (active) setRows(null);
      }
      if (active) timer = window.setTimeout(refresh, 30000);
    }
    void refresh();
    return () => {active = false; window.clearTimeout(timer)};
  }, []);
  return <section className="card">
    <h2>Security Shield · Telegram</h2>
    {rows ? rows.map(row => <p key={row.role}>
      <strong>{row.role === "admin" ? "Административный бот" : "Клиентский бот"}</strong>
      <br/>API — {reading(row.api)}<br/>Опрос сообщений — {reading(row.polling)}
    </p>) : <p>{rows === null ? "Мониторинг недоступен" : "Загрузка…"}</p>}
    <p className="muted">Время последней проверки указано по часам браузера. Отсутствие ошибок не исключает компрометацию.</p>
  </section>;
}
