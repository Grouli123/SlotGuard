import { ApiClientError, createApiClient } from "../lib/internalApiClient";
import { config } from "../config";

interface Service {
  id: number;
  name: string;
  description: string | null;
  durationMinutes: number;
  price: string;
  category: "manual" | "apparatus";
  kind: "single" | "complex";
}

const CATEGORY_LABELS: Record<Service["category"], string> = {
  manual: "🤲 Ручной массаж",
  apparatus: "⚡ Аппаратный массаж (LPG)",
};

const KIND_LABELS: Record<Service["kind"], string> = {
  single: "📋 Отдельные услуги",
  complex: "🎁 Комплексы (выгоднее)",
};

const PROMO_BANNER =
  "✨ Акции сейчас:\n" +
  "🎁 Скидка 10% на первую процедуру\n" +
  "👯 «Приведи друга» — 15% вам и 15% другу на первый визит\n" +
  "💳 Курс 5/10 сеансов — скидка до 15%\n" +
  "🗓 «День красоты» — уточняйте у мастера";

interface Slot {
  startAt: string;
}

interface Booking {
  id: number;
  status: string;
}

interface BookingWithDetails {
  id: number;
  status: "free" | "pending_confirmation" | "confirmed" | "blocked_manual" | "cancelled";
  service: { name: string };
  startAt: string;
}

type Step =
  | "idle"
  | "choose_category"
  | "choose_kind"
  | "choose_item"
  | "view_item"
  | "choose_date"
  | "choose_slot"
  | "consent"
  | "enter_name"
  | "enter_phone"
  | "enter_referrer"
  | "confirm";

interface Session {
  step: Step;
  category?: Service["category"];
  kind?: Service["kind"];
  /** Категории, у которых сейчас есть хоть одна активная услуга — считается один раз в start(). */
  availableCategories?: Service["category"][];
  serviceId?: number;
  serviceName?: string;
  /** Сдвиг окна дат от сегодня (в днях), кратен DAYS_PER_PAGE. */
  dateOffset?: number;
  date?: string;
  slot?: Slot;
  /** Клиент дал согласие на обработку персональных данных (152-ФЗ) — до ввода имени и телефона. */
  consentGiven?: boolean;
  name?: string;
  phone?: string;
  referrerPhone?: string;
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
  /** Явная раскладка клавиатуры по рядам — используется лентой дат. Приоритетнее options/columns. */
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
const PHONE_RE = /^\+?\d[\d\s\-()]{4,25}\d$/;
const DAYS_PER_PAGE = 7;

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

function formatBookingLine(b: BookingWithDetails): string {
  const d = new Date(b.startAt);
  const dateStr = formatLocalDate(d);
  return `№${b.id} — ${b.service.name}, ${dateLabel(dateStr)} ${timeLabel(b.startAt)} — ${STATUS_LABELS[b.status] ?? b.status}`;
}

/**
 * Диалоговый сценарий записи «услуга → дата → время → имя → телефон → подтверждение»,
 * общий для всех клиентских мессенджер-каналов (Telegram/VK/MAX). Канал-специфичные боты
 * лишь парсят входящие сообщения и рендерят ConversationReply в свой формат клавиатуры —
 * вся бизнес-логика (обращение к REST API, обработка гонок за слот) живёт здесь один раз.
 * Каждый шаг возвращает edit:true — адаптер должен редактировать предыдущее сообщение и
 * убирать с него клавиатуру, а не слать новое (см. clientBot.ts).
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

  /** Сначала дата (весь день просто открыт или закрыт — без привязки к услуге), а какую
   * услугу выбрать клиент решает уже после того, как увидел, что день свободен. */
  async start(): Promise<ConversationReply[]> {
    this.session = { step: "choose_date" };
    return [{ text: PROMO_BANNER }, ...(await this.buildDateStripReply(0, false))];
  }

  /** Дата уже выбрана (selectDate) — показываем каталог услуг, чтобы клиент решил, на что записаться. */
  private async beginCatalog(): Promise<ConversationReply[]> {
    const services = await this.api.get<Service[]>("/services");
    if (!services.length) {
      return [{ text: "Сейчас нет доступных услуг для записи. Попробуйте позже.", edit: true }];
    }
    const availableCategories = Array.from(new Set(services.map((s) => s.category)));
    this.session.availableCategories = availableCategories;

    // Если активна только одна категория (напр. аппаратные услуги временно отключены) —
    // не показываем выбор из одной кнопки, сразу переходим к выбору типа.
    if (availableCategories.length === 1) {
      this.session.category = availableCategories[0];
      this.session.step = "choose_kind";
      return [this.kindChooserReply(true)];
    }

    this.session.step = "choose_category";
    return [this.categoryChooserReply(true)];
  }

