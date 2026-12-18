import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "./httpError";
import { normalizePhone } from "./phone";
import { CourseInfo, pickCourse, toCourseInfo, usableCoursesByPhone } from "./courses";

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

/**
 * «Приведи друга»: пригласившему — на следующий визит, приглашённому — на первый визит.
 * Приглашённому больше, чем обычная скидка первого визита: иначе ему незачем называть,
 * кто его пригласил, и пригласившему нечего начислить.
 */
export const REFERRAL_REFERRER_DISCOUNT_PERCENT = 15;
export const REFERRAL_REFEREE_DISCOUNT_PERCENT = 15;
/** Лимит начисленных бонусов за приглашения в месяц на одного клиента. */
export const REFERRAL_MONTHLY_LIMIT = 3;

/** «День красоты»: скидки на комплексы и одиночные процедуры в акционный день. */
export const BEAUTY_DAY_COMPLEX_DISCOUNT_PERCENT = 20;
export const BEAUTY_DAY_SINGLE_DISCOUNT_PERCENT = 15;

/** Какая скидка применена на визите (Booking.visitDiscount). Скидки не суммируются. */
export type VisitDiscountKind = "first_visit" | "referee" | "referrer_bonus";

export const VISIT_DISCOUNT_PERCENT: Record<VisitDiscountKind, number> = {
  first_visit: FIRST_VISIT_DISCOUNT_PERCENT,
  referee: REFERRAL_REFEREE_DISCOUNT_PERCENT,
  referrer_bonus: REFERRAL_REFERRER_DISCOUNT_PERCENT,
};

export const VISIT_DISCOUNT_LABEL: Record<VisitDiscountKind, string> = {
  first_visit: "первый визит",
  referee: "по приглашению друга",
  referrer_bonus: "бонус за приглашённого друга",
};

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Регистрирует приглашение по программе «Приведи друга» при записи нового клиента.
 * «Новый» — ещё ни разу не приходил (отметки визита нет), а не «нет в базе»: клиент создаётся
 * в той же заявке, так что проверка «есть в базе» отказывала бы всем. Бонус пригласившему
 * здесь НЕ начисляется — только когда мастер отметит визит друга (markVisit).
 */
export type ReferralResult =
  | { ok: true }
  | { ok: false; reason: "SELF" | "REFERRER_NOT_CLIENT" | "ALREADY_VISITED" | "LIMIT_REACHED" | "ALREADY_REGISTERED" };

/** Что сказать клиенту про указанного пригласившего (сайт и боты). */
export const REFERRAL_RESULT_MESSAGES: Record<"ok" | Exclude<ReferralResult, { ok: true }>["reason"], string> = {
  ok: `Приглашение засчитано: на первый визит скидка ${REFERRAL_REFEREE_DISCOUNT_PERCENT}%.`,
  SELF: "Свой номер нельзя указать как номер пригласившего друга.",
  REFERRER_NOT_CLIENT:
    "Номер пригласившего не найден среди клиентов кабинета, поэтому скидка по приглашению не применится. " +
    `Скидка ${FIRST_VISIT_DISCOUNT_PERCENT}% на первый визит остаётся.`,
  ALREADY_VISITED: "Скидка по приглашению действует только на первый визит, а вы у нас уже были.",
  LIMIT_REACHED: "Пригласивший уже использовал лимит приглашений в этом месяце, скидка по приглашению не применится.",
  ALREADY_REGISTERED: "Приглашение для вашего номера уже засчитано ранее.",
};

