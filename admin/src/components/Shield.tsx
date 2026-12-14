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
  const healthy =
    !!report?.rows?.length &&
    report.host?.state === "ok" &&
    Object.keys(report.host.checks || {}).length === 16 &&
    Object.values(report.host.checks || {}).every((v) => v === "ok") &&
    report.openCount === 0 &&
    !privacy?.blocked &&
    !privacy?.services.some((s) => s.allowed && !s.approved) &&
    report.rows.every((r) => r.state === "ok") &&
    !report.incidents.some((i) => i.status === "open" || i.status === "acknowledged");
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
      <p role="status">
        {!report?.rows
          ? "Нет свежих данных"
          : healthy
            ? "Все проверки интеграций пройдены"
            : "Есть ошибки или непроверенные компоненты"}
      </p>
      {notice && <p>{notice}</p>}
      {privacy && (
        <article style={{ overflowWrap: "anywhere" }}>
          <h3>Локализация и персональные данные</h3>
          <p>
            Режим · {privacy.mode} · Заблокировано HTTP-запросов с запуска ядра · {privacy.blocked}
          </p>
          {privacy.mode !== "RU_STRICT" && (
            <p>Обнаружен риск · строгая локализация не действует или настройка ошибочна.</p>
          )}
          {privacy.services.map((s) => (
            <p key={s.name}>
              {
                (
                  {
                    "max-admin": "MAX Admin",
                    max: "MAX Client",
                    telegram: "Telegram",
                    vk: "VK",
                    captcha: "SmartCaptcha",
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
                    smtp: "SMTP",
                  } as Record<string, string>
                )[s.name]
              }
              {" · "}
              {!s.allowed
                ? "Отключено политикой"
                : s.approved
                  ? "Допущено владельцем"
                  : "Требуется подтверждение"}
            </p>
          ))}
          <p>
            Метрика и встроенная карта ·{" "}
            {privacy.browserRestricted ? "Отключено политикой" : "Требуется подтверждение"}
          </p>
          <p>Допуск в настройках не подтверждает географию обработки. Внешний мониторинг · Нет данных.</p>
          <p>
            Копия · {date(privacy.backup.backup)} · Восстановление · {date(privacy.backup.restore)} ·{" "}
            {privacy.backup.result || "Нет данных"}
          </p>
          <p>Последнее успешное восстановление · {date(privacy.backup.lastSuccess)}</p>
          <div className="shield-line">
            <h3>Почта SMTP</h3>
            <button
              disabled={busy || !privacy.testReady}
              onClick={() => {
                if (window.confirm("Отправить одно письмо на настроенный тестовый адрес?"))
                  void action("smtp-test");
              }}
            >
              Проверить SMTP
            </button>
          </div>
          <p>
            {report?.channels.email ? "Настроено" : "Не настроено или отключено политикой"} · Последний тест ·{" "}
            {date(privacy.smtp?.checkedAt)} ·{" "}
            {privacy.smtp?.state === "ok" ? "Принято сервером" : privacy.smtp ? "Ошибка" : "Нет данных"}
          </p>
          <p>Последние задания доставки</p>
          {privacy.history.map((item, i) => (
            <p key={i}>
              {date(item.lastAt)} ·{" "}
              {(
                {
                  accepted: "Принято сервером",
                  failed: "Ошибка",
                  queued: "В очереди",
                  sending: "Отправляется",
                  overflow: "Очередь заполнена",
                } as Record<string, string>
              )[item.state] || "Нет данных"}{" "}
              · Попыток {item.attempts}
            </p>
          ))}
        </article>
      )}
      {bot && (
        <article>
          <div className="shield-line">
            <h3>MAX — административный бот</h3>
            <button
              disabled={busy || bot.configuration !== "configured"}
              onClick={() => void action("max-check")}
            >
              Проверить MAX
            </button>
          </div>
          <p>
            {labels[bot.configuration]} · API — {labels[adminApi?.state || "unknown"]} · Webhook —{" "}
            {labels[hook?.state || "unknown"]}
          </p>
          <small>
            Последний успешный контакт · {date(adminApi?.successAt)} МСК
            <br />
            Последнее принятое уведомление · {date(bot.lastSent)} МСК
          </small>
          <p>
            В очереди · {bot.queued} уведомлений, {bot.pending} команд и сводок
            <br />
            Ошибки и неподтверждённые отправки · {bot.unresolved + bot.failed}
          </p>
          <p>
            Ежедневная сводка · {bot.dailyTime ? bot.dailyTime + " МСК" : "выключена"}
            {bot.daily && (
              <>
                {" "}
                · {labels[bot.daily.state] ?? "Нет данных"} · {date(bot.daily.sentAt)}
              </>
            )}
          </p>
        </article>
      )}
      <article>
        <h3>Сессия администратора</h3>
        <p>Одна сессия на аккаунт · до четырёх часов. Новый вход отзывает прежний доступ.</p>
        <h3>Действия администраторов</h3>
        <input
          aria-label="Поиск действий"
          maxLength={48}
          placeholder="Поиск по действию"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <details>
          <summary>Последние события ({actions.length})</summary>
          {actions.map((i) => (
            <p key={i.id} style={{ overflowWrap: "anywhere" }}>
              {date(i.timestamp)} · {i.level === "warning" ? "Внимание" : "Событие"} · {i.action}
            </p>
          ))}
        </details>
      </article>
      <article>
        <h3>Сервер и защитные службы</h3>
        {report?.host?.metrics && report.host.at ? (
          <p>
            {date(new Date(report.host.at).toISOString())} МСК · CPU {report.host.metrics.cpu ?? "—"}% · RAM{" "}
            {report.host.metrics.ram}% · Диск {report.host.metrics.disk}% · Inodes{" "}
            {report.host.metrics.inodes}% · Соединений {report.host.metrics.connections}
          </p>
        ) : (
          <p>Нет актуальных данных. Проверьте таймер и права на отчёт.</p>
        )}
        <div className="shield-grid">
          {Object.entries(report?.host?.checks || {}).map(([k, v]) => (
            <article key={k}>
              <strong>{names[k]}</strong>
              <p className={v === "ok" ? "good" : "attention"}>
                {v === "ok"
                  ? "Работает"
                  : v === "failed"
                    ? "Ошибка · проверьте сейчас"
                    : v === "warning"
                      ? "Требуется внимание"
                      : "Проверка недоступна"}
              </p>
              {v !== "ok" && (
                <small>
                  {k === "integrity"
                    ? "Сверьте изменения с выпуском. Не меняйте эталон."
                    : k === "disk"
                      ? "Проверьте свободное место и ротацию."
                      : "Проверьте службу и локальный журнал на VPS."}
                </small>
              )}
            </article>
          ))}
        </div>
      </article>
      <div className="shield-grid">
        {report?.rows
          ?.filter((r) => !["max-admin", "max-hook"].includes(r.source))
          .map((r) => (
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
          Получатели задаются на сервере. Настройка не подтверждает доставку. При конфликте опроса проверьте
          число процессов. При несовпадении ID сверьте учётную запись и webhook в кабинете провайдера.
        </p>
      </details>
      <details>
        <summary>Проверка сборки · этап 3</summary>
        <p>
          На тестовом стенде PostgreSQL 16 проверены миграции, повторные события, запись и восстановление
          архива. Результаты CI и состояние VPS проверяйте отдельно перед выпуском.
        </p>
      </details>
    </section>
  );
}
