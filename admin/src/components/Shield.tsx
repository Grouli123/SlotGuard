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
type MaxAdmin = {
  configuration: string;
  lastSent?: string;
  queued: number;
  failed: number;
  pending: number;
  unresolved: number;
  dailyTime?: string;
  daily?: { state: string; sentAt?: string };
};
type Report = {
  host?: {
    state: string;
    at?: number;
    checks?: Record<string, string>;
    metrics?: { cpu?: number; ram: number; disk: number; inodes: number; connections: number };
  };
  privacy?: {
    browserRestricted: boolean;
    mode: string;
    blocked: number;
    testReady: boolean;
    services: { name: string; allowed: boolean; approved: boolean }[];
    smtp?: { state: string; checkedAt: string; successAt?: string };
    history: { state: string; lastAt?: string; attempts: number }[];
    backup: { backup?: string; restore?: string; lastSuccess?: string; result?: string; state: string };
  };
  openCount: number;
  maxAdmin?: MaxAdmin;
  rows: Reading[];
  incidents: Incident[];
  channels: { email: boolean; max: boolean };
};
import { api } from "../api";
const names: Record<string, string> = {
  admin: "Telegram · администратор",
  client: "Telegram · клиент",
  "admin-poll": "Опрос · администратор",
  "client-poll": "Опрос · клиент",
  vk: "ВКонтакте",
  max: "MAX · клиент",
  "max-admin": "MAX · администратор",
  "max-hook": "Webhook MAX · администратор",
  server: "CPU",
  ram: "Память",
  disk: "Диск",
  inodes: "Индексные дескрипторы",
  network: "Сеть",
  ssh: "SSH",
  firewall: "Сетевой экран",
  waf: "Веб-защита",
  integrity: "Целостность",
  updates: "Обновления",
  containers: "Контейнеры",
  nginx: "Nginx",
  certificate: "Сертификаты",
  vulnerabilities: "Аудит зависимостей",
  panel: "Админка",
  fail2ban: "Fail2Ban",
  "host-report": "Отчёт VPS",
  access: "Попытки входа",
  egress: "Политика соединений",
  site: "Сайт",
  api: "Backend API",
  postgres: "PostgreSQL",
  backup: "Резервные копии",
  shield: "Security Shield",
  "shield-abuse": "Порог запросов",
  "shield-commands": "Команды MAX",
  "shield-delivery": "Доставка уведомлений",
  inbox: "Очередь webhook",
};
const labels: Record<string, string> = {
  ok: "В норме",
  unconfigured: "Не настроен",
  disabled: "Отключён",
  configured: "Настроен",
  invalid: "Проверить настройки или запросы",
  restore: "Ошибка восстановления",
  missing: "Нет отчёта о копии",
  overload: "Перегрузка",
  overflow: "Очередь заполнена",
  repeats: "Частые повторы",
  uncertain: "Результат неизвестен",
  running: "В работе",
  submitting: "Отправляется",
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
  const [query, setQuery] = useState("");
  const [actions, setActions] = useState<{ id: number; action: string; timestamp: string; level: string }[]>(
    [],
  );
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        api
          .get<typeof actions>("/admin/shield/actions?q=" + encodeURIComponent(query))
          .then((data) => {
            if (live) setActions(Array.isArray(data) ? data : []);
          })
          .catch(() => {
            if (live) setActions([]);
          }),
      350,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, report]);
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
        path === "smtp-test"
          ? "SMTP принял письмо. Проверьте тестовый ящик."
          : path.endsWith("check")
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
  const privacy = report?.privacy;
  const readings = report?.rows.filter(r => r.state !== "unconfigured") ?? [];
  const checks = Object.entries(report?.host?.checks ?? {}).filter(([,v])=>v !== "disabled" && v !== "unknown");
  const host = report?.host;
  const showHost = host?.state === "ok" && (host.metrics || checks.length > 0);
  const scope = readings.filter(r => r.source !== "backup" || !privacy?.backup);
  const other = scope.filter(r => !report?.maxAdmin || !["max-admin","max-hook"].includes(r.source));
  const states = scope.map(r => r.state);
  if (privacy?.backup && privacy.backup.state !== "unconfigured") states.push(privacy.backup.state);
  const issues = states.filter(state => state !== "ok").length;
  const bot = report?.maxAdmin;
  const adminApi = report?.rows?.find((r) => r.source === "max-admin");
  const hook = report?.rows?.find((r) => r.source === "max-hook");
  return (
    <section className="shield">
      <div className="shield-line">
        <h2>Security Shield</h2>
        <button disabled={busy} onClick={() => void action("check")}>
          {busy ? "Подождите…" : "Проверить сейчас"}
        </button>
      </div>
      <p role="status" className="muted">
        {report ? <>Открытые инциденты · {report.openCount}　 Проверки приложения · {states.length}　 Требуют внимания · {states.length ? issues : "—"}</> : "Нет свежих данных"}
      </p>
      {notice && <p role="status">{notice}</p>}
      {other.length > 0 && <div className="shield-grid">
        {other.map(r => <article key={r.source}>
          <strong>{names[r.source] ?? r.source}</strong>
          <div className={r.state==="ok"?"good":"attention"}>{labels[r.state] ?? "Нет данных"}</div>
          <small>Проверка · {date(r.checkedAt)}</small>
          {r.state!=="ok" && r.successAt && <small><br/>Успех · {date(r.successAt)}</small>}
        </article>)}
      </div>}
      <div className="shield-pair">
        {privacy?.backup && privacy.backup.state!=="unconfigured" && <article>
          <h3>Резервные копии</h3>
          <p className={privacy.backup.state==="ok"?"good":"attention"}>{labels[privacy.backup.state] ?? "Не проверено"}</p>
          <p>Последняя копия · {date(privacy.backup.backup)}</p>
          <p>Восстановление · {privacy.backup.result || "Нет данных"}<br/>{date(privacy.backup.restore)}</p>
          {privacy.backup.lastSuccess && privacy.backup.restore!==privacy.backup.lastSuccess &&
            <small>Последний успех · {date(privacy.backup.lastSuccess)}</small>}
        </article>}
        {bot && <article>
          <h3>MAX · администратор</h3>
          <p>{labels[bot.configuration]} · API — {labels[adminApi?.state || "unknown"]} · Webhook — {labels[hook?.state || "unknown"]}</p>
          <small>Последний успешный контакт · {date(adminApi?.successAt)}<br/>Последнее уведомление · {date(bot.lastSent)}</small>
          <p>В очереди · {bot.queued + bot.pending}　 Ошибки и неподтверждённые · {bot.unresolved + bot.failed}</p>
          <small>Сводка · {bot.dailyTime ? bot.dailyTime + " МСК" : "выключена"}
            {bot.daily && <> · {labels[bot.daily.state] ?? "Нет данных"} {bot.daily.sentAt && date(bot.daily.sentAt)}</>}</small>
        </article>}
      </div>
      {showHost && <article>
        <h3>Сервер и защитные службы</h3>
        {host.metrics && <p>CPU {host.metrics.cpu ?? "—"}% · RAM {host.metrics.ram}% · Диск {host.metrics.disk}% · Inodes {host.metrics.inodes}% · Соединений {host.metrics.connections}</p>}
        {checks.map(([k,v])=><span key={k} className={v==="ok"?"good":"attention"}>{names[k] ?? k} · {v==="ok"?"В норме":v==="warning"?"Внимание":"Ошибка"}　</span>)}
      </article>}
      {host && !["ok","unconfigured","missing"].includes(host.state) && <p className="attention">Отчёт VPS · {labels[host.state] ?? "недоступен"}</p>}
      {(!!filter || !!report?.incidents?.length) && <><div className="shield-line">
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
      </>}
      {privacy && <>
        <details open={privacy.mode!=="RU_STRICT" || privacy.blocked>0 || privacy.services.some(s=>s.allowed && !s.approved)}>
          <summary>Локализация · {privacy.mode} · заблокировано запросов {privacy.blocked}</summary>
          {privacy.mode!=="RU_STRICT" && <p className="attention">Строгий режим не действует</p>}
          {privacy.services.map(s=><p key={s.name}>{names[s.name] ?? s.name} · {!s.allowed ? "Отключено политикой" : s.approved ? "Допущено владельцем" : "Требуется подтверждение"}</p>)}
          <small>Метрика и карта · {privacy.browserRestricted ? "отключены политикой" : "требуется проверка"}. Допуск не подтверждает географию обработки.</small>
        </details>
        <details open={!!privacy.smtp && privacy.smtp.state!=="ok"}>
          <summary>Почта SMTP · {report?.channels.email ? "настроена" : "отключена"}</summary>
          {privacy.smtp && <p>Тест · {date(privacy.smtp.checkedAt)} · {privacy.smtp.state==="ok"?"Принято сервером":"Ошибка"}</p>}
          {privacy.testReady && <button disabled={busy} onClick={()=>{if(window.confirm("Отправить письмо на тестовый адрес?")) void action("smtp-test")}}>Проверить SMTP</button>}
          {privacy.history.map((item,i)=><p key={i}>{date(item.lastAt)} · {labels[item.state] ?? "Нет данных"} · Попыток {item.attempts}</p>)}
        </details>
      </>}
      <details>
        <summary>Действия администраторов</summary>
        <input aria-label="Поиск действий" maxLength={48} placeholder="Поиск по действию" value={query} onChange={e=>setQuery(e.target.value)}/>
        {actions.map(i=><p key={i.id}>{date(i.timestamp)} · {i.level==="warning"?"Внимание":"Событие"} · {i.action}</p>)}
      </details>
      <details>
        <summary>Техническая справка</summary>
        <p>Время указано по Москве. Показаны подключённые проверки. {!showHost && "Без актуального отчёта VPS состояние сервера неизвестно."} Настройка уведомлений не подтверждает доставку.</p>
        <p>При несовпадении ID сверьте учётную запись и webhook в кабинете провайдера. Новый вход отзывает прежнюю сессию.</p>
      </details>
    </section>
  );
}
