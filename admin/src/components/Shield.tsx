import { useState, useEffect } from "react";
type Reading = { source: string; state: string; checkedAt?: string; successAt?: string };
type Incident = {
  id: string;
  source: string;
  kind: string;
  severity: string;
  firstAt: string;
  lastAt: string;
  repeats: number;
  status: string;
  ackAt?: string;
  recoveredAt?: string;
  deliveries: { channel: string; phase: string; state: string; attempts: number }[];
};
type Report = { rows: Reading[]; incidents: Incident[]; channels: { email: boolean; max: boolean } };
import { api } from "../api";
const names: Record<string, string> = {
  admin: "Telegram · администратор",
  client: "Telegram · клиент",
  "admin-poll": "Опрос · администратор",
  "client-poll": "Опрос · клиент",
  vk: "ВКонтакте",
  max: "MAX",
  inbox: "Очередь webhook",
};
const labels: Record<string, string> = {
  ok: "В норме",
  unknown: "Нет данных",
  stale: "Устарело",
  identity: "Не совпадает ID",
  webhook: "Проверить webhook",
  unauthorized: "Нет авторизации",
  forbidden: "Доступ запрещён",
  conflict: "Возможен конфликт опроса",
  network: "Сбой связи",
  limited: "Лимит запросов",
  error: "Ошибка API",
  unverified: "Не проверено",
  failed: "Ошибка",
  open: "Открыт",
  changed: "Состояние изменилось",
  recovered: "Восстановлено",
  acknowledged: "Прочитано",
  queued: "В очереди",
  accepted: "Принято провайдером",
  superseded: "Снято",
  sending: "Отправка",
};
const date = (v?: string) => (v ? new Date(v).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" }) : "—");

export function Shield() {
  const [report, setReport] = useState<Report>();
  const [filter, setFilter] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const data = await api.get<Report>("/admin/shield" + (filter ? "?severity=" + filter : ""));
        if (active) setReport(data);
      } catch {
        if (active) {
          setReport(undefined);
          setNotice("Нет доступа к мониторингу или сервер недоступен");
        }
      } finally {
        if (active) timer = window.setTimeout(refresh, 30000);
      }
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [filter, version]);
  async function action(path: string) {
    setBusy(true);
    try {
      const result = await api.post<{ checked?: number }>("/admin/shield/" + path);
      setNotice(
        path === "check"
          ? result.checked
            ? "Проверено интеграций — " + result.checked
            : "Дождитесь очередного интервала проверки"
          : "Журнал обновлён",
      );
      setVersion((v) => v + 1);
    } catch {
      setNotice("Запрос не выполнен. Повторите через минуту.");
    } finally {
      setBusy(false);
    }
  }
  const healthy = report?.rows?.length === 7 && report.rows.every((r) => r.state === "ok");
  return (
    <section className="shield">
      <div className="shield-line">
        <h2>Security Shield</h2>
        <button disabled={busy} onClick={() => void action("check")}>
          {busy ? "Подождите…" : "Проверить сейчас"}
        </button>
      </div>
      <p role="status">
        {!report?.rows
          ? "Нет свежих данных"
          : healthy
            ? "Все проверки интеграций пройдены"
            : "Есть ошибки или непроверенные компоненты"}
      </p>
      {notice && <p>{notice}</p>}
      <div className="shield-grid">
        {report?.rows?.map((r) => (
          <article key={r.source}>
            <strong>{names[r.source]}</strong>
            <div className={r.state === "ok" ? "good" : "attention"}>{labels[r.state] ?? "Нет данных"}</div>
            <small>
              Проверка · {date(r.checkedAt)}
              <br />
              Успех · {date(r.successAt)}
            </small>
          </article>
        ))}
      </div>
      <div className="shield-line">
        <h3>Журнал · МСК</h3>
        <select aria-label="Серьёзность" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">Все уровни</option>
          <option value="critical">Критические</option>
          <option value="warning">Предупреждения</option>
        </select>
      </div>
      {report?.incidents?.length === 0 && <p>Нет событий по выбранному фильтру.</p>}
      {report?.incidents?.map((i) => (
        <article key={i.id}>
          <strong>
            {i.severity === "critical" ? "Критично" : "Предупреждение"} · {names[i.source]} · {labels[i.kind]}
          </strong>
          <p>
            {labels[i.status]} · Срабатываний {i.repeats}
          </p>
          <small>
            Начало · {date(i.firstAt)}
            <br />
            Последнее · {date(i.lastAt)}
            {i.ackAt && (
              <>
                <br />
                Прочитано · {date(i.ackAt)}
              </>
            )}
            {i.recoveredAt && (
              <>
                <br />
                Восстановлено · {date(i.recoveredAt)}
              </>
            )}
          </small>
          {i.deliveries.map((d) => (
            <p key={d.channel + d.phase}>
              {d.channel} · {d.phase === "open" ? "Сбой" : "Восстановление"} · {labels[d.state]} · Попыток{" "}
              {d.attempts}
            </p>
          ))}
          {i.status === "open" && (
            <div>
              <button disabled={busy} onClick={() => void action(i.id + "/ack")}>
                Ознакомлен
              </button>
            </div>
          )}
        </article>
      ))}
      <details>
        <summary>Уведомления и реагирование</summary>
        <p>
          MAX · {report?.channels?.max ? "настроен" : "нет подтверждения настройки"}
          <br />
          Почта · {report?.channels?.email ? "настроена" : "нет подтверждения настройки"}
        </p>
        <p>
          Получатели задаются на сервере. Настройка не подтверждает доставку. При конфликте опроса проверьте число
          процессов. При несовпадении ID сверьте учётную запись и webhook в кабинете провайдера.
        </p>
      </details>
      <details>
        <summary>Проверка сборки · этап 2</summary>
        <p>
          На тестовом стенде PostgreSQL 16 проверены миграции, повторные события, запись и восстановление архива.
          Результаты CI и состояние VPS проверяйте отдельно перед выпуском.
        </p>
      </details>
    </section>
  );
}
