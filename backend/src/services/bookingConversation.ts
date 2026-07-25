import { ApiClientError, createApiClient } from "../lib/internalApiClient";

interface Service {
  id: number;
  name: string;
  durationMinutes: number;
  price: string;
}

interface Slot {
  id: number;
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
  slot: { startAt: string };
}

type Step =
  | "idle"
  | "choose_service"
  | "choose_date"
  | "choose_slot"
  | "enter_name"
  | "enter_phone"
  | "confirm";

interface Session {
  step: Step;
  serviceId?: number;
  serviceName?: string;
  /** Сдвиг окна дат от сегодня (в днях), кратен DAYS_PER_PAGE. */
  dateOffset?: number;
  date?: string;
  slot?: Slot;
  name?: string;
  phone?: string;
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
  const d = new Date(b.slot.startAt);
  const dateStr = formatLocalDate(d);
  return `№${b.id} — ${b.service.name}, ${dateLabel(dateStr)} ${timeLabel(b.slot.startAt)} — ${STATUS_LABELS[b.status] ?? b.status}`;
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

  async start(): Promise<ConversationReply[]> {
    const services = await this.api.get<Service[]>("/services");
    if (!services.length) {
      return [{ text: "Сейчас нет доступных услуг для записи. Попробуйте позже.", edit: true }];
    }
    this.session = { step: "choose_service" };
    return [
      {
        text: "Выберите услугу:",
        options: services.map((s) => ({
          label: `${s.name} — ${s.durationMinutes} мин, ${s.price} ₽`,
          value: String(s.id),
        })),
        columns: 1,
        edit: true,
      },
    ];
  }

  async selectService(serviceId: number): Promise<ConversationReply[]> {
    const services = await this.api.get<Service[]>("/services");
    const service = services.find((s) => s.id === serviceId);
    if (!service) {
      return [{ text: "Эта услуга больше недоступна. Нажмите «Записаться», чтобы начать заново.", edit: true }];
    }

    this.session.serviceId = service.id;
    this.session.serviceName = service.name;
    this.session.step = "choose_date";

    return this.buildDateStripReply(0, true);
  }

  private async buildDateStripReply(offset: number, edit: boolean): Promise<ConversationReply[]> {
    this.session.dateOffset = offset;

    const today = new Date();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + DAYS_PER_PAGE);

    const availability = await this.api.get<Record<string, number>>(
      `/availability?from=${formatLocalDate(from)}&to=${formatLocalDate(to)}&service_id=${this.session.serviceId}`
    );

    const dayButtons: Option[] = [];
    for (let i = 0; i < DAYS_PER_PAGE; i++) {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + i);
      const dateStr = formatLocalDate(d);
      const hasSlots = (availability[dateStr] ?? 0) > 0;
      const label = `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()}`;
      dayButtons.push(hasSlots ? { label, value: dateStr } : { label: `${label} ✕`, value: "noop" });
    }

    const rows: Option[][] = [];
    for (let i = 0; i < dayButtons.length; i += 4) rows.push(dayButtons.slice(i, i + 4));

    rows.push([
      offset > 0 ? { label: "◀ Назад", value: `page:${offset - DAYS_PER_PAGE}` } : { label: " ", value: "noop" },
      { label: "Вперёд ▶", value: `page:${offset + DAYS_PER_PAGE}` },
    ]);

    return [{ text: "Выберите дату:", rows, edit }];
  }

  async selectDate(value: string): Promise<ConversationReply[]> {
    if (value === "noop") return [];

    if (value.startsWith("page:")) {
      const offset = Number(value.slice(5));
      return this.buildDateStripReply(offset, true);
    }

    // value — выбранная дата YYYY-MM-DD
    this.session.date = value;
    this.session.step = "choose_slot";

    const slots = await this.api.get<Slot[]>(`/slots?date=${value}&service_id=${this.session.serviceId}`);
    if (!slots.length) {
      // Редкая гонка: слоты закончились между отрисовкой ленты дат и кликом.
      this.session.step = "choose_date";
      return [
        { text: "На эту дату только что раскупили все слоты. Выберите другую:" },
        ...(await this.buildDateStripReply(this.session.dateOffset ?? 0, false)),
      ];
    }

    return [
      {
        text: `Свободное время на ${dateLabel(value)}:`,
        options: slots.map((s) => ({ label: timeLabel(s.startAt), value: String(s.id) })),
        columns: 3,
        edit: true,
      },
    ];
  }

  async selectSlot(slotId: number): Promise<ConversationReply[]> {
    const slots = await this.api.get<Slot[]>(
      `/slots?date=${this.session.date}&service_id=${this.session.serviceId}`
    );
    const slot = slots.find((s) => s.id === slotId);
    if (!slot) {
      return [{ text: "Это время уже заняли. Пожалуйста, выберите другое." }, ...(await this.selectDate(this.session.date!))];
    }

    this.session.slot = slot;
    this.session.step = "enter_name";
    return [{ text: "Как к вам обращаться? Напишите имя.", replace: true }];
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
    this.session.step = "confirm";

    const s = this.session;
    return [
      {
        text:
          `Проверьте данные записи:\n\n` +
          `Услуга: ${s.serviceName}\n` +
          `Время: ${dateLabel(s.date!)} ${timeLabel(s.slot!.startAt)}\n` +
          `Имя: ${s.name}\n` +
          `Телефон: ${s.phone}\n\n` +
          `Подтверждаете?`,
        options: [
          { label: "✅ Подтвердить", value: "yes" },
          { label: "❌ Отмена", value: "no" },
        ],
        columns: 2,
      },
    ];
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
      const booking = await this.api.post<Booking>("/bookings", {
        service_id: s.serviceId,
        slot_id: s.slot!.id,
        client_name: s.name,
        client_phone: s.phone,
        idempotency_key: `${this.externalId}-${s.slot!.id}`,
        ...this.externalIdField(),
      });

      this.session = { step: "idle", lastBookingId: booking.id, lastBookingPhone: s.phone };

      return [
        {
          text:
            `Заявка №${booking.id} принята! Мы позвоним вам на ${s.phone} для подтверждения записи.\n\n` +
            `Посмотреть её можно в «Активные записи».`,
          edit: true,
        },
        this.restoreKeyboardReply(),
      ];
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "SLOT_TAKEN") {
        return [{ text: "Это время только что заняли. Выберите другое:", edit: true }, ...(await this.selectDate(s.date!))];
      }
      if (err instanceof ApiClientError && err.code === "TOO_MANY_PENDING") {
        this.session = { step: "idle" };
        return [
          {
            text: "У вас уже есть неподтверждённые заявки. Дождитесь звонка администратора или отмените их в «Активные записи».",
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
    if (this.session.step === "enter_name") return this.provideName(text);
    if (this.session.step === "enter_phone") return this.providePhone(text);
    return null;
  }
}