export async function registerReferral(referrerPhoneRaw: string, refereePhoneRaw: string, db?: Prisma.TransactionClient): Promise<ReferralResult> {
  if (!db) return prisma.$transaction(tx=>registerReferral(referrerPhoneRaw,refereePhoneRaw,tx));
  await db.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
  const referrerPhone = normalizePhone(referrerPhoneRaw);
  const refereePhone = normalizePhone(refereePhoneRaw);
  if (referrerPhone === refereePhone) return { ok: false, reason: "SELF" };

  // Пригласить может только настоящий клиент: есть подтверждённая запись или состоявшийся визит.
  // Иначе новичок впишет любой номер (выдуманный, свой второй) и получит 15% вместо 10%.
  const referrerIsClient = await db.booking.count({
    where: {
      client: { phone: referrerPhone },
      OR: [{ visitedAt: { not: null } }, { status: "confirmed" }],
    },
  });
  if (!referrerIsClient) return { ok: false, reason: "REFERRER_NOT_CLIENT" };

  const visited = await db.booking.count({ where: { visitedAt: { not: null }, client: { phone: refereePhone } } });
  if (visited > 0) return { ok: false, reason: "ALREADY_VISITED" };

  const existingReferral = await db.referral.findUnique({ where: { refereePhone } });
  if (existingReferral) return { ok: false, reason: "ALREADY_REGISTERED" };

  const monthAgo = new Date();
  monthAgo.setMonth(monthAgo.getMonth() - 1);
  const grantedThisMonth = await db.referral.count({
    where: { referrerPhone, status: "granted", firstVisitAt: { gte: monthAgo } },
  });
  if (grantedThisMonth >= REFERRAL_MONTHLY_LIMIT) return { ok: false, reason: "LIMIT_REACHED" };

  await db.referral.create({ data: { referrerPhone, refereePhone, status: "pending" } });
  return { ok: true };
}

/** Что мастер должен знать о скидках по записи — для админки и бота администратора. */
export interface BookingDiscountInfo {
  /** Клиент ещё ни разу не приходил (не считая этой записи). */
  firstVisit: boolean;
  /** Телефон пригласившего, если клиент пришёл по «Приведи друга» и это его первый визит. */
  referredBy: string | null;
  /** Имя пригласившего, если он есть в базе клиентов. */
  referredByName: string | null;
  /** Сколько неиспользованных бонусов «за друга» есть у клиента. */
  referrerBonuses: number;
  /**
   * Какие скидки можно применить на этом визите (по убыванию выгоды). Пусто для покупки курса
   * и для сеанса по курсу — скидки не суммируются.
   */
  options: { kind: VisitDiscountKind; percent: number; label: string }[];
  /**
   * Курс клиента по этой записи: для отмеченного визита — курс, с которого списан сеанс (или
   * купленный на нём); для предстоящего — активный курс на ту же услугу, с которого спишется сеанс.
   */
  course: CourseInfo | null;
  /** Визит можно провести «сеансом по курсу» (к оплате 0 ₽). */
  courseAvailable: boolean;
}

type BookingForDiscount = {
  id: number;
  serviceId: number;
  visitedAt: Date | null;
  courseSessions: number;
  courseSubscriptionId: number | null;
  client: { phone: string };
};