  // Значения кнопок каталога (cat:/kind:/item:/view:) — с префиксом-меткой своего смысла,
  // а не просто "manual"/"back". В VK (и потенциально в других каналах) старые inline-клавиатуры
  // остаются нажимаемыми и после того, как диалог ушёл на следующий шаг — если бы диспетчер
  // канала маршрутизировал тап по conversation.step, а не по префиксу самой кнопки, нажатие на
  // старую кнопку категории после перехода на шаг карточки услуги ловилось бы как selectItem()
  // и превращало "manual"/"apparatus" в NaN → "Эта позиция больше недоступна". Префикс убирает
  // зависимость маршрутизации от текущего шага: кнопка сама говорит, какой метод её обрабатывает.
  // Показываем кнопкой только категории, где сейчас есть хоть одна активная услуга — так
  // отключение целой категории (см. category:apparatus, isActive:false) убирает её из меню
  // само, без отдельного флага "на паузе" в коде.
  private categoryChooserReply(edit: boolean): ConversationReply {
    const available = this.session.availableCategories ?? ["manual", "apparatus"];
    return {
      text: "Какой массаж вас интересует?",
      rows: [
        ...available.map((cat) => [{ label: CATEGORY_LABELS[cat], value: `cat:${cat}` }]),
        [{ label: "◀ Назад к датам", value: "cat:back" }],
      ],
      edit,
    };
  }

