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
  /** Доступные скидки, самая выгодная первой. Пусто для курса (он уже со скидкой). */
  options: { kind: VisitDiscountKind; percent: number; label: string }[];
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
