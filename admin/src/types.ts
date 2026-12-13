export type SlotStatus = "free" | "pending_confirmation" | "confirmed" | "blocked_manual" | "cancelled";
export type Channel = "site" | "telegram" | "vk" | "max" | "phone";

export interface Service {
  id: number;
  name: string;
  description?: string | null;
  durationMinutes: number;
  price: string;
  isActive: boolean;
}

export interface Master {
  isActive: boolean;
  id: number;
  name: string;
}

export interface Client {
  id: number;
  name: string;
  phone: string;
}

/** Окно доступности мастера — фон дня (открыто/заблокировано), НЕ бронируемая ячейка. */
export interface TimeSlot {
  id: number;
  masterId: number;
  master?: Master;
  startAt: string;
  endAt: string;
  status: SlotStatus;
}

export interface Booking {
  id: number;
  masterId: number;
  startAt: string;
  endAt: string;
  clientId: number;
  client?: Client;
  serviceId: number;
  service?: Service;
  channel: Channel;
  status: SlotStatus;
  createdAt: string;
  confirmedAt: string | null;
  cancelReason: string | null;
  expiresAt: string | null;
  /** 1 — разовый сеанс, 5 или 10 — заявка на курс (эта запись — первый сеанс). */
  courseSessions: number;
  /** Цена всего курса со скидкой; null для разового сеанса. */
  coursePrice: string | null;
  /** Мастер отметил «Клиент пришёл» (от визитов считаются первый визит и «Приведи друга»). */
  visitedAt: string | null;
  visitDiscount: VisitDiscountKind | null;
  /** Курс, с которого списан сеанс на этом визите (или купленный на нём). */
  courseSubscriptionId: number | null;
  /** Пометки о скидках — только в списке /admin/bookings. */
  discount?: BookingDiscountInfo;
}

export type VisitDiscountKind = "first_visit" | "referee" | "referrer_bonus";

export const VISIT_DISCOUNT_LABELS: Record<VisitDiscountKind, string> = {
  first_visit: "первый визит",
  referee: "по приглашению друга",
  referrer_bonus: "бонус за друга",
};

export interface BookingDiscountInfo {
  firstVisit: boolean;
  referredBy: string | null;
  referredByName: string | null;
  referrerBonuses: number;
  /** Доступные скидки, самая выгодная первой. Пусто для курса (он уже со скидкой) и сеанса по курсу. */
  options: { kind: VisitDiscountKind; percent: number; label: string }[];
  /** Курс по записи: списанный на визите или тот, с которого спишется сеанс. */
  course: CourseInfo | null;
  /** Визит можно отметить «сеансом по курсу» — к оплате 0 ₽. */
  courseAvailable: boolean;
}

/** Купленный курс клиента (CourseSubscription). */
export interface CourseInfo {
  id: number;
  serviceId: number;
  sessionsTotal: number;
  sessionsUsed: number;
  sessionsLeft: number;
  validUntil: string;
  status: "active" | "completed";
  expired: boolean;
}

/** «🎟 Курс: 3 из 10, до 20.01.2027» — списано сеансов из общего числа. */
export function courseBalanceLabel(c: CourseInfo): string {
  const until = new Date(c.validUntil).toLocaleDateString("ru-RU");
  const state = c.status === "completed" ? " · завершён" : c.expired ? " · срок истёк" : ` · осталось ${c.sessionsLeft}`;
  return `🎟 Курс: ${c.sessionsUsed} из ${c.sessionsTotal}, до ${until}${state}`;
}

/** «Курс 10 сеансов · 11 900 ₽» — или null для разового сеанса. */
export function courseLabel(b: Pick<Booking, "courseSessions" | "coursePrice">): string | null {
  if (!b.courseSessions || b.courseSessions <= 1) return null;
  return `Курс ${b.courseSessions} сеансов · ${Number(b.coursePrice).toLocaleString("ru-RU")} ₽`;
}

export interface ChannelStats {
  channel: string;
  total: number;
  confirmed: number;
  pending: number;
  cancelled: number;
  autoCancelled: number;
  conversionRatePercent: number;
}

export interface ServiceStats {
  serviceId: number;
  serviceName: string;
  total: number;
  confirmed: number;
}