/** Пометки о скидках для пачки записей — несколькими запросами, а не по запросу на запись. */
export async function discountInfoForBookings(
  bookings: BookingForDiscount[],
  db: Db = prisma
): Promise<Map<number, BookingDiscountInfo>> {
  const phones = Array.from(new Set(bookings.map((b) => normalizePhone(b.client.phone))));
  const linkedCourseIds = Array.from(
    new Set(bookings.map((b) => b.courseSubscriptionId).filter((id): id is number => !!id))
  );
  const [visits, referralsAsReferee, bonuses, usableCourses, linkedCourses] = await Promise.all([
    db.booking.findMany({
      where: { visitedAt: { not: null }, client: { phone: { in: phones } } },
      select: { id: true, visitedAt: true, client: { select: { phone: true } } },
    }),
    db.referral.findMany({ where: { refereePhone: { in: phones } } }),
    db.referral.findMany({ where: { referrerPhone: { in: phones }, status: "granted", bonusUsedAt: null } }),
    usableCoursesByPhone(phones, db),
    linkedCourseIds.length ? db.courseSubscription.findMany({ where: { id: { in: linkedCourseIds } } }) : [],
  ]);
  const referrerPhones = referralsAsReferee.map((r) => r.referrerPhone);
  const referrers = referrerPhones.length
    ? await db.client.findMany({ where: { phone: { in: referrerPhones } }, select: { phone: true, name: true } })
    : [];

  const result = new Map<number, BookingDiscountInfo>();
  for (const b of bookings) {
    const phone = normalizePhone(b.client.phone);
    // Первый визит: до этой записи визитов не было (для отмеченной — не было более ранних)
    const otherVisits = visits.filter(
      (v) => normalizePhone(v.client.phone) === phone && v.id !== b.id && (!b.visitedAt || v.visitedAt! < b.visitedAt)
    );
    const firstVisit = otherVisits.length === 0;
    const referral = firstVisit ? referralsAsReferee.find((r) => r.refereePhone === phone) : undefined;
    const referrerBonuses = bonuses.filter((r) => r.referrerPhone === phone).length;

    // Предстоящий визит на услугу, по которой у клиента есть курс, — сеанс по курсу вместо скидок
    const linkedCourse = b.courseSubscriptionId ? linkedCourses.find((c) => c.id === b.courseSubscriptionId) : undefined;
    const upcomingCourse = !b.visitedAt && b.courseSessions <= 1 ? pickCourse(usableCourses, phone, b.serviceId) : null;
    const course = linkedCourse ?? upcomingCourse ?? null;

    const kinds: VisitDiscountKind[] = [];
    if (b.courseSessions <= 1 && !upcomingCourse) {
      if (referrerBonuses > 0) kinds.push("referrer_bonus");
      if (referral) kinds.push("referee");
      if (firstVisit) kinds.push("first_visit");
    }
    result.set(b.id, {
      firstVisit,
      referredBy: referral?.referrerPhone ?? null,
      referredByName: referral ? referrers.find((c) => c.phone === referral.referrerPhone)?.name ?? null : null,
      referrerBonuses,
      options: kinds
        .map((kind) => ({ kind, percent: VISIT_DISCOUNT_PERCENT[kind], label: VISIT_DISCOUNT_LABEL[kind] }))
        .sort((a, b2) => b2.percent - a.percent),
      course: course ? toCourseInfo(course) : null,
      courseAvailable: !!upcomingCourse,
    });
  }
  return result;
}

/**
 * Последствия отметки «Клиент пришёл» для программы «Приведи друга» (в транзакции markVisit):
 * первый визит приглашённого начисляет бонус пригласившему; применённый бонус «за друга»
 * списывается (самый ранний неиспользованный).
 */
export async function applyVisitToReferrals(
  tx: Prisma.TransactionClient,
  booking: { id: number; visitedAt: Date; client: { phone: string } },
  discount: VisitDiscountKind | null,
  wasFirstVisit: boolean
): Promise<void> {
  const phone = normalizePhone(booking.client.phone);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
  if (wasFirstVisit) {
    const pending=await tx.referral.findFirst({where:{refereePhone:phone,status:"pending"}});
    const since=new Date(booking.visitedAt); since.setMonth(since.getMonth()-1);
    if (pending && await tx.referral.count({where:{referrerPhone:pending.referrerPhone,status:"granted",
        firstVisitAt:{gte:since}}})>=REFERRAL_MONTHLY_LIMIT)
      await tx.privacyLog.create({data:{event:"invite_limit",counts:{booking:booking.id}}});
    else await tx.referral.updateMany({
      where: { refereePhone: phone, status: "pending" },
      data: { status: "granted", firstVisitAt: booking.visitedAt, grantedByBookingId: booking.id },
    });
  }
  if (discount === "referrer_bonus") {
    const bonus = await tx.referral.findFirst({
      where: { referrerPhone: phone, status: "granted", bonusUsedAt: null },
      orderBy: { firstVisitAt: "asc" },
    });
    if (!bonus) throw new HttpError(409, "У клиента нет неиспользованного бонуса за друга", "NO_REFERRER_BONUS");
    await tx.referral.update({
      where: { id: bonus.id },
      data: { bonusUsedAt: booking.visitedAt, bonusUsedBookingId: booking.id },
    });
  }
}

/** Отмена отметки визита (ошиблись кнопкой): возвращаем бонусы как было до неё. */
export async function revertVisitInReferrals(tx: Prisma.TransactionClient, bookingId: number): Promise<void> {
  await tx.referral.updateMany({
    where: { bonusUsedBookingId: bookingId },
    data: { bonusUsedAt: null, bonusUsedBookingId: null },
  });
  await tx.referral.updateMany({
    where: { grantedByBookingId: bookingId },
    data: { status: "pending", firstVisitAt: null, grantedByBookingId: null },
  });
}
