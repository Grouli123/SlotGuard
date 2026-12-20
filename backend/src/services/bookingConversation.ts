import {safeError} from "../lib/processSafety";
import { randomUUID } from "node:crypto";
import { ApiClientError, createApiClient } from "../lib/internalApiClient";
import { config } from "../config";
import { formatPhone, isRussianPhone, normalizePhone } from "../lib/phone";
import {
  ABONEMENTS,
  ABOUT,
  BOOKING_INTRO,
  BOOKING_MESSAGES,
  BRAND,
  COMPOSITION,
  CONTACTS,
  FAQ,
  FEATURED,
  GOALS,
  HERO,
  PROMOS,
  REFERRER_FIELD_HINT,
} from "../content/siteContent";

/**
 * Вся информация в боте — та же, что на сайте: тексты и раскладка каталога берутся из
 * content/siteContent.ts (сайт получает их через /api/catalog-layout), услуги и цены — из API.
 */

interface CourseOption {
  sessions: number;
  discountPercent: number;
  price: number;
  validityMonths: number;
}

interface Service {
  id: number;
  name: string;
  description: string | null;
  durationMinutes: number;
  price: string;
  category: "manual" | "apparatus";
  kind: "single" | "complex";
  courses?: CourseOption[];
  bookable?: boolean;
  featuredOrder?: number | null;
}

interface Slot {
  startAt: string;
}

interface Booking {
  id: number;
  status: string;
  courseSessions?: number;
  coursePrice?: string | null;
  referral?: { message: string } | null;
}

interface BookingWithDetails {
  id: number;
  status: "free" | "pending_confirmation" | "confirmed" | "blocked_manual" | "cancelled";
  service: { name: string };
  startAt: string;
}

/** Действующий курс клиента — из GET /courses/mine. */
interface ClientCourse {
  sessionsTotal: number;
  sessionsUsed: number;
  sessionsLeft: number;
  validUntil: string;
  service: { name: string };
}

/** Кнопки постоянного меню — разделы сайта + записи клиента. Общие для Telegram, VK и MAX. */
export const MENU = {
  friends:"🎁 Приведи друга",
  privacy:"🔐 Мои данные",
  book: "📅 Записаться",
  prices: "💆 Услуги и цены",
  promos: "🎁 Скидки и абонементы",
  about: "👤 О мастере",
  faq: "❓ Вопросы",
  contacts: "📍 Контакты",
  active: "🗓 Активные записи",
  history: "🕘 История записей",
} as const;
export type MenuKey = keyof typeof MENU;

/** Раскладка постоянного меню по рядам (ключи MENU). */
export const MENU_ROWS: MenuKey[][] = [
  ["book","friends"],
  ["prices", "promos"],
  ["about", "faq"],
  ["contacts","privacy"],
  ["active", "history"],
];

/** Какой пункт меню означает этот текст (кнопка или набранное вручную слово). */
export function menuKeyFromText(text: string): MenuKey | null {
  const t = text.trim().toLowerCase();
  for (const key of Object.keys(MENU) as MenuKey[]) {
    if (MENU[key].toLowerCase() === t) return key;
  }
  const words: Record<string, MenuKey> = {
    "приведи друга": "friends",
    записаться: "book",
    начать: "book",
    start: "book",
    "/start": "book",
    услуги: "prices",
    цены: "prices",
    прайс: "prices",
    скидки: "promos",
    акции: "promos",
    абонементы: "promos",
    "о мастере": "about",
    вопросы: "faq",
    контакты: "contacts",
    адрес: "contacts",
    "активные записи": "active",
    активные: "active",
    "история записей": "history",
    история: "history",
  };
  return words[t] ?? null;
}

type Step =
  | "idle"
  | "choose_group"
  | "choose_item"
  | "view_item"
  | "choose_course"
  | "choose_date"
  | "choose_slot"
  | "consent"
  | "enter_name"
  | "enter_phone"
  | "enter_referrer"
  | "confirm";

interface Session {
  step: Step;
  /** Ключ группы каталога: "popular", ключ из GOALS или "other". */
  group?: string;
  serviceId?: number;
  serviceName?: string;
  /** Абонемент с сайта: услуга и курс уже выбраны — после даты сразу к времени. */
  presetService?: boolean;
  courseSessions?: number;
  coursePrice?: number;
  courseMonths?: number;
  /** Сдвиг окна дат от сегодня (в днях), кратен DAYS_PER_PAGE. */
  dateOffset?: number;
  date?: string;
  /** Страница списка времени (листается только в VK). */
  slotPage?: number;
  slot?: Slot;
  submissionId?: string;
  /** Клиент дал согласие на обработку персональных данных (152-ФЗ) — до ввода имени и телефона. */
  consentGiven?: boolean;
  name?: string;
  phone?: string;
  referralCode?: string;
  lastBookingId?: number;
  lastBookingPhone?: string;
}

export interface Option {
  label: string;
  value: string;
}

export interface ConversationReply {
  text: string;
  options?: Option[];
  /** Сколько кнопок в ряд предлагается отрисовать адаптеру канала (если не задан явный rows). */
  columns?: number;
  /** Явная раскладка клавиатуры по рядам. Приоритетнее options/columns. */
  rows?: Option[][];
  requestContact?: boolean;
  removeKeyboard?: boolean;
  /** Восстановить постоянную клавиатуру канала (после того как её временно заменил requestContact). */
  persistentKeyboard?: boolean;
  /** Подсказка адаптеру: обновить предыдущее сообщение вместо отправки нового. */
  edit?: boolean;
  /** Подсказка адаптеру: удалить предыдущее сообщение и отправить это как новое (не editMessageText). */
  replace?: boolean;
}

