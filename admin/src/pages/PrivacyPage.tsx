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
type Invitation = Totals & { code:string; ticket?:string; invitationPending:boolean; clientId:number };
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
  clients: (Item & { phone: string; createdAt: string })[];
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
  otherProfiles: "Совпадения телефона",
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
  Object.entries(data).map(([k, v]) => (
    <span key={k}>
      {labels[k] || k} · {typeof v === "boolean" ? (v ? "да" : "нет") : String(v)}　
    </span>
  ));
export function PrivacyPage() {
  const [tab, setTab] = useState(0),
    [data, set] = useState<Data>(),
    [msg, say] = useState(""),
    [busy, lock] = useState(false);
  const [client, setClient] = useState(""),
    [phone, setPhone] = useState(""),
    [channel, setChannel] = useState(""),
    [status, setStatus] = useState("");
  const [preview, show] = useState<Record<string, unknown>>(),
    [edit, select] = useState<Review>();
  const clientId = Number(client);
  const [invitation,setInvitation]=useState<Invitation>();
  useEffect(()=>{
    if(!invitation)return;
    const timeout=setTimeout(()=>setInvitation(undefined),120000);
    return ()=>clearTimeout(timeout);
  },[invitation]);
  function issue(action:string){
    const confirmText=action==="revoke"?"Отозвать доступ карточки и разовый ключ?":
    "Проверены личность, принадлежность номера, всех бонусов по нему и выбранного диалога? Доступ к коду и суммарным бонусам получит этот клиент. Если номер общий или передан другому человеку, отмените действие.";
    if(confirm("Карточка №"+clientId+". "+confirmText))void run("code",{clientId,verified:true,action});
  }
  async function run(action = "overview", body: object = {}) {
    if (busy) return;
    setInvitation(undefined);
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
        if (action === "code") {
          if(r.revoked)say("Доступ карточки отозван");
          else if(!r.code)say("Нужна подтверждённая запись или визит");
          else setInvitation({...r,clientId} as Invitation);
          return;
        }
        say("Сохранено");
        select(undefined);
      }
      set(
        await api.post<Data>("/admin/privacy/overview", {
          clientId: clientId || undefined,
          phone: phone || undefined,
          status: status || undefined,
          channel: channel || undefined,
          ...(action === "overview" ? body : {}),
        }),
      );
    } catch {
      say("Не выполнено. Проверьте ввод, права и связанные записи. Повторите просмотр.");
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
        value={client}
        onChange={(e) => {
          setInvitation(undefined);setClient(e.target.value);
          show(undefined);
          say("");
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
          void run(action, build(values));
        }}
      >
        {fields}
        <button disabled={busy}>{button}</button>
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
            aria-pressed={i === tab}
            onClick={() => {
              setInvitation(undefined);setTab(i);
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
                  Точный телефон
                  <input
                    autoComplete="off"
                    placeholder="+7…"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </label>
                <button disabled={busy}>Найти</button>
              </form>
              <p>Показаны последние 50 результатов. Сверяйте ID до действия. Время московское.</p>
              <div className="pd-tabs">
                {d.clients.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => {
                      setClient(String(c.id));
                      setPhone("");
                      void run("overview", { clientId: c.id, phone: undefined });
                    }}
                  >
                    №{c.id} · {c.phone} · {dt(c.createdAt)}
                  </button>
                ))}
              </div>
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
                <div className="pd-tabs">
                  <button disabled={!clientId||busy} onClick={()=>issue("show")}>Получить код</button>
                  <button disabled={!clientId||busy} onClick={()=>issue("ticket")}>Выдать ключ для сайта</button>
                  <button disabled={!clientId||busy} onClick={()=>issue("revoke")}>Отозвать доступ</button>
                </div>
                {invitation&&invitation.clientId===clientId&&<div className="pd-invite">
                  <b>Карточка №{clientId} · {invitation.code}</b>
                  {invitation.invitationPending&&<p>Принято приглашение на первый визит. Проверьте ограничения курса.</p>}
                  <p>Доступно {invitation.available} · ждут визита {invitation.pending} · начислено {invitation.granted} · использовано {invitation.used}</p>
                  <button onClick={async()=>{try{await navigator.clipboard.writeText("Приглашаю в студию массажа «Ла Ви»! Скидка 15% на первый визит по условиям программы. https://lavie-massage.ru/#invite="+invitation.code);say("Приглашение скопировано");}catch{say("Скопируйте код вручную");}}}>Копировать приглашение</button>
                  {invitation.ticket&&<p>Ключ на 10 минут, только для клиента<br/><strong>{invitation.ticket}</strong></p>}
                  <button onClick={()=>setInvitation(undefined)}>Скрыть</button>
                </div>}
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
                  Выберите ID выше. Укажите срок по виду обращения и рабочему календарю. Не вводите диагнозы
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
                  Ежедневно только подсчёт. Прямые поля вручную · {d.manualMode ? "разрешено" : "выключено"}
                </p>
                {counts(d.expired)}
                <p>
                  Необратимая операция затрагивает прямые идентификаторы одной карточки. История, журналы и
                  копии остаются для отдельной проверки.
                </p>
                <button disabled={busy || !clientId} onClick={() => run("preview", { clientId })}>
                  Проверить связи
                </button>
                {preview && <p>{counts(preview)}</p>}
                {d.manualMode &&
                  preview &&
                  !preview.blocked &&
                  form(
                    "redact",
                    <>
                      <label>
                        № запроса удаления
                        <input type="number" required name="request" />
                      </label>
                      <label>
                        <input type="checkbox" required /> Личность проверена
                      </label>
                      <label>
                        <input type="checkbox" required /> Нет обязательств, претензий и оснований хранения
                      </label>
                      <label>
                        Введите СНЯТЬ {clientId}
                        <input required name="confirm" />
                      </label>
                    </>,
                    (v) => ({
                      clientId,
                      verified: true,
                      noHold: true,
                      confirm: v.confirm,
                      request: Number(v.request),
                    }),
                    "Снять прямые идентификаторы",
                  )}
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
