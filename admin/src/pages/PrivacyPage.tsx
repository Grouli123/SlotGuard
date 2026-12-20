import {ReferralPanel} from "../components/ReferralPanel";
import { useEffect, useState } from "react";
import { api } from "../api";

type Item = { id: number };
type Review = Item & {
  text: string;
  source: string;
  date: string;
  rank: number;
  status: string;
  evidence: string;
};
type Totals = { invited:number; visits:number; granted:number; used:number; available:number; pending:number };
type Data = {
  referrals?:Totals;
  total: number;
  given: number;
  withdrawn: number;
  waiting: number;
  requests: number;
  manualMode: boolean;
  captcha: boolean;
  vk: boolean;
  max: boolean;
  policy: { browserRestricted: boolean; metrikaApproved?:boolean };
  backup: { state: string };
  clients: (Item & { name: string; phone: string; createdAt: string })[];
  history: (Item & {
    clientId: number;
    kind: string;
    status: string;
    at: string;
    action: string;
    channel: string;
    version: string;
    hash: string;
  })[];
  queue: (Item & {
    clientId: number;
    received: string;
    type: string;
    status: string;
    due: string;
    owner: number;
    result: string;
    completed: string;
  })[];
  docs: {
    id: string;
    published: string;
    revision: string;
    sha256: string;
    content: string;
    previous: string;
    status: string;
  }[];
  limits: { historyDays: number; cancelledDays: number; reminders: boolean; hours: number[] };
  expired: Record<string, number>;
  logs: (Item & { at: string; event: string; counts: Record<string, unknown> })[];
  notices: (Item & { hours: number; bookingId: number; status: string; attempts: number })[];
  manual: (Item & { startAt: string })[];
  reviews: Review[];
};
const tabs = ["Обзор", "Согласия", "Обращения", "Хранение", "Документы", "Настройки", "Отзывы"];
const labels: Record<string, string> = {
  access: "Предоставление сведений",
  correct: "Исправление",
  withdraw: "Отзыв согласия",
  stop: "Прекращение обработки",
  delete: "Удаление",
  other: "Иное",
  given: "Дано",
  legacy: "Версия неизвестна",
  withdrawn: "Отозвано",
  new: "Новое",
  review: "На проверке",
  closed: "Завершено",
  fulfilled: "Исполнено",
  legal_hold: "Хранение по иному основанию",
  refused: "Мотивированный отказ",
  draft: "Черновик",
  published: "Опубликовано",
  pending:"Неподтверждённые",deliveries:"Напоминания",
  clients: "Карточки",
  cancelled: "Отменённые",
  notices: "Уведомления",
  audit: "Аудит",
  open: "Активные",
  logs: "Доставка",
  courses: "Курсы",
  blocks: "Блокировки",
  requests: "Другие запросы",
  referrals: "Приглашения",
  bookings: "Записи",
  otherProfiles: "Другие карточки с этим телефоном",
  duplicateOnly: "Можно убрать как пустой дубль",
  protectedLinks: "Код или привязка",
  revoked: "Отзывы доступа",
  hasNotes: "Заметки",
  deletionRequests: "Запросы удаления",
  blocked: "Требуется разбор",
};
const dt = (s: string) =>
  s
    ? new Date(s).toLocaleString("ru-RU", {
        timeZone: "Europe/Moscow",
        dateStyle: "short",
        timeStyle: "short",
      })
    : "—";
const msk = (s: string) => new Date(s + "+03:00").toISOString();
const local = (s: string) => new Date(+new Date(s) + 10800000).toISOString().slice(0, 16);
const options = (list: string[]) =>
  list.map((x) => (
    <option key={x} value={x}>
      {labels[x] || x}
    </option>
  ));
const counts = (data: Record<string, unknown>) =>
  <span className="pd-counts">
    {Object.entries(data).map(([k, v]) => (
      <span key={k}>{labels[k] || k} · <strong>{typeof v === "boolean" ? (v ? "да" : "нет") : String(v)}</strong></span>
    ))}
  </span>;
