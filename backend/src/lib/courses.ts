import { CourseSubscription, Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "./httpError";
import { writeAudit } from "./audit";
import { courseValidityMonths } from "./discounts";
import { normalizePhone } from "./phone";

/**
 * Купленные курсы (CourseSubscription): курс создаётся на визите записи-покупки
 * (Booking.courseSessions > 1, первый сеанс сразу списан), следующие визиты клиента на ту же
 * услугу списывают по сеансу. Снятие отметки визита возвращает сеанс. Цены и сроки курсов —
 * в lib/discounts.ts.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** Курс для показа мастеру и клиенту: сколько списано, сколько осталось, до какого числа. */
export interface CourseInfo {
  id: number;
  serviceId: number;
  sessionsTotal: number;
  sessionsUsed: number;
  sessionsLeft: number;
  validUntil: Date;
  status: "active" | "completed";
  expired: boolean;
}

export function toCourseInfo(c: CourseSubscription, now = new Date()): CourseInfo {
  return {
    id: c.id,
    serviceId: c.serviceId,
    sessionsTotal: c.sessionsTotal,
    sessionsUsed: c.sessionsUsed,
    sessionsLeft: c.sessionsTotal - c.sessionsUsed,
    validUntil: c.validUntil,
    status: c.status,
    expired: c.validUntil < now,
  };
}

/** Можно ли списать с курса сеанс на визите в момент `at`. */
function isUsable(c: CourseSubscription, at: Date): boolean {
  return c.status === "active" && c.sessionsUsed < c.sessionsTotal && c.validUntil >= at;
}

/** Активные курсы клиентов по телефонам (с остатком и в сроке) — для пачки записей одним запросом. */
export async function usableCoursesByPhone(phones: string[], db: Db = prisma, at = new Date()) {
  const courses = await db.courseSubscription.findMany({
    where: { clientPhone: { in: phones.map(normalizePhone) }, status: "active", validUntil: { gte: at } },
    orderBy: { validUntil: "asc" },
  });
  return courses.filter((c) => isUsable(c, at));
}

/** Курс, с которого списать сеанс записи: та же услуга, тот же телефон; сначала тот, что истекает раньше. */
export function pickCourse(courses: CourseSubscription[], phone: string, serviceId: number): CourseSubscription | null {
  const p = normalizePhone(phone);
  return courses.find((c) => c.clientPhone === p && c.serviceId === serviceId) ?? null;
}

type VisitedBooking = {
  id: number;
  serviceId: number;
  courseSessions: number;
  coursePrice: Prisma.Decimal | null;
  client: { phone: string };
};

/** Визит записи-покупки: создаём курс, первый сеанс списан этим визитом. */
export async function createCourseOnVisit(tx: Prisma.TransactionClient, booking: VisitedBooking, visitedAt: Date) {
  const sessions = booking.courseSessions as 5 | 10;
  const validUntil = new Date(visitedAt);
  validUntil.setMonth(validUntil.getMonth() + courseValidityMonths(sessions));
  const course = await tx.courseSubscription.create({
    data: {
      clientPhone: normalizePhone(booking.client.phone),
      serviceId: booking.serviceId,
      sessionsTotal: sessions,
      sessionsUsed: 1,
      price: booking.coursePrice ?? 0,
      validUntil,
      sourceBookingId: booking.id,
    },
  });
  await tx.booking.update({ where: { id: booking.id }, data: { courseSubscriptionId: course.id } });
  return course;
}

/** Визит по курсу: списываем сеанс с подходящего курса клиента. */
export async function useCourseSessionOnVisit(tx: Prisma.TransactionClient, booking: VisitedBooking, visitedAt: Date) {
  const course = pickCourse(await usableCoursesByPhone([booking.client.phone], tx, visitedAt), booking.client.phone, booking.serviceId);
  if (!course) throw new HttpError(409, "У клиента нет активного курса на эту услугу", "NO_ACTIVE_COURSE");
  const sessionsUsed = course.sessionsUsed + 1;
  // Условие на прежний счётчик: два одновременных визита не спишут один и тот же последний сеанс
  const { count } = await tx.courseSubscription.updateMany({
    where: { id: course.id, sessionsUsed: course.sessionsUsed },
    data: { sessionsUsed, status: sessionsUsed >= course.sessionsTotal ? "completed" : "active" },
  });
  if (!count) throw new HttpError(409, "Курс только что изменился — обновите страницу", "COURSE_CHANGED");
  await tx.booking.update({ where: { id: booking.id }, data: { courseSubscriptionId: course.id } });
  return course;
}

/**
 * Снятие отметки визита: сеанс возвращается на курс. Если это визит-покупка — курс удаляется,
 * но только пока по нему не списано других сеансов (иначе сначала снимите те отметки).
 */
export async function revertVisitInCourses(tx: Prisma.TransactionClient, bookingId: number): Promise<void> {
  const booking = await tx.booking.findUnique({ where: { id: bookingId }, select: { courseSubscriptionId: true } });
  if (!booking?.courseSubscriptionId) return;
  const course = await tx.courseSubscription.findUniqueOrThrow({ where: { id: booking.courseSubscriptionId } });

  if (course.sourceBookingId === bookingId) {
    if (course.sessionsUsed > 1) {
      throw new HttpError(
        409,
        `На этом визите куплен курс, и по нему уже списано ${course.sessionsUsed - 1} сеанс(ов) — ` +
          "сначала снимите отметки тех визитов или верните ручные списания",
        "COURSE_IN_USE"
      );
    }
    await tx.booking.update({ where: { id: bookingId }, data: { courseSubscriptionId: null } });
    await tx.courseSubscription.delete({ where: { id: course.id } });
    return;
  }

  await tx.booking.update({ where: { id: bookingId }, data: { courseSubscriptionId: null } });
  await tx.courseSubscription.update({
    where: { id: course.id },
    data: { sessionsUsed: { decrement: 1 }, status: "active" },
  });
}

/**
 * Ручное списание (+1) или возврат (−1) сеанса мастером — например, сеанс прошёл без записи
 * в системе. Вернуть вручную можно только ручные списания: сеансы визитов возвращаются снятием
 * отметки визита, иначе визит остался бы «по курсу» без списанного сеанса.
 */
export async function adjustCourseSessions(params: { courseId: number; delta: 1 | -1; actor: string }) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM course_subscriptions WHERE id = ${params.courseId} FOR UPDATE`;
    if (!rows[0]) throw new HttpError(404, "Курс не найден", "COURSE_NOT_FOUND");
    const course = await tx.courseSubscription.findUniqueOrThrow({ where: { id: params.courseId } });
    const sessionsUsed = course.sessionsUsed + params.delta;
    if (sessionsUsed > course.sessionsTotal) {
      throw new HttpError(409, "Все сеансы курса уже списаны", "COURSE_EXHAUSTED");
    }
    if (params.delta < 0) {
      const byVisits = await tx.booking.count({ where: { courseSubscriptionId: course.id } });
      if (sessionsUsed < byVisits) {
        throw new HttpError(
          409,
          "Ручных списаний нет: сеансы по визитам возвращаются снятием отметки «Клиент пришёл»",
          "NO_MANUAL_USAGE"
        );
      }
    }
    const updated = await tx.courseSubscription.update({
      where: { id: course.id },
      data: { sessionsUsed, status: sessionsUsed >= course.sessionsTotal ? "completed" : "active" },
    });
    await writeAudit(tx, {
      entityType: "course",
      entityId: course.id,
      action: params.delta > 0 ? "session_used_manually" : "session_returned_manually",
      actor: params.actor,
      details: { sessionsUsed },
    });
    return toCourseInfo(updated);
  });
}

/** «до 20.01.2027» — дата окончания курса по Москве. */
export function formatCourseDate(d: Date): string {
  return d.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });
}