  /** Шаг: выбрана категория (ручной/аппаратный) — предлагаем тип: услуги или комплексы. */
  async selectCategory(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^cat:/, "");
    if (value === "back") {
      this.session.step = "choose_date";
      return this.buildDateStripReply(this.session.dateOffset ?? 0, true);
    }
    const available = this.session.availableCategories ?? ["manual", "apparatus"];
    if (!available.includes(value as Service["category"])) {
      this.session.step = "choose_category";
      return [this.categoryChooserReply(true)];
    }
    this.session.category = value as Service["category"];
    this.session.step = "choose_kind";
    return [this.kindChooserReply(true)];
  }

  private kindChooserReply(edit: boolean): ConversationReply {
    return {
      text: `${CATEGORY_LABELS[this.session.category!]}. Что смотрим?`,
      rows: [
        [{ label: KIND_LABELS.single, value: "kind:single" }],
        [{ label: KIND_LABELS.complex, value: "kind:complex" }],
        [{ label: "◀ Назад", value: "kind:back" }],
      ],
      edit,
    };
  }

  /** Шаг 2 → 3: выбран тип (услуги/комплексы) — показываем список позиций категории. */
  async selectKind(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^kind:/, "");
    if (value === "back") {
      this.session.step = "choose_category";
      return [this.categoryChooserReply(true)];
    }
    if (value !== "single" && value !== "complex") {
      this.session.step = "choose_kind";
      return [this.kindChooserReply(true)];
    }
    this.session.kind = value;
    this.session.step = "choose_item";
    return [await this.itemListReply(true)];
  }

  private async itemListReply(edit: boolean): Promise<ConversationReply> {
    const services = await this.api.get<Service[]>("/services");
    const items = services.filter((s) => s.category === this.session.category && s.kind === this.session.kind);

    // По 4 кнопки в ряд — при 2 в ряд (7 рядов на 14 услуг + "Назад") VK всё равно
    // отклонял клавиатуру ("buttons contain too much rows"): лимит на число рядов у
    // inline-клавиатур VK строже, чем у обычных. 4 в ряд держит даже самую длинную
    // категорию (14 услуг) в пределах 5 рядов.
    const itemOptions: Option[] = items.map((s) => ({ label: `${s.name} — ${s.price} ₽`, value: `item:${s.id}` }));
    const rows: Option[][] = [];
    for (let i = 0; i < itemOptions.length; i += 4) rows.push(itemOptions.slice(i, i + 4));
    rows.push([{ label: "◀ Назад", value: "item:back" }]);

    return {
      text: items.length
        ? `${CATEGORY_LABELS[this.session.category!]} · ${KIND_LABELS[this.session.kind!]}\nВыберите позицию, чтобы прочитать подробности:`
        : "В этой категории пока нет позиций.",
      rows,
      edit,
    };
  }

  /** Шаг 3 → карточка: выбрана конкретная позиция — показываем полное описание и кнопку записи. */
  async selectItem(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^item:/, "");
    if (value === "back") {
      this.session.step = "choose_kind";
      return [this.kindChooserReply(true)];
    }

    const serviceId = Number(value);
    const services = await this.api.get<Service[]>("/services");
    const service = services.find((s) => s.id === serviceId);
    if (!service) {
      // Устаревшая/чужого шага кнопка — мягко возвращаем к списку вместо ошибки в пустоту.
      this.session.step = "choose_item";
      return [{ text: "Эта позиция больше недоступна, вот актуальный список:", edit: true }, await this.itemListReply(false)];
    }

    this.session.serviceId = service.id;
    this.session.serviceName = service.name;
    this.session.step = "view_item";

    const kindTag = service.kind === "complex" ? " 🎁 (комплекс)" : "";
    return [
      {
        text:
          `${service.name}${kindTag}\n` +
          `${service.durationMinutes} мин · ${service.price} ₽\n\n` +
          (service.description ?? ""),
        rows: [
          [{ label: "✅ Записаться", value: "view:book" }],
          [{ label: "◀ К списку", value: "view:back" }],
        ],
        edit: true,
      },
    ];
  }

  /** Карточка → запись (дата уже выбрана раньше — сразу к свободному времени) или назад к списку. */
  async viewItem(raw: string): Promise<ConversationReply[]> {
    const value = raw.replace(/^view:/, "");
    if (value === "back") {
      this.session.step = "choose_item";
      return [await this.itemListReply(true)];
    }

    this.session.step = "choose_slot";
    return [await this.buildSlotListReply(true)];
  }

  /** Дата-независимая от услуги лента: показывает только дни, где вообще есть открытые окна. */
  private async buildDateStripReply(offset: number, edit: boolean): Promise<ConversationReply[]> {
    this.session.dateOffset = offset;

    const today = new Date();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + DAYS_PER_PAGE);

    const availability = await this.api.get<Record<string, boolean>>(
      `/availability-days?from=${formatLocalDate(from)}&to=${formatLocalDate(to)}`
    );

    // Показываем кнопками только дни, где вообще есть открытое окно — недоступные дни
    // просто не выводим (не крестиком), чтобы не засорять клавиатуру.
    const dayButtons: Option[] = [];
    for (let i = 0; i < DAYS_PER_PAGE; i++) {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
      const dateStr = formatLocalDate(d);
      if (!availability[dateStr]) continue;
      const label = `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()}`;
      dayButtons.push({ label, value: dateStr });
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

  /** Дата уже выбрана — теперь клиент решает, на какую услугу. */
  async selectDate(value: string): Promise<ConversationReply[]> {
    if (value === "noop") return [];

    if (value.startsWith("page:")) {
      const offset = Number(value.slice(5));
      return this.buildDateStripReply(offset, true);
    }

    // value — выбранная дата YYYY-MM-DD
    this.session.date = value;
    return this.beginCatalog();
  }

  /** Свободное время на уже выбранную дату+услугу (буферы уже учтены на бэкенде). */
  private async buildSlotListReply(edit: boolean): Promise<ConversationReply> {
    const slots = await this.api.get<Slot[]>(
      `/slots?date=${this.session.date}&service_id=${this.session.serviceId}`
    );
    if (!slots.length) {
      // Время закончилось между выбором услуги и отрисовкой списка (заняли или сегодняшнее прошло).
      return {
        text: "На эту дату для этой услуги свободного времени не осталось. Выберите другую услугу или дату.",
        rows: [[{ label: "◀ Назад к услугам", value: "back" }]],
        edit,
      };
    }

    const timeOptions = slots.map((s) => ({ label: timeLabel(s.startAt), value: s.startAt }));
    const timeRows: Option[][] = [];
    for (let i = 0; i < timeOptions.length; i += 3) timeRows.push(timeOptions.slice(i, i + 3));
    timeRows.push([{ label: "◀ Назад к услугам", value: "back" }]);

    return {
      text: `Свободное время на ${dateLabel(this.session.date!)}:`,
      rows: timeRows,
      edit,
    };
  }

  async selectSlot(value: string): Promise<ConversationReply[]> {
    if (value === "back") {
      this.session.step = "choose_item";
      return [await this.itemListReply(true)];
    }

    const slots = await this.api.get<Slot[]>(
      `/slots?date=${this.session.date}&service_id=${this.session.serviceId}`
    );
    const slot = slots.find((s) => s.startAt === value);
    if (!slot) {
      return [
        { text: "Это время уже заняли. Пожалуйста, выберите другое." },
        await this.buildSlotListReply(false),
      ];
    }

    this.session.slot = slot;
    this.session.step = "consent";
    return [this.consentReply()];
  }

  /**
   * Согласие на обработку персональных данных — отдельным шагом до сбора имени и телефона
   * (152-ФЗ: согласие оформляется отдельно от других документов, конкретно и информированно).
   */
  private consentReply(): ConversationReply {
    const site = config.sitePublicUrl;
    const links = site
      ? `Текст согласия: ${site}/consent.html\nПолитика обработки персональных данных: ${site}/privacy.html\n\n`
      : "Тексты Согласия и Политики обработки персональных данных размещены на нашем сайте.\n\n";
    return {
      text:
        "🔒 Для записи нам нужны ваше имя и номер телефона — только чтобы подтвердить запись и связаться с вами.\n\n" +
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
      return [{ text: "Нажмите «Записаться», чтобы начать запись." }];
    }
    if (value !== "consent:yes") {
      this.session = { step: "idle" };
      return [
        {
          text: "Без согласия на обработку персональных данных мы не можем оформить запись онлайн. Вы можете записаться по телефону.",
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

    this.session.name = trimmed;
    this.session.step = "enter_phone";
    return [{ text: "Укажите номер телефона для подтверждения записи:", requestContact: true }];
  }

  async providePhone(phone: string): Promise<ConversationReply[]> {
    const trimmed = phone.trim();
    if (!PHONE_RE.test(trimmed)) {
      return [{ text: "Не похоже на номер телефона. Попробуйте ещё раз." }];
    }

    this.session.phone = trimmed;
    this.session.step = "enter_referrer";
    return [
      {
        text:
          "👯 Вас пригласили по программе «Приведи друга»? Если да — укажите номер телефона того, " +
          "кто вас пригласил (скидка 15% на первый визит вместо 10%). Если нет — отправьте «-».",
      },
    ];
  }

  /** Необязательный шаг программы «Приведи друга» — телефон пригласившего или «-» для пропуска. */
  async provideReferrerPhone(text: string): Promise<ConversationReply[]> {
    const trimmed = text.trim();
    const skip = ["-", "нет", "no", "skip", "пропустить"].includes(trimmed.toLowerCase());

    if (!skip) {
      if (!PHONE_RE.test(trimmed)) {
        return [
          { text: "Не похоже на номер телефона. Укажите номер того, кто вас пригласил, или отправьте «-», чтобы пропустить." },
        ];
      }
      this.session.referrerPhone = trimmed;
    }

    this.session.step = "confirm";
    return [this.buildConfirmReply()];
  }

  private buildConfirmReply(): ConversationReply {
    const s = this.session;
    return {
      text:
        `📝 Проверьте данные записи:\n\n` +
        `💆 Услуга: ${s.serviceName}\n` +
        `🕒 Время: ${dateLabel(s.date!)} ${timeLabel(s.slot!.startAt)}\n` +
        `👤 Имя: ${s.name}\n` +
        `📱 Телефон: ${s.phone}\n\n` +
        `Подтверждаете?`,
      options: [
        { label: "✅ Подтвердить", value: "yes" },
        { label: "❌ Отмена", value: "no" },
      ],
      columns: 2,
    };
  }

  // Одноразовая клавиатура запроса телефона (см. requestContact в providePhone) заменяет
  // собой постоянную клавиатуру канала — по завершении сценария её нужно вернуть отдельным
  // сообщением, т.к. редактирование существующего сообщения не меняет reply-клавиатуру.
  private restoreKeyboardReply(): ConversationReply {
    return { text: "Чем ещё могу помочь?", persistentKeyboard: true };
  }

  async confirm(yes: boolean): Promise<ConversationReply[]> {
    if (!yes) {
      this.session = { step: "idle" };
      return [
        { text: "Запись отменена. Нажмите «Записаться», чтобы начать заново.", edit: true },
        this.restoreKeyboardReply(),
      ];
    }

    const s = this.session;
    try {
      const booking = await this.api.post<Booking & { referral?: { message: string } | null }>("/bookings", {
        service_id: s.serviceId,
        start_at: s.slot!.startAt,
        client_name: s.name,
        client_phone: s.phone,
        referrer_phone: s.referrerPhone,
        policy_accepted: s.consentGiven === true,
        idempotency_key: `${this.externalId}-${s.serviceId}-${s.slot!.startAt}`,
        ...this.externalIdField(),
      });

      this.session = { step: "idle", lastBookingId: booking.id, lastBookingPhone: s.phone };

      return [
        {
          text:
            `✅ Заявка №${booking.id} принята! Мастер позвонит вам на ${s.phone}, чтобы подтвердить время.\n\n` +
            (booking.referral ? `👯 ${booking.referral.message}\n\n` : "") +
            `Посмотреть её можно в «Активные записи».`,
          edit: true,
        },
        this.restoreKeyboardReply(),
      ];
    } catch (err) {
      if (err instanceof ApiClientError && (err.code === "SLOT_TAKEN" || err.code === "OUTSIDE_AVAILABILITY")) {
        this.session.step = "choose_slot";
        return [{ text: "Это время только что заняли. Выберите другое:", edit: true }, await this.buildSlotListReply(false)];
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
          {
            text: "У вас уже есть неподтверждённые заявки. Дождитесь звонка мастера или отмените их в «Активные записи».",
            edit: true,
          },
          this.restoreKeyboardReply(),
        ];
      }
      this.session = { step: "idle" };
      const message = err instanceof Error ? err.message : "неизвестная ошибка";
      return [{ text: `Не удалось создать запись: ${message}`, edit: true }, this.restoreKeyboardReply()];
    }
  }

  async cancelLast(): Promise<ConversationReply[]> {
    const { lastBookingId, lastBookingPhone } = this.session;
    if (!lastBookingId || !lastBookingPhone) {
      return [{ text: "Нет активной заявки для отмены, созданной в этой сессии бота." }];
    }
    try {
      await this.api.post(`/bookings/${lastBookingId}/cancel`, { phone: lastBookingPhone });
      this.session.lastBookingId = undefined;
      this.session.lastBookingPhone = undefined;
      return [{ text: `Заявка №${lastBookingId} отменена.` }];
    } catch (err) {
      const message = err instanceof Error ? err.message : "неизвестная ошибка";
      return [{ text: `Не удалось отменить заявку: ${message}` }];
    }
  }

  /** «История записей» — последние записи клиента, без действий. */
  async history(): Promise<ConversationReply[]> {
    const bookings = await this.api.get<BookingWithDetails[]>(
      `/bookings/mine?external_id=${encodeURIComponent(this.externalId)}`
    );
    if (!bookings.length) return [{ text: "У вас пока нет записей." }];
    return [{ text: "Ваши последние записи:\n\n" + bookings.map(formatBookingLine).join("\n") }];
  }

  /** «Активные записи» — ожидающие подтверждения и подтверждённые, с кнопкой отмены. */
  async activeBookings(): Promise<ConversationReply[]> {
    const bookings = await this.api.get<BookingWithDetails[]>(
      `/bookings/mine?external_id=${encodeURIComponent(this.externalId)}&active_only=true`
    );
    if (!bookings.length) return [{ text: "У вас нет активных записей." }];

    const replies: ConversationReply[] = [{ text: "Ваши активные записи:" }];
    for (const b of bookings) {
      const reply: ConversationReply = { text: formatBookingLine(b) };
      if (b.status === "pending_confirmation") {
        reply.options = [{ label: "❌ Отменить эту запись", value: `cancelb:${b.id}` }];
        reply.columns = 1;
      }
      replies.push(reply);
    }
    return replies;
  }

  /** Отмена конкретной записи по кнопке из «Активные записи». */
  async cancelBooking(bookingId: number): Promise<ConversationReply[]> {
    try {
      await this.api.post(`/bookings/${bookingId}/cancel-mine`, { external_id: this.externalId });
      return [{ text: `Запись №${bookingId} отменена.`, edit: true }];
    } catch (err) {
      const message = err instanceof Error ? err.message : "неизвестная ошибка";
      return [{ text: `Не удалось отменить запись: ${message}`, edit: true }];
    }
  }

  /** Пытается интерпретировать свободный текст в зависимости от текущего шага. */
  async handleText(text: string): Promise<ConversationReply[] | null> {
    if (this.session.step === "consent") return [this.consentReply()];
    if (this.session.step === "enter_name") return this.provideName(text);
    if (this.session.step === "enter_phone") return this.providePhone(text);
    if (this.session.step === "enter_referrer") return this.provideReferrerPhone(text);
    return null;
  }
}