const WEEKDAYS_SHORT = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const DAYS_PER_PAGE = 7;
/** VK: 6 вариантов времени + «Раньше/Позже» + «Другая дата» = не больше 10 кнопок. */
const VK_SLOTS_PER_PAGE = 6;
const SKIP_WORDS = ["-", "нет", "no", "skip", "пропустить"];

const STATUS_LABELS: Record<string, string> = {
  pending_confirmation: "ожидает подтверждения",
  confirmed: "подтверждена",
  cancelled: "отменена",
};

/** Дата в формате YYYY-MM-DD по локальному времени — не использовать toISOString() для этого
 * (он конвертирует в UTC и может сместить дату на день в зависимости от часового пояса). */
function formatLocalDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function dateLabel(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00`);
  return `${d.getDate().toString().padStart(2, "0")}.${(d.getMonth() + 1)
    .toString()
    .padStart(2, "0")} (${WEEKDAYS_SHORT[d.getDay()]})`;
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

/** «1 400 ₽» — как на сайте. */
function rub(n: number | string): string {
  return `${Math.round(Number(n)).toLocaleString("ru-RU")} ₽`;
}

function sessionsWord(n: number): string {
  return n === 1 ? "сеанс" : n < 5 ? "сеанса" : "сеансов";
}

/** Название без «ёлочек» — так услуги подписаны в прайсе на сайте. */
function plainName(name: string): string {
  return name.replace(/[«»]/g, "");
}

function formatBookingLine(b: BookingWithDetails): string {
  const d = new Date(b.startAt);
  const dateStr = formatLocalDate(d);
  return `№${b.id} — ${b.service.name}, ${dateLabel(dateStr)} ${timeLabel(b.startAt)} — ${STATUS_LABELS[b.status] ?? b.status}`;
}

/** «🎟 Массаж спины: осталось 8 из 10 сеансов, до 20.01.2027» */
function formatCourseLine(c: ClientCourse): string {
  const until = new Date(c.validUntil).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });
  return `🎟 ${plainName(c.service.name)}: осталось ${c.sessionsLeft} из ${c.sessionsTotal} сеансов, до ${until}`;
}

/** Строка прайса: как строка списка на сайте — название, состав комплекса, длительность, цена. */
function priceLine(s: Service): string {
  const composition = COMPOSITION[s.name];
  return (
    `• ${plainName(s.name)} — ${rub(s.price)}\n` +
    `   ${composition ? `Комплекс: ${composition} · ` : ""}${s.durationMinutes} мин`
  );
}

/**
 * Диалоговый сценарий записи и справочные разделы, общие для всех клиентских мессенджер-каналов
 * (Telegram/VK/MAX). Канал-специфичные боты лишь парсят входящие сообщения и рендерят
 * ConversationReply в свой формат клавиатуры. Шаги с edit:true адаптер показывает правкой
 * предыдущего сообщения, а не новым (см. clientBot.ts).
 */
export class BookingConversation {
  private session: Session = { step: "idle" };
  private api: ReturnType<typeof createApiClient>;

  constructor(private channel: string, private externalId: string) {
    this.api = createApiClient(channel);
  }

  /** Поле, в которое нужно записать externalId при создании брони — зависит от канала. */
  private externalIdField(): Record<string, string> {
    if (this.channel === "telegram") return { telegram_id: this.externalId };
    if (this.channel === "vk") return { vk_id: this.externalId };
    if (this.channel === "max") return { max_id: this.externalId };
    return {};
  }

  get step(): Step {
    return this.session.step;
  }

  private async services(): Promise<Service[]> {
    const all = await this.api.get<Service[]>("/services");
    return all.filter((s) => s.bookable !== false);
  }

  // ---------- Справочные разделы (как на сайте) ----------

  /** Приветствие — первый экран сайта. */
  async intro(): Promise<ConversationReply[]> {
    let from = "";
    try {
      const prices = (await this.services()).filter((s) => s.kind === "single").map((s) => Number(s.price));
      if (prices.length) from = `💰 Массаж от ${rub(Math.min(...prices))} · запись онлайн\n`;
    } catch {
      // приветствие показываем и без цены, если API недоступно
    }
    return [
      {
        text:
          `💆 ${BRAND}\n\n` +
          `${HERO.title}\n\n` +
          `${HERO.text}\n\n` +
          `📍 ${HERO.address}\n` +
          `🕙 ${HERO.hours}\n` +
          from +
          `\nНажмите «${MENU.book}», чтобы выбрать услугу и время, или откройте нужный раздел меню.`,
        persistentKeyboard: true,
      },
    ];
  }

  /** Один из справочных разделов меню. */
  async menuSection(key: MenuKey): Promise<ConversationReply[]> {
    if (key === "friends") return [{text:"Приведи друга · Ла Ви\nДругу — 15% вместо 10% на первый визит. Вам — 15% после его посещения.\nНажмите «Пригласить друга» и перешлите ему ответ.",columns:1,
      options:[{label:"🎁 Пригласить друга",value:"invite:share"},
      {label:"Мои бонусы",value:"invite:bonuses"},
      {label:"Условия программы",value:"invite:rules"},{label:"Записаться на массаж",value:"menu:book"}]}];
    if (key === "privacy") return [{text:"Напоминания и данные этого диалога. Отзыв согласия — через мастера. Не присылайте диагнозы. https://lavie-massage.ru/privacy.html",
      options:[{label:"Отключить напоминания",value:"privacy:off"},
        {label:"Разрешить напоминания",value:"privacy:on"},{label:"Запросить удаление",value:"privacy:delete"}],columns:1}];
    if (key === "book") return this.start();
    if (key === "active") return this.activeBookings();
    if (key === "history") return this.history();
    if (key === "prices") return this.pricesSection();
    if (key === "promos") return this.promosSection();
    if (key === "about") return [{ text: this.aboutText() }];
    if (key === "faq") return [{ text: this.faqText() }];
    return [{ text: this.contactsText() }];
  }

  /** «Услуги и цены» — популярные программы и прайс по группам, как в разделе «Услуги» на сайте. */
  private async pricesSection(): Promise<ConversationReply[]> {
    const services = await this.services();
    const byName = (name: string) => services.find((s) => s.name === name);
    const parts: string[] = [];

    const popular = FEATURED.map((f) => ({ f, s: byName(f.name) })).filter((x) => x.s);
    if (popular.length) {
      parts.push(
        "⭐ Популярные процедуры\n" +
          popular.map(({ f, s }) => `• ${plainName(s!.name)} — ${rub(s!.price)} · ${s!.durationMinutes} мин\n   ${f.hook}`).join("\n")
      );
    }

    const featuredNames = FEATURED.map((f) => f.name);
    const rest = services.filter((s) => !featuredNames.includes(s.name));
    for (const goal of GOALS) {
      const items = goal.names.map(byName).filter((s): s is Service => !!s && rest.includes(s));
      if (items.length) parts.push(`${goal.title}\n` + items.map(priceLine).join("\n"));
    }
    const grouped = GOALS.flatMap((g) => g.names);
    const other = rest.filter((s) => !grouped.includes(s.name));
    if (other.length) parts.push("Другое\n" + other.map(priceLine).join("\n"));

    return [
      {
        text: `💆 Услуги и цены\n\n${parts.join("\n\n")}\n\nПодробное описание каждой услуги — при записи.`,
        options: [{ label: MENU.book, value: "menu:book" }],
        columns: 1,
      },
    ];
  }

  /** «Скидки и абонементы» — карточки акций и фирменные абонементы с сайта. */
  private async promosSection(): Promise<ConversationReply[]> {
    const cards = PROMOS.cards.map((c) => `• ${c.title}\n${c.text}`).join("\n\n");
    const services = await this.services();
    const abonements = ABONEMENTS.map((a) => {
      const svc = services.find((s) => s.name === a.service);
      const course = svc?.courses?.find((c) => c.sessions === 10);
      return svc && course ? { a, svc, course } : null;
    }).filter((x): x is NonNullable<typeof x> => !!x);

    const abonText = abonements
      .map(
        ({ a, svc, course }) =>
          `• ${a.title} — ${rub(course.price)} вместо ${rub(Number(svc.price) * 10)}\n` +
          `   10 сеансов ${a.unit} · ${rub(course.price / 10)} за визит\n` +
          `   ${a.text}`
      )
      .join("\n");

    return [
      {
        text:
          `🎁 ${PROMOS.title}\n\n${cards}\n\n${PROMOS.note}\n\n` +
          `🎟 ${PROMOS.subscriptionsTitle}\n${PROMOS.subscriptionsText}\n\n${abonText}`,
        rows: abonements.map(({ a, svc }) => [{ label: `Купить курс ${a.title}`, value: `abon:${svc.id}` }]),
      },
    ];
  }

  private aboutText(): string {
    return (
      `👤 ${ABOUT.title}\n\n${ABOUT.paragraphs.join("\n\n")}\n\n` +
      "Почему стоит выбрать этот кабинет:\n" +
      ABOUT.benefits.map((b) => `• ${b.title} — ${b.text}`).join("\n")
    );
  }

  private faqText(): string {
    return "❓ Часто спрашивают\n\n" + FAQ.map((f) => `${f.q}\n${f.a}`).join("\n\n");
  }

  private contactsText(): string {
    return (
      "📍 Контакты\n\n" +
      `Адрес: ${CONTACTS.address}\n` +
      `Телефон: ${CONTACTS.phone}\n` +
      `Часы работы: ${CONTACTS.hours}\n` +
      `Почта: ${CONTACTS.email}\n\n` +
      `Построить маршрут: ${CONTACTS.routeUrl}`
    );
  }

  // ---------- Запись ----------

  /** Сначала дата (весь день просто открыт или закрыт), затем услуга, количество сеансов и время. */
  async start(): Promise<ConversationReply[]> {
    this.session = { step: "choose_date" };
    return [{ text: `📅 Онлайн-запись\n${BOOKING_INTRO}` }, ...(await this.buildDateStripReply(0, false))];
  }

  /** «Купить курс» у абонемента: услуга и курс на 10 сеансов уже выбраны, дальше — дата и время. */
  async buyAbonement(raw: string): Promise<ConversationReply[]> {
    const serviceId = Number(raw.replace(/^abon:/, ""));
    const service = (await this.services()).find((s) => s.id === serviceId);
    const course = service?.courses?.find((c) => c.sessions === 10);
    if (!service || !course) return [{ text: "Этот абонемент сейчас недоступен. Посмотрите «Скидки и абонементы» ещё раз." }];
    this.session = {
      step: "choose_date",
      presetService: true,
      serviceId: service.id,
      serviceName: service.name,
      courseSessions: 10,
      coursePrice: course.price,
      courseMonths: course.validityMonths,
    };
    return [
      { text: `🎟 Курс 10 сеансов: ${plainName(service.name)} — ${rub(course.price)}\n${BOOKING_MESSAGES.courseNote(9, course.validityMonths)}` },
      ...(await this.buildDateStripReply(0, false)),
    ];
  }

  /** Дата выбрана — каталог: популярные и группы по задаче, как на сайте. */
  private async beginCatalog(edit: boolean): Promise<ConversationReply[]> {
    const services = await this.services();
    if (!services.length) {
      return [{ text: "Сейчас нет доступных услуг для записи. Попробуйте позже.", edit }];
    }
    this.session.step = "choose_group";
    return [this.groupChooserReply(services, edit)];
  }

  private groupsWithItems(services: Service[]): { key: string; title: string; items: Service[] }[] {
    const byName = (name: string) => services.find((s) => s.name === name);
    const featuredNames = FEATURED.map((f) => f.name);
    const groups: { key: string; title: string; items: Service[] }[] = [
      { key: "popular", title: "⭐ Популярные", items: FEATURED.map((f) => byName(f.name)).filter((s): s is Service => !!s) },
    ];
    for (const g of GOALS) {
      groups.push({
        key: g.key,
        title: g.title,
        items: g.key === "back"
          ? [...new Set(["Массаж спины", ...g.names])].map(byName).filter((s): s is Service => !!s)
          : g.names.map(byName).filter((s): s is Service => !!s && !featuredNames.includes(s.name)),
      });
    }
    const grouped = [...featuredNames, ...GOALS.flatMap((g) => g.names)];
    groups.push({ key: "other", title: "Другое", items: services.filter((s) => !grouped.includes(s.name)) });
    return groups.filter((g) => g.items.length);
  }

  private groupChooserReply(services: Service[], edit: boolean): ConversationReply {
    const groups = this.groupsWithItems(services);
    const buttons = groups.map((g) => ({ label: g.title, value: `grp:${g.key}` }));
    const rows: Option[][] = [];
    for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    rows.push([{ label: "◀ Назад к датам", value: "nav:dates" }]);
    return { text: `${dateLabel(this.session.date!)} — какая услуга вас интересует?`, rows, edit };
  }

  /** Выбрана группа каталога — список услуг группы с ценами (кнопки — названия). */
  async selectGroup(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^grp:/, "");
    if (!this.session.date) return this.start();
    this.session.group = value;
    this.session.step = "choose_item";
    return [await this.itemListReply(true)];
  }

  /** Старые кнопки «ручной/аппаратный» и «услуги/комплексы» из прежних версий бота. */
  async selectCategory(): Promise<ConversationReply[]> {
    if (!this.session.date) return this.start();
    return this.beginCatalog(true);
  }

  async selectKind(): Promise<ConversationReply[]> {
    return this.selectCategory();
  }

  private async itemListReply(edit: boolean): Promise<ConversationReply> {
    const services = await this.services();
    const group = this.groupsWithItems(services).find((g) => g.key === this.session.group);
    if (!group) return this.groupChooserReply(services, edit);

    const buttons = group.items.map((s) => ({ label: plainName(s.name), value: `item:${s.id}` }));
    const rows: Option[][] = [];
    for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    rows.push([{ label: "◀ Назад", value: "item:back" }]);

    return {
      text: `${group.title}\n\n${group.items.map(priceLine).join("\n")}\n\nВыберите услугу, чтобы прочитать подробности:`,
      rows,
      edit,
    };
  }

  /** Карточка услуги — как окно «Подробнее» на сайте: название, цена, длительность, описание. */
  async selectItem(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^item:/, "");
    if (value === "back") {
      this.session.step = "choose_group";
      return [this.groupChooserReply(await this.services(), true)];
    }

    const serviceId = Number(value);
    const service = (await this.services()).find((s) => s.id === serviceId);
    if (!service) {
      this.session.step = "choose_item";
      return [{ text: "Эта позиция больше недоступна, вот актуальный список:", edit: true }, await this.itemListReply(false)];
    }

    this.session.serviceId = service.id;
    this.session.serviceName = service.name;
    this.session.step = "view_item";

    const composition = COMPOSITION[service.name];
    return [
      {
        text:
          `${service.name}\n` +
          (composition ? `Комплекс: ${composition}\n` : "") +
          `${rub(service.price)} · ${service.durationMinutes} мин\n\n` +
          (service.description ?? "Индивидуальная программа под ваш запрос."),
        rows: [
          [{ label: "✅ Записаться", value: "view:book" }],
          [{ label: "◀ К списку", value: "view:back" }],
        ],
        edit: true,
      },
    ];
  }

  /** Карточка → выбор количества сеансов (как в форме на сайте) или назад к списку. */
  async viewItem(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^view:/, "");
    if (value === "back") {
      this.session.step = "choose_item";
      return [await this.itemListReply(true)];
    }
    const service = (await this.services()).find((s) => s.id === this.session.serviceId);
    if (!service) return this.beginCatalog(true);

    this.session.step = "choose_course";
    const options = [{ sessions: 1, price: Number(service.price), discountPercent: 0 } as CourseOption].concat(service.courses ?? []);
    // Подробности — в тексте, на кнопках коротко: VK не принимает подписи длиннее 40 символов
    const lines = options.map(
      (o) =>
        `• ${o.sessions} ${sessionsWord(o.sessions)} — ${rub(o.price)}` +
        (o.discountPercent ? ` (−${o.discountPercent}% · ${rub(o.price / o.sessions)} за сеанс)` : " (разовый визит)")
    );
    return [
      {
        text: `${plainName(service.name)}\nСколько сеансов?\n\n${lines.join("\n")}`,
        rows: [
          ...options.map((o) => [
            {
              label: `${o.sessions} ${sessionsWord(o.sessions)} — ${rub(o.price)}` + (o.discountPercent ? ` (−${o.discountPercent}%)` : ""),
              value: `course:${o.sessions}`,
            },
          ]),
          [{ label: "◀ Назад", value: "course:back" }],
        ],
        edit: true,
      },
    ];
  }

  /** Выбрано количество сеансов — показываем свободное время на выбранную дату. */
  async selectCourse(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^course:/, "");
    if (value === "back") return this.selectItem(`item:${this.session.serviceId}`);

    const sessions = Number(value);
    const service = (await this.services()).find((s) => s.id === this.session.serviceId);
    const course = service?.courses?.find((c) => c.sessions === sessions);
    this.session.courseSessions = course ? sessions : 1;
    this.session.coursePrice = course?.price;
    this.session.courseMonths = course?.validityMonths;

    this.session.step = "choose_slot";
    const replies: ConversationReply[] = [];
    if (course) {
      replies.push({ text: `🎟 ${BOOKING_MESSAGES.courseNote(sessions - 1, course.validityMonths)}`, edit: true });
      replies.push(await this.buildSlotListReply(false));
    } else {
      replies.push(await this.buildSlotListReply(true));
    }
    return replies;
  }

  /** Лента дат: показывает только дни, где вообще есть открытые окна. */
  private async buildDateStripReply(offset: number, edit: boolean): Promise<ConversationReply[]> {
    this.session.dateOffset = offset;

    const today = new Date();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + DAYS_PER_PAGE);

    const availability = await this.api.get<Record<string, boolean>>(
      `/availability-days?from=${formatLocalDate(from)}&to=${formatLocalDate(to)}`
    );

    const dayButtons: Option[] = [];
    for (let i = 0; i < DAYS_PER_PAGE; i++) {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
      const dateStr = formatLocalDate(d);
      if (!availability[dateStr]) continue;
      dayButtons.push({ label: `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()}`, value: dateStr });
    }

    const rows: Option[][] = [];
    for (let i = 0; i < dayButtons.length; i += 4) rows.push(dayButtons.slice(i, i + 4));

    const navRow: Option[] = [];
    if (offset > 0) navRow.push({ label: "◀ Назад", value: `page:${offset - DAYS_PER_PAGE}` });
    navRow.push({ label: "Вперёд ▶", value: `page:${offset + DAYS_PER_PAGE}` });
    rows.push(navRow);

    const text = dayButtons.length
      ? "На какой день хотите записаться?"
      : "На эту неделю свободных дат нет — посмотрите следующую:";

    return [{ text, rows, edit }];
  }

  async selectDate(value: string): Promise<ConversationReply[]> {
    if (value === "noop") return [];

    if (value.startsWith("page:")) {
      return this.buildDateStripReply(Number(value.slice(5)), true);
    }

    this.session.date = value;
    this.session.slotPage = 0;
    // Абонемент: услуга и курс уже выбраны — сразу свободное время
    if (this.session.presetService && this.session.serviceId) {
      this.session.step = "choose_slot";
      return [await this.buildSlotListReply(true)];
    }
    return this.beginCatalog(true);
  }

  /** Свободное время на выбранную дату под услугу (буферы и «не раньше чем через час» — на бэкенде). */
  private async buildSlotListReply(edit: boolean): Promise<ConversationReply> {
    const slots = await this.api.get<Slot[]>(`/slots?date=${this.session.date}&service_id=${this.session.serviceId}`);
    if (!slots.length) {
      return {
        text: "На эту дату свободного времени нет. Выберите другую дату или услугу.",
        rows: [
          [{ label: "◀ Другая дата", value: "back:date" }],
          ...(this.session.presetService ? [] : [[{ label: "◀ К услугам", value: "back" }]]),
        ],
        edit,
      };
    }

    // Inline-клавиатура VK принимает не больше 10 кнопок — там время листается страницами
    const perPage = this.channel === "vk" ? VK_SLOTS_PER_PAGE : slots.length;
    const pages = Math.max(1, Math.ceil(slots.length / perPage));
    const page = Math.min(Math.max(this.session.slotPage ?? 0, 0), pages - 1);
    this.session.slotPage = page;

    const timeOptions = slots
      .slice(page * perPage, (page + 1) * perPage)
      .map((s) => ({ label: timeLabel(s.startAt), value: s.startAt }));
    const timeRows: Option[][] = [];
    for (let i = 0; i < timeOptions.length; i += 3) timeRows.push(timeOptions.slice(i, i + 3));
    if (pages > 1) {
      const nav: Option[] = [];
      if (page > 0) nav.push({ label: "◀ Раньше", value: `slotpage:${page - 1}` });
      if (page < pages - 1) nav.push({ label: "Позже ▶", value: `slotpage:${page + 1}` });
      timeRows.push(nav);
    }
    timeRows.push([{ label: "◀ Другая дата", value: "back:date" }]);

    return { text: `Свободное время на ${dateLabel(this.session.date!)}:`, rows: timeRows, edit };
  }

  /** Листание времени (только VK — см. buildSlotListReply). */
  async selectSlotPage(raw: string): Promise<ConversationReply[]> {
    this.session.slotPage = Number(raw.replace(/^slotpage:/, "")) || 0;
    this.session.step = "choose_slot";
    return [await this.buildSlotListReply(true)];
  }

  async selectSlot(value: string): Promise<ConversationReply[]> {
    if (value === "back:date") {
      this.session.step = "choose_date";
      return this.buildDateStripReply(this.session.dateOffset ?? 0, true);
    }
    if (value === "back") {
      this.session.step = "choose_item";
      return [await this.itemListReply(true)];
    }

    const slots = await this.api.get<Slot[]>(`/slots?date=${this.session.date}&service_id=${this.session.serviceId}`);
    const slot = slots.find((s) => s.startAt === value);
    if (!slot) {
      return [{ text: BOOKING_MESSAGES.slotTaken }, await this.buildSlotListReply(false)];
    }

    this.session.slot = slot;
    this.session.submissionId = randomUUID();
    this.session.step = "consent";
    return [this.consentReply()];
  }

  /**
   * Согласие на обработку персональных данных — отдельным шагом до сбора имени и телефона
   * (152-ФЗ: согласие оформляется отдельно от других документов, конкретно и информированно).
   */
  private consentReply(): ConversationReply {
    const site = config.sitePublicUrl || "https://lavie-massage.ru";
    const links = site
      ? `Текст согласия: ${site}/consent.html\nПолитика обработки персональных данных: ${site}/privacy.html\n\n`
      : "Тексты Согласия и Политики обработки персональных данных размещены на нашем сайте.\n\n";
    return {
      text:
        "Запись 18+. Не отправляйте медицинские сведения. Имя и телефон нужны для заявки и связи. Код приглашения необязателен. Правила: https://lavie-massage.ru/rules.html\n\n" +
        links +
        "Нажимая «Даю согласие», вы даёте согласие на обработку персональных данных на условиях, указанных в Согласии.",
      options: [
        { label: "✅ Даю согласие", value: "consent:yes" },
        { label: "❌ Не согласен(на)", value: "consent:no" },
      ],
      columns: 1,
      replace: true,
    };
  }

  async giveConsent(value: string): Promise<ConversationReply[]> {
    if (this.session.step !== "consent") {
      return [{ text: `Нажмите «${MENU.book}», чтобы начать запись.` }];
    }
    if (value !== "consent:yes") {
      this.session = { step: "idle" };
      return [
        {
          text: `Без согласия на обработку персональных данных мы не можем оформить запись онлайн. Вы можете записаться по телефону ${CONTACTS.phone}.`,
          edit: true,
        },
        this.restoreKeyboardReply(),
      ];
    }
    this.session.consentGiven = true;
    this.session.step = "enter_name";
    return [{ text: "Спасибо! Как к вам обращаться? Напишите имя.", edit: true }];
  }

  async provideName(name: string): Promise<ConversationReply[]> {
    const trimmed = name.trim();
    if (!trimmed) return [{ text: "Имя не может быть пустым. Попробуйте ещё раз." }];

    this.session.name = trimmed.slice(0, 100);
    this.session.step = "enter_phone";
    return [{ text: "Укажите номер телефона для подтверждения записи: +7 и 10 цифр.", requestContact: true }];
  }

  async providePhone(phone: string): Promise<ConversationReply[]> {
    // Как на сайте: только российский номер, «8…» и «+7…» — одно и то же
    if (!isRussianPhone(phone)) return [{ text: BOOKING_MESSAGES.phoneIncomplete }];

    this.session.phone = normalizePhone(phone);
    this.session.step = "enter_referrer";
    return [
      {
        text: `👯 Вас пригласил друг? Введите код приглашения (необязательно) или «-», чтобы пропустить.\n${REFERRER_FIELD_HINT}`,
      },
    ];
  }

  /** Необязательный шаг «Приведи друга» — код приглашения или «-» для пропуска. */
  async provideReferralCode(text: string): Promise<ConversationReply[]> {
    const trimmed = text.trim();
    if (!SKIP_WORDS.includes(trimmed.toLowerCase())) {
      if (!/^LAVI-[A-F0-9]{16}$/i.test(trimmed)) {
        return [{ text: `${BOOKING_MESSAGES.referrerIncomplete} Чтобы пропустить, отправьте «-».` }];
      }

      this.session.referralCode = trimmed.toUpperCase();
    }

    this.session.step = "confirm";
    return [this.buildConfirmReply()];
  }

  private buildConfirmReply(): ConversationReply {
    const s = this.session;
    const course =
      s.courseSessions && s.courseSessions > 1
        ? `🎟 Курс: ${s.courseSessions} сеансов · ${rub(s.coursePrice ?? 0)} (это первый сеанс)\n`
        : "";
    return {
      text:
        `📝 Проверьте данные записи:\n\n` +
        `💆 Услуга: ${s.serviceName}\n` +
        course +
        `🕒 Время: ${dateLabel(s.date!)} ${timeLabel(s.slot!.startAt)}\n` +
        `👤 Имя: ${s.name}\n` +
        `📱 Телефон: ${formatPhone(s.phone!)}\n` +
        (s.referralCode ? `👯 Пригласил(а): ${s.referralCode}\n` : "") +
        `\nОплата на месте, без предоплаты. Подтверждаете?`,
      options: [
        { label: "✅ Подтвердить", value: "yes" },
        { label: "❌ Отмена", value: "no" },
      ],
      columns: 2,
    };
  }

  // Одноразовая клавиатура запроса телефона (см. requestContact в provideName) заменяет
  // собой постоянную клавиатуру канала — по завершении сценария её нужно вернуть отдельным
  // сообщением, т.к. редактирование существующего сообщения не меняет reply-клавиатуру.
  private restoreKeyboardReply(): ConversationReply {
    return { text: "Чем ещё могу помочь?", persistentKeyboard: true };
  }

  async confirm(yes: boolean): Promise<ConversationReply[]> {
    if (!yes) {
      this.session = { step: "idle" };
      return [
        { text: `Запись отменена. Нажмите «${MENU.book}», чтобы начать заново.`, edit: true },
        this.restoreKeyboardReply(),
      ];
    }

    const s = this.session;
    try {
      const booking = await this.api.post<Booking>("/bookings", {
        service_id: s.serviceId,
        start_at: s.slot!.startAt,
        client_name: s.name,
        client_phone: s.phone,
        consent_version:"consent-1",referral_code: s.referralCode,
        course_sessions: s.courseSessions && s.courseSessions > 1 ? s.courseSessions : undefined,
        policy_accepted: s.consentGiven === true,
        idempotency_key: (s.submissionId ??= randomUUID()),
        ...this.externalIdField(),
      });

      this.session = { step: "idle", lastBookingId: booking.id, lastBookingPhone: s.phone };

      // Тот же текст, что после записи на сайте
      const coursePart =
        booking.courseSessions && booking.courseSessions > 1
          ? ` Курс из ${booking.courseSessions} сеансов за ${rub(booking.coursePrice ?? 0)}, это первый сеанс.`
          : "";
      const referralPart = booking.referral ? ` ${booking.referral.message}` : "";
      return [
        {
          text:
            `✅ Заявка №${booking.id} принята!${coursePart} Мастер позвонит вам на ${formatPhone(s.phone!)}, ` +
            `чтобы подтвердить время.${referralPart}\n\n` +
            `Посмотреть её можно в «${MENU.active}».`,
          edit: true,
        },
        this.restoreKeyboardReply(),
      ];
    } catch (err) {
      if (err instanceof ApiClientError && (err.code === "SLOT_TAKEN" || err.code === "OUTSIDE_AVAILABILITY")) {
        this.session.step = "choose_slot";
        return [{ text: BOOKING_MESSAGES.slotTaken, edit: true }, await this.buildSlotListReply(false)];
      }
      if (err instanceof ApiClientError && err.code === "START_TOO_SOON") {
        // Пока клиент заполнял имя/телефон, время прошло или до него осталось меньше запаса.
        this.session.step = "choose_slot";
        return [
          { text: "Это время уже недоступно: до начала осталось слишком мало времени. Выберите другое:", edit: true },
          await this.buildSlotListReply(false),
        ];
      }
      if (err instanceof ApiClientError && err.code === "TOO_MANY_PENDING") {
        this.session = { step: "idle" };
        return [
          { text: `${BOOKING_MESSAGES.tooManyPending} Отменить заявку можно в «${MENU.active}».`, edit: true },
          this.restoreKeyboardReply(),
        ];
      }
      if (err instanceof ApiClientError && (err.code === "BLOCKED" || err.code === "TOO_MANY_BOOKINGS")) {
        this.session = { step: "idle" };
        return [{ text: err.message, edit: true }, this.restoreKeyboardReply()];
      }
      if (err instanceof ApiClientError && err.code === "INVALID_PHONE") {
        this.session.step = "enter_phone";
        return [{ text: err.message, edit: true }];
      }
      safeError("bookingConversation");
      this.session = { step: "idle" };
      return [{ text: BOOKING_MESSAGES.sendFailed, edit: true }, this.restoreKeyboardReply()];
    }
  }

  async cancelLast(): Promise<ConversationReply[]> {
    const { lastBookingId, lastBookingPhone } = this.session;
    if (!lastBookingId || !lastBookingPhone) {
      return [{ text: "Нет активной заявки для отмены, созданной в этой сессии бота." }];
    }
    try {
      await this.api.post(`/bookings/${lastBookingId}/cancel-mine`, { external_id: this.externalId });
      this.session.lastBookingId = undefined;
      this.session.lastBookingPhone = undefined;
      return [{ text: `Заявка №${lastBookingId} отменена.` }];
    } catch (err) {
      const message = "проверьте статус или свяжитесь с мастером";
      return [{ text: `Не удалось отменить заявку: ${message}` }];
    }
  }

  /** «История записей» — последние записи клиента, без действий. */
  async history(): Promise<ConversationReply[]> {
    const bookings = await this.api.post<BookingWithDetails[]>("/bookings/mine",{external_id:this.externalId});
    if (!bookings.length) return [{ text: "У вас пока нет записей." }];
    return [{ text: "Ваши последние записи:\n\n" + bookings.map(formatBookingLine).join("\n") }];
  }

  /**
   * «Активные записи» — ожидающие подтверждения и подтверждённые, с кнопкой отмены; в конце —
   * остаток сеансов по купленным курсам.
   */
  async activeBookings(): Promise<ConversationReply[]> {
    const [bookings,courses]=await Promise.all([
      this.api.post<BookingWithDetails[]>("/bookings/mine",{external_id:this.externalId,active_only:"true"}),
      this.api.post<ClientCourse[]>("/courses/mine",{external_id:this.externalId})
    ]);
    const coursesReply: ConversationReply[] = courses.length
      ? [{ text: "Ваши курсы:\n" + courses.map(formatCourseLine).join("\n") }]
      : [];
    if (!bookings.length) return [{ text: "У вас нет активных записей." }, ...coursesReply];

    const replies: ConversationReply[] = [{ text: "Ваши активные записи:" }];
    for (const b of bookings) {
      const reply: ConversationReply = { text: formatBookingLine(b) };
      if (b.status === "pending_confirmation") {
        reply.options = [{ label: "❌ Отменить эту запись", value: `cancelb:${b.id}` }];
        reply.columns = 1;
      }
      replies.push(reply);
    }
    return [...replies, ...coursesReply];
  }

  /** Отмена конкретной записи по кнопке из «Активные записи». */
  async cancelBooking(bookingId: number): Promise<ConversationReply[]> {
    try {
      await this.api.post(`/bookings/${bookingId}/cancel-mine`, { external_id: this.externalId });
      return [{ text: `Запись №${bookingId} отменена.`, edit: true }];
    } catch (err) {
      const message = "проверьте статус или свяжитесь с мастером";
      return [{ text: `Не удалось отменить запись: ${message}`, edit: true }];
    }
  }

  /**
   * Нажатие inline-кнопки. Маршрутизация по префиксу значения, а не по текущему шагу: старые
   * клавиатуры остаются нажимаемыми и после того, как диалог ушёл дальше (особенно в VK).
   */
  async handleButton(value: string): Promise<ConversationReply[]> {
    if (value === "menu:home") {
      const { lastBookingId, lastBookingPhone } = this.session;
      this.session = { step: "idle", lastBookingId, lastBookingPhone };
      return [{ text: "Главное меню · Ла Ви\nВыберите раздел", persistentKeyboard: true }];
    }
    // "back" is the actual catalogue key for back and neck treatments.
    if (value === "nav:dates") {
      this.session.step = "choose_date";
      return this.buildDateStripReply(this.session.dateOffset ?? 0, true);
    }
    if(value==="invite:rules")return [{text:"После подтверждения записи нажмите «Пригласить друга» в том же личном чате. Бонус 15% на следующий визит начисляем после первого посещения друга. До трёх начислений за месяц. Скидки не складываются. https://lavie-massage.ru/rules.html"}];
    if(/^invite:(code|bonuses|share|ticket)$/.test(value)){
      const {chatInvite}=await import("./invitations");
      return [{text:await chatInvite(this.channel,this.externalId,value.slice(7))}];
    }
    if(/^privacy:(code|on|off|delete)$/.test(value)){
      const {chatPrivacy}=await import("./privacy");
      return [{text:await chatPrivacy(this.channel,this.externalId,value.slice(8))}];
    }
    if (value.startsWith("menu:")) return this.menuSection(value.slice(5) as MenuKey);
    if (value.startsWith("cancelb:")) return this.cancelBooking(Number(value.slice(8)));
    if (value.startsWith("abon:")) return this.buyAbonement(value);
    if (value.startsWith("grp:")) return this.selectGroup(value);
    if (value.startsWith("cat:") || value.startsWith("kind:")) return this.selectCategory();
    if (value.startsWith("item:")) return this.selectItem(value);
    if (value.startsWith("view:")) return this.viewItem(value);
    if (value.startsWith("course:")) return this.selectCourse(value);
    if (value.startsWith("slotpage:")) return this.selectSlotPage(value);
    if (value.startsWith("consent:")) return this.giveConsent(value);

    switch (this.session.step) {
      case "choose_date":
        return this.selectDate(value);
      case "choose_slot":
        return this.selectSlot(value);
      case "confirm":
        return this.confirm(value === "yes");
      default:
        return [];
    }
  }

  /** Пытается интерпретировать свободный текст в зависимости от текущего шага. */
  async handleText(text: string): Promise<ConversationReply[] | null> {
    if (this.session.step === "consent") return [this.consentReply()];
    if (this.session.step === "enter_name") return this.provideName(text);
    if (this.session.step === "enter_phone") return this.providePhone(text);
    if (this.session.step === "enter_referrer") return this.provideReferralCode(text);
    return null;
  }
}