const displayPhone = (value: string) =>
  value.replace(/^\+7(\d{3})(\d{3})(\d{2})(\d{2})$/, "+7 ($1) $2-$3-$4");
export function PrivacyPage() {
  const [tab, setTab] = useState(0),
    [data, set] = useState<Data>(),
    [msg, say] = useState(""),
    [busy, lock] = useState(false);
  const [client, setClient] = useState(""),
    [search, setSearch] = useState(""),
    [chosen, choose] = useState(0),
    [channel, setChannel] = useState(""),
    [status, setStatus] = useState("");
  const [preview, show] = useState<Record<string, unknown>>(),
    [edit, select] = useState<Review>();
  const selected = data?.clients.find(c => c.id === chosen);
  const clientId = selected?.id ?? 0;
  const deletions = data?.queue.filter(q => q.clientId === clientId && q.type === "delete" && !q.completed) ?? [];
  function clearSelection() {
    choose(0);
    show(undefined);
    say("");
  }
  async function run(action = "overview", body: object = {}) {
    if (busy) return;
    lock(true);
    say("");
    show(undefined);
    try {
      if (action !== "overview") {
        const r = await api.post<Record<string, unknown>>("/admin/privacy/" + action, body);
        if (action === "preview") {
          show(r);
          return;
        }
        if (action === "redact" || action === "duplicate") {
          clearSelection();
          setClient("");
          setSearch("");
          set(undefined);
          say("Персональные данные карточки №" + clientId + " удалены. История записей сохранена.");
        } else say("Сохранено");
        select(undefined);
      }
      set(
        await api.post<Data>("/admin/privacy/overview", {
          contacts: true,
          clientId: (action === "redact" || action === "duplicate") ? undefined : Number(client) || undefined,
          search: (action === "redact" || action === "duplicate") ? undefined : search.trim() || undefined,
          status: status || undefined,
          channel: channel || undefined,
          ...(action === "overview" ? body : {}),
        }),
      );
    } catch (error) {
      say(error instanceof Error ? error.message : "Не выполнено. Проверьте ввод и связанные записи.");
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void run();
  }, []);
  const d = data;
  const idField = (
    <label>
      ID карточки
      <input
        type="number"
        min="1"
        disabled={busy}
        value={client}
        onChange={(e) => {
          setClient(e.target.value);
          setSearch("");
          clearSelection();
        }}
      />
    </label>
  );
  function form(
    action: string,
    fields: React.ReactNode,
    build: (v: Record<string, string>) => object,
    button = "Сохранить",
  ) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = e.currentTarget;
          const values = Object.fromEntries(new FormData(f)) as Record<string, string>;
          if (action === "duplicate" && !window.confirm("Обезличить только пустую карточку №" + clientId + "? Другие карточки и приглашения сохранятся. Отменить действие нельзя.")) return;
          if (action === "redact" && !window.confirm("Удалить имя, телефон, заметки, код и привязки карточки №" + clientId + "? Действие необратимо.")) return;
          void run(action, build(values));
        }}
      >
        {fields}
        <button className={(action === "redact" || action === "duplicate") ? "pd-danger" : undefined} disabled={busy || (action === "case" && !clientId)}>{button}</button>
      </form>
    );
  }
  return (
    <section className="pd">
      <h1>Персональные данные</h1>
      <div className="pd-tabs">
        {tabs.map((t, i) => (
          <button
            key={t}
            disabled={busy}
            aria-pressed={i === tab}
            onClick={() => {
              setTab(i);
              say("");
              show(undefined);
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <p role="status">{busy ? "Обновление…" : msg}</p>
      {!d ? (
        <button onClick={() => run()}>Обновить</button>
      ) : (
        <>
          {tab < 4 && (
            <article>
              <h2>Поиск карточки</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run();
                }}
              >
                {idField}
                <label>
                  ФИО или телефон
                  <input
                    type="search" autoComplete="off" disabled={busy}
                    placeholder="Имя, фамилия или от 4 цифр"
                    maxLength={100}
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setClient("");
                      clearSelection();
                    }}
                  />
                </label>
                <button disabled={busy}>Найти</button>
                <button type="button" disabled={busy} aria-pressed={false} onClick={() => {
                  clearSelection();
                  setClient("");
                  setSearch("");
                  void run("overview", {clientId: undefined, search: undefined});
                }}>Сбросить</button>
              </form>
              <p>{d.clients.length ? "До 50 последних совпадений. Время создания карточки по Москве." : "Карточки не найдены. Проверьте запрос или сбросьте поиск."}</p>
              <div className="pd-results">
                {d.clients.map(c => (
                  <button type="button" key={c.id} disabled={busy}
                    aria-pressed={clientId === c.id}
                    onClick={() => {
                      choose(c.id);
                      setClient(String(c.id));
                      setSearch("");
                      void run("overview", { clientId: c.id, search: undefined });
                    }}>
                    <span>№{c.id}</span>
                    <strong>{c.name || "Имя не указано"}</strong>
                    <span>{displayPhone(c.phone)}</span>
                    <time dateTime={c.createdAt}>{dt(c.createdAt)}</time>
                  </button>
                ))}
              </div>
              {selected && <div className="pd-removal" key={clientId}>
                <p>Выбрана карточка №{clientId} · <strong>{selected.name}</strong> · {displayPhone(selected.phone)}</p>
                <button className="pd-danger" type="button" disabled={busy}
                  aria-expanded={!!preview}
                  onClick={() => preview ? show(undefined) : void run("preview", {clientId})}>
                  {preview ? "Закрыть проверку" : "Удалить персональные данные"}
                </button>
                {preview && <div role="region" aria-label="Проверка перед удалением">
                  {preview.duplicateOnly === true ? <p>В этой карточке нет записей, кода или привязок. Совпадения телефона и приглашения относятся к номеру. Можно удалить имя и телефон только из карточки №{clientId}. Остальные карточки, приглашения и бонусы сохранятся.</p> : <p>Из карточки исчезнут имя, телефон, заметки, код приглашения и привязки к мессенджерам.
                    История записей, журналы и резервные копии сохранятся.</p>}
                  {counts(preview)}
                  {!d.manualMode && <p role="status">На сервере включён только просмотр. Для удаления администратору нужно включить PRIVACY_REDACT=manual в backend.</p>}
                  {!!preview.blocked && <p role="status">Удаление заблокировано. Проверьте связи — {["open","courses","referrals","blocks","requests","otherProfiles"]
                    .filter(k => Number(preview[k]) > 0).map(k => labels[k] + " (" + String(preview[k]) + ")").join(", ")}.</p>}
                  {!!preview.blocked && Number(preview.otherProfiles) > 0 && <p>Для удаления пустого дубля не должно быть записей, кода, привязок, заметок, отзыва доступа, курсов, блокировок и других открытых обращений. Сверьте остальные карточки по телефону.</p>}
                  {d.manualMode && preview.duplicateOnly === true && preview.deletionRequests === 0 && form(
                    "duplicate",
                    <>
                      <label><input type="checkbox" required /> Я проверил, что карточка №{clientId} — лишний дубль</label>
                      <label><input type="checkbox" required /> Нет оснований сохранять данные этой карточки</label>
                      <label>Введите ДУБЛЬ {clientId}
                        <input required name="confirm" autoComplete="off" pattern={"ДУБЛЬ " + clientId} />
                      </label>
                    </>,
                    v => ({clientId, verified:true, noHold:true, confirm:v.confirm}),
                    "Удалить данные пустого дубля",
                  )}
                  {d.manualMode && !preview.blocked && !(preview.duplicateOnly === true && preview.deletionRequests === 0) && (deletions.length ? form(
                    "redact",
                    <>
                      <label>Обращение об удалении
                        <select required name="request">
                          {deletions.map(q => <option key={q.id} value={q.id}>№{q.id} · {dt(q.received)}</option>)}
                        </select>
                      </label>
                      <label><input type="checkbox" required /> Личность проверена</label>
                      <label><input type="checkbox" required /> Нет обязательств, претензий и оснований хранения</label>
                      <label>Введите СНЯТЬ {clientId}
                        <input required name="confirm" autoComplete="off" pattern={"СНЯТЬ " + clientId} />
                      </label>
                    </>,
                    v => ({clientId, verified:true, noHold:true, confirm:v.confirm, request:Number(v.request)}),
                    "Подтвердить удаление",
                  ) : <>
                    <p>Нет открытого обращения об удалении. Если клиент обратился, зарегистрируйте его запрос и снова откройте проверку.</p>
                    {form("case", <>
                      <label>Получено<input required name="received" type="datetime-local" defaultValue={local(new Date().toISOString())}/></label>
                      <label>Срок ответа<input required name="due" type="datetime-local"/></label>
                    </>, v => ({clientId,type:"delete",received:msk(v.received),due:msk(v.due)}), "Зарегистрировать запрос удаления")}
                  </>)}
                </div>}
              </div>}
            </article>
          )}
          {tab === 0 && (
            <>
              <article>
                <h2>Все карточки · {d.total}</h2>
                <p>
                  Зафиксировано согласий · {d.given}　 Отозвано · {d.withdrawn}
                </p>
                <p>
                  Обращений · {d.requests}　 Ожидают ответа · {d.waiting}
                </p>
                <p>Ежедневный просмотр без удаления. За пределами срока</p>
                {counts(d.expired)}
                <p>
                  Проверьте сроки новых обращений и основания хранения. Старые отметки без редакции не
                  учитываются как доказанные согласия.
                </p>
              </article>
              <article>
                <h2>Приведи друга</h2>
                {d.referrals && <p>По всей студии · приглашений {d.referrals.invited} · первых визитов {d.referrals.visits} · начислено {d.referrals.granted} · использовано {d.referrals.used}</p>}
                <p>Выберите проверенную карточку. Разовый ключ выдавайте лично. Ссылка для друга содержит только код приглашения.</p>
                {selected && <ReferralPanel key={clientId} clientId={clientId}/>}
              </article>
              <article>
                <h2>Напомнить вручную · ближайшие сутки</h2>
                {d.manual.length
                  ? d.manual.map((b) => (
                      <p key={b.id}>
                        Заявка №{b.id} · {dt(b.startAt)}
                      </p>
                    ))
                  : "Нет заявок сайта и телефона"}
              </article>
            </>
          )}
          {tab === 1 && (
            <article>
              <h2>События согласия</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run();
                }}
              >
                <label>
                  Канал
                  <select value={channel} onChange={(e) => setChannel(e.target.value)}>
                    <option value="">Все</option>
                    {options(["site", "vk", "max", "unknown", "admin"])}
                  </select>
                </label>
                <label>
                  Событие
                  <select value={status} onChange={(e) => setStatus(e.target.value)}>
                    <option value="">Все</option>
                    {options(["given", "withdrawn", "legacy"])}
                  </select>
                </label>
                <button>Применить</button>
              </form>
              {d.history.map((h) => (
                <details key={h.id}>
                  <summary>
                    №{h.clientId} · {dt(h.at)} · {labels[h.status]} · {h.channel}
                  </summary>
                  <p>
                    {h.kind} · {h.action} · {h.version || "Редакция неизвестна"} · {h.hash}
                  </p>
                  {h.version && (
                    <p>
                      {
                        new DOMParser().parseFromString(
                          d.docs.find((v) => v.id === h.version)?.content || "",
                          "text/html",
                        ).body.textContent
                      }
                    </p>
                  )}
                </details>
              ))}
              {!d.history.length && "Нет событий"}
              {d.history.length === 50 && (
                <button onClick={() => run("overview", { before: d.history[49].id })}>Далее</button>
              )}
            </article>
          )}
          {tab === 2 && (
            <>
              <article>
                <h2>Зарегистрировать обращение</h2>
                <p>
                  Выберите карточку в результатах поиска выше. Укажите срок по виду обращения и рабочему календарю. Не вводите диагнозы
                  или реквизиты документов.
                </p>
                {form(
                  "case",
                  <>
                    <label>
                      Тип
                      <select name="type">
                        {options(["access", "correct", "withdraw", "stop", "delete", "other"])}
                      </select>
                    </label>
                    <label>
                      Получено
                      <input
                        required
                        name="received"
                        type="datetime-local"
                        defaultValue={local(new Date().toISOString())}
                      />
                    </label>
                    <label>
                      Срок
                      <input required name="due" type="datetime-local" />
                    </label>
                  </>,
                  (v) => ({ clientId, type: v.type, due: msk(v.due), received: msk(v.received) }),
                  "Создать",
                )}
              </article>
              {d.queue.map((q) => (
                <article key={q.id}>
                  <h3>
                    №{q.id} · {labels[q.type]} · Карточка №{q.clientId}
                  </h3>
                  <p>
                    {dt(q.received)} · {labels[q.status] || q.status} · Срок {dt(q.due)} · Ответственный{" "}
                    {q.owner || "назначить"}
                  </p>
                  {q.completed ? (
                    <p>
                      {labels[q.result] || q.result} · {dt(q.completed)}
                    </p>
                  ) : (
                    form(
                      "resolve",
                      <>
                        <label>
                          Срок
                          <input
                            required
                            name="due"
                            type="datetime-local"
                            defaultValue={q.due ? local(q.due) : ""}
                          />
                        </label>
                        {q.type==="correct"&&<label>Исправленное имя для решения «Исполнено»<input name="name" autoComplete="off" maxLength={100}/></label>}
                        <label>
                          Решение
                          <select name="result">
                            {options([
                              "review",
                              q.type === "withdraw" ? "withdrawn" : "fulfilled",
                              "legal_hold",
                              "refused",
                            ])}
                          </select>
                        </label>
                        <label>
                          <input required type="checkbox" /> Личность и основания проверены
                        </label>
                      </>,
                      (v) => ({ request: q.id, name:v.name||undefined, verified: true, due: msk(v.due), result: v.result }),
                    )
                  )}
                </article>
              ))}
            </>
          )}
          {tab === 3 && (
            <>
              <article>
                <h2>Проверка хранения</h2>
                <p>
                  Автоматически выполняется только подсчёт. Удаление персональных данных · {d.manualMode ? "разрешено" : "выключено"}
                </p>
                {counts(d.expired)}
                <p>Для удаления персональных данных выберите карточку в поиске выше и нажмите «Удалить персональные данные».</p>
              </article>
              <article>
                <h2>Журнал</h2>
                {d.logs.map((l) => (
                  <p key={l.id}>
                    {dt(l.at)} · {l.event} · {counts(l.counts)}
                  </p>
                ))}
              </article>
            </>
          )}
          {tab === 4 && (
            <article>
              <h2>Редакции документов</h2>
              {d.docs.map((v) => (
                <details key={v.id}>
                  <summary>
                    {v.id} · {labels[v.status]} · {dt(v.published)}
                  </summary>
                  <p>
                    Версия {v.revision} · Предыдущая {v.previous || "—"} · SHA-256 {v.sha256}
                  </p>
                  <pre>{v.content}</pre>
                </details>
              ))}
            </article>
          )}
          {tab === 5 && (
            <>
              <article>
                <h2>Интеграции</h2>
                <p>
                  Метрика · {d.policy.metrikaApproved ? "разрешена сервером, проверьте счётчик и согласие" : "выключена сервером"} · Реклама
                  выключена · Telegram только справочный, административная отправка отключена.
                </p>
                <p>
                  Есть настройки · {counts({ SmartCaptcha: d.captcha, VK: d.vk, MAX: d.max })} Резервирование
                  · {d.backup.state}
                </p>
              </article>
              <article>
                <h2>Сроки и напоминания</h2>
                {form(
                  "settings",
                  <>
                    <label>
                      История, дней
                      <input
                        type="number"
                        required
                        min={1}
                        max={1095}
                        name="historyDays"
                        defaultValue={d.limits.historyDays}
                      />
                    </label>
                    <label>
                      Отменённые, дней
                      <input
                        type="number"
                        required
                        min={1}
                        max={365}
                        name="cancelledDays"
                        defaultValue={d.limits.cancelledDays}
                      />
                    </label>
                    <label>
                      За сколько часов, через запятую
                      <input required name="hours" defaultValue={d.limits.hours.join(",")} />
                    </label>
                    <label>
                      <input name="reminders" type="checkbox" defaultChecked={d.limits.reminders} /> VK и MAX
                    </label>
                  </>,
                  (v) => ({
                    historyDays: Number(v.historyDays),
                    cancelledDays: Number(v.cancelledDays),
                    hours: v.hours.split(",").map(Number),
                    reminders: !!v.reminders,
                  }),
                )}
                {d.notices.map((n) => (
                  <p key={n.id}>
                    №{n.bookingId} · {n.hours} ч · {n.status} · попыток {n.attempts}
                  </p>
                ))}
              </article>
            </>
          )}
          {tab === 6 && (
            <>
              <article key={edit?.id || 0}>
                <h2>{edit ? "Изменить отзыв" : "Добавить отзыв"}</h2>
                <p>
                  Вставьте обезличенный текст без контактов, имён и сведений о здоровье. Для публикации
                  укажите внутренний номер разрешения.
                </p>
                {form(
                  "review",
                  <>
                    <textarea
                      aria-label="Текст отзыва"
                      name="text"
                      required
                      maxLength={1200}
                      defaultValue={edit?.text}
                    />
                    <label>
                      Дата
                      <input type="date" name="date" required defaultValue={edit?.date.slice(0, 10)} />
                    </label>
                    <label>
                      Источник
                      <select name="source" defaultValue={edit?.source}>
                        {options(["VK", "offline"])}
                      </select>
                    </label>
                    <label>
                      Порядок
                      <input name="rank" type="number" min="0" max="999" defaultValue={edit?.rank || 0} />
                    </label>
                    <label>
                      Номер разрешения
                      <input name="evidence" defaultValue={edit?.evidence} />
                    </label>
                    <label>
                      Состояние
                      <select name="status" defaultValue={edit?.status}>
                        {options(["draft", "published", "withdrawn"])}
                      </select>
                    </label>
                    <label>
                      <input name="authorized" type="checkbox" /> Права проверены, текст обезличен
                    </label>
                  </>,
                  (v) => ({
                    ...v,
                    date: v.date + "T00:00:00.000Z",
                    review: edit?.id,
                    rank: Number(v.rank),
                    authorized: !!v.authorized,
                  }),
                )}
                {edit && <button onClick={() => select(undefined)}>Отмена</button>}
              </article>
              {d.reviews.map((r) => (
                <article key={r.id}>
                  <p>
                    {r.text} · {labels[r.status]}
                  </p>
                  <button
                    onClick={() => {
                      select(r);
                      window.scrollTo(0, 0);
                    }}
                  >
                    Изменить
                  </button>{" "}
                  <button
                    onClick={() =>
                      run("review", { ...r, review: r.id, status: "withdrawn", authorized: false })
                    }
                  >
                    Снять
                  </button>
                </article>
              ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
