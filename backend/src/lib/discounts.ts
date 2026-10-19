import { prisma } from "../db";
import { BookingWithRelations, registerNotifyHandlers } from "./notify";

/**
 * Правила скидочных и бонусных программ массажного кабинета. Источник истины —
 * бизнес-план: проценты и лимиты здесь не должны расходиться с прайсом на сайте/у бота.
 * Курсы 5/10 сеансов считаются от базовой цены Service.price, а не хранятся отдельными
 * позициями в каталоге.
 */

export type ServiceCategory = "manual" | "apparatus";

/**
 * Скидка на курс из 5 или 10 сеансов, % от цены одного сеанса. Не суммируется с акциями.
 * Единая ставка для всех категорий услуг (ручной массаж и LPG) — см. раздел «Абонементы»
 * на сайте: 5 сеансов = -10%, 10 сеансов = -15%.
 */
export function courseDiscountPercent(_category: ServiceCategory, sessions: 5 | 10): number {
  return sessions === 5 ? 10 : 15;
}

/** Срок действия купленного курса в месяцах. */
export function courseValidityMonths(sessions: 5 | 10): number {
  return sessions === 5 ? 2 : 3;
}

export const COURSE_SIZES = [5, 10] as const;
export type CourseSessions = 1 | (typeof COURSE_SIZES)[number];

/** Цена всего курса со скидкой, в целых рублях. */
export function coursePrice(unitPrice: number, category: ServiceCategory, sessions: 5 | 10): number {
  return Math.round(unitPrice * sessions * (1 - courseDiscountPercent(category, sessions) / 100));
}

/** Варианты покупки для витрины (сайт, боты): сколько стоит курс и сколько он действует. */
export function courseOptions(unitPrice: number, category: ServiceCategory) {
  return COURSE_SIZES.map((sessions) => ({
    sessions,
    discountPercent: courseDiscountPercent(category, sessions),
    price: coursePrice(unitPrice, category, sessions),
    validityMonths: courseValidityMonths(sessions),
  }));
}

/** Скидка на первый визит клиента — альтернатива программе «Приведи друга», не суммируется с ней. */
export const FIRST_VISIT_DISCOUNT_PERCENT = 10;

/** «Приведи друга»: проценты для пригласившего и для приглашённого. */
export const REFERRAL_REFERRER_DISCOUNT_PERCENT = 15;
export const REFERRAL_REFEREE_DISCOUNT_PERCENT = 10;
/** Лимит оплаченных приглашений в месяц на одного клиента. */
export const REFERRAL_MONTHLY_LIMIT = 3;

/** «День красоты»: скидки на комплексы и одиночные процедуры в акционный день. */
export const BEAUTY_DAY_COMPLEX_DISCOUNT_PERCENT = 20;
export const BEAUTY_DAY_SINGLE_DISCOUNT_PERCENT = 15;

/**
 * Регистрирует приглашённого клиента по программе «Приведи друга». Бонус пригласившему
 * НЕ начисляется здесь — только после первого оплаченного визита приглашённого, см.
 * grantReferralBonusOnFirstVisit(). Если телефон уже есть в базе клиентов, приглашение не
 * регистрируется (защита от схемы "приводим друг друга по кругу").
 */
export async function registerReferral(referrerPhone: string, refereePhone: string): Promise<
  { ok: true } | { ok: false; reason: "ALREADY_CLIENT" | "LIMIT_REACHED" | "ALREADY_REGISTERED" }
> {
  const existingClient = await prisma.client.findFirst({ where: { phone: refereePhone } });
  if (existingClient) return { ok: false, reason: "ALREADY_CLIENT" };

  const existingReferral = await prisma.referral.findUnique({ where: { refereePhone } });
  if (existingReferral) return { ok: false, reason: "ALREADY_REGISTERED" };

  const monthAgo = new Date();
  monthAgo.setMonth(monthAgo.getMonth() - 1);
  const grantedThisMonth = await prisma.referral.count({
    where: { referrerPhone, status: "granted", firstVisitAt: { gte: monthAgo } },
  });
  if (grantedThisMonth >= REFERRAL_MONTHLY_LIMIT) return { ok: false, reason: "LIMIT_REACHED" };

  await prisma.referral.create({ data: { referrerPhone, refereePhone, status: "pending" } });
  return { ok: true };
}

/**
 * Начисляет бонус пригласившему — вызывается, когда приглашённый клиент оплатил и пришёл
 * на свою первую процедуру (а не в момент записи).
 */
export async function grantReferralBonusOnFirstVisit(refereePhone: string): Promise<void> {
  const referral = await prisma.referral.findUnique({ where: { refereePhone } });
  if (!referral || referral.status !== "pending") return;

  await prisma.referral.update({
    where: { refereePhone },
    data: { status: "granted", firstVisitAt: new Date() },
  });
}

/**
 * Подписка на подтверждение записи — единственный сигнал «визит состоялся», который есть в
 * системе (админ подтверждает запись по звонку клиенту, отдельного статуса «посетил» нет).
 * Вызывается один раз при старте процесса, аналогично registerClientNotifications().
 */
export function registerReferralBonusHandler(): void {
  registerNotifyHandlers({
    onBookingConfirmed: (b: BookingWithRelations) => grantReferralBonusOnFirstVisit(b.client.phone),
  });
}
