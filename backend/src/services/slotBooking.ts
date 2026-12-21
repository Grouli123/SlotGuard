import {confirmInvite} from "./invitations";
import {safeError} from "../lib/processSafety";
import { Channel, Prisma, SlotStatus } from "@prisma/client";
import { prisma } from "../db";
import { config } from "../config";
import { HttpError } from "../lib/httpError";
import { writeAudit } from "../lib/audit";
import { notify } from "../lib/notify";
import {
  CourseSessions,
  VisitDiscountKind,
  applyVisitToReferrals,
  coursePrice,
  discountInfoForBookings,
  registerReferral,
  revertVisitInReferrals,
} from "../lib/discounts";
import { normalizePhone } from "../lib/phone";
import { assertAccountLimits, assertNotBlocked } from "../lib/antiSpam";
import { createCourseOnVisit, revertVisitInCourses, toCourseInfo, useCourseSessionOnVisit } from "../lib/courses";

const bookingInclude = { client: true, service: true } as const;

type PrismaLike = { master: { findFirst: typeof prisma.master.findFirst } };

/** Мастер по умолчанию (бизнес однопользовательский — админ обычно не выбирает мастера). */
async function resolveMasterId(db: PrismaLike, masterId?: number): Promise<number> {
  if (masterId) return masterId;
  const master = await db.master.findFirst({ where: { isActive: true }, orderBy: { id: "asc" } });
  if (!master) throw new HttpError(500, "No active master configured", "NO_MASTER");
  return master.id;
}

/** Блокирует строку мастера на время транзакции — сериализует конкурентные брони одного мастера. */
export async function lockMaster(tx: Prisma.TransactionClient, masterId: number): Promise<void> {
  const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM masters WHERE id = ${masterId} FOR UPDATE`;
  if (!rows[0]) throw new HttpError(404, "Master not found", "MASTER_NOT_FOUND");
}

/**
 * Проверяет, что интервал [startAt, endAt) (сеанс услуги) целиком помещается в одно
 * свободное окно доступности мастера с учётом буферов (переодевание/душ/отдых из config)
 * и не пересекается (с учётом буферов) ни с одной активной бронью того же мастера.
 * Вызывается ВНУТРИ транзакции, после lockMaster — иначе не защищает от гонки.
 */
async function assertSlotAvailable(
  tx: Prisma.TransactionClient,
  params: { masterId: number; startAt: Date; endAt: Date; excludeBookingId?: number }
): Promise<void> {
  const pre = config.bookingPreBufferMinutes * 60_000;
  const post = config.bookingPostBufferMinutes * 60_000;
  const occupiedFrom = new Date(params.startAt.getTime() - pre);
  const occupiedUntil = new Date(params.endAt.getTime() + post);

  const coveringWindow = await tx.timeSlot.findFirst({
    where: {
      masterId: params.masterId,
      status: "free",
      startAt: { lte: occupiedFrom },
      endAt: { gte: occupiedUntil },
    },
  });
  if (!coveringWindow) {
    throw new HttpError(409, "Это время недоступно для записи", "OUTSIDE_AVAILABILITY");
  }

  const conflict = await tx.booking.findFirst({
    where: {
      masterId: params.masterId,
      status: { in: ["pending_confirmation", "confirmed"] },
      ...(params.excludeBookingId ? { id: { not: params.excludeBookingId } } : {}),
      // existing.endAt + post > occupiedFrom  &&  existing.startAt - pre < occupiedUntil
      endAt: { gt: new Date(occupiedFrom.getTime() - post) },
      startAt: { lt: new Date(occupiedUntil.getTime() + pre) },
    },
    select: { id: true },
  });
  if (conflict) {
    throw new HttpError(409, "Slot is no longer available", "SLOT_TAKEN");
  }
}

/** Самое раннее время начала, на которое клиент может записаться сам: сейчас + запас из config. */
function earliestClientStart(): Date {
  return new Date(Date.now() + config.bookingMinLeadMinutes * 60_000);
}

/**
 * Клиентская запись (сайт/боты) не может начинаться в прошлом или ближе запаса — даже если
 * время пришло не из /api/slots (устаревшая страница, бот с выбранным утром, прямой запрос).
 */
function assertClientLeadTime(startAt: Date): void {
  if (startAt < earliestClientStart()) {
    throw new HttpError(
      409,
      `Записаться можно не позже чем за ${config.bookingMinLeadMinutes} мин до начала`,
      "START_TOO_SOON"
    );
  }
}

/**
 * Кандидаты времени начала внутри уже отфильтрованных окон/броней одного дня.
 * notBefore — отбросить начала раньше этого момента (прошедшее время для клиентов).
 */
function computeStartsForWindows(
  windows: { startAt: Date; endAt: Date }[],
  bookings: { startAt: Date; endAt: Date }[],
  durationMinutes: number,
  notBefore?: Date
): Date[] {
  const minStart = notBefore?.getTime() ?? -Infinity;
  const pre = config.bookingPreBufferMinutes * 60_000;
  const post = config.bookingPostBufferMinutes * 60_000;
  const step = config.bookingSlotStepMinutes * 60_000;
  const durationMs = durationMinutes * 60_000;

  const results: Date[] = [];
  for (const win of windows) {
    const winStart = win.startAt.getTime();
    const winEnd = win.endAt.getTime();
    let cursor = winStart;
    while (cursor + durationMs <= winEnd) {
      const start = cursor;
      const end = cursor + durationMs;
      const occFrom = start - pre;
      const occUntil = end + post;
      const fitsWindow = occFrom >= winStart && occUntil <= winEnd;
      if (fitsWindow && start >= minStart) {
        const overlaps = bookings.some((b) => {
          const bStart = b.startAt.getTime();
          const bEnd = b.endAt.getTime();
          return occFrom < bEnd + post && occUntil > bStart - pre;
        });
        if (!overlaps) results.push(new Date(start));
      }
      cursor += step;
    }
  }
  return results;
}

/**
 * Клиент бронирует конкретное время сам (сайт/telegram/vk/max). Раньше выбирал готовый
 * слот из сетки; теперь передаёт время начала процедуры — интервал (с буферами) проверяется
 * на пересечения на лету (см. assertSlotAvailable).
 */
export async function createClientBooking(params: {
  channel: Channel;
  serviceId: number;
  masterId?: number;
  startAt: Date;
  clientName: string;
  clientPhone: string;
  telegramId?: string;
  vkId?: string;
  maxId?: string;
  idempotencyKey?: string;
  policyAccepted?: boolean;
  /** Код пригласившего по программе «Приведи друга» — регистрируется только для нового клиента. */
  referralCode?: string;
  /** 1 — разовый сеанс (по умолчанию), 5 или 10 — заявка на курс; запись — его первый сеанс. */
  courseSessions?: CourseSessions;
}) {
  // По телефону узнаём клиента (первый визит, «Приведи друга») — «8 953…» и «+7 953…» один человек
  params = {
    ...params,
    clientPhone: normalizePhone(params.clientPhone),

  };
  // Повтор того же запроса (двойной клик, ретрай сети) возвращает уже созданную запись — но
  // только автору: ключ мог быть угадан (раньше виджет строил его из услуги и времени), и без
  // этой сверки чужой запрос с тем же ключом получил бы запись другого клиента.
  const replayOf = (existing: Prisma.BookingGetPayload<{ include: typeof bookingInclude }>) => {
    const sender=params.telegramId ?? params.vkId ?? params.maxId ?? null;
    if (existing.channel !== params.channel || existing.client.phone !== params.clientPhone ||
        existing.channelUserId !== sender || existing.serviceId !== params.serviceId ||
        existing.startAt.getTime() !== params.startAt.getTime()) {
      throw new HttpError(409, "Idempotency key already used", "IDEMPOTENCY_KEY_REUSED");
    }
    return { ...existing, referral: existing.inviteResult };
  };

  if (params.idempotencyKey) {
    const existing = await prisma.booking.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
      include: bookingInclude,
    });
    if (existing) return replayOf(existing);
  }

  assertClientLeadTime(params.startAt);

  try {
    const booking = await prisma.$transaction(async (tx) => {
      const service = await tx.service.findUnique({ where: { id: params.serviceId } });
      if (!service || !service.isActive) {
        throw new HttpError(404, "Service not found", "SERVICE_NOT_FOUND");
      }

      const masterId = await resolveMasterId(tx, params.masterId);
      await lockMaster(tx, masterId);
      if (params.idempotencyKey) {
        const previous=await tx.booking.findUnique({where:{idempotencyKey:params.idempotencyKey},include:bookingInclude});
        if (previous) throw new HttpError(409,"Concurrent request","BOOKING_REPLAY");
      }

      // Ложные заявки: чёрный список и лимиты на аккаунт мессенджера (lib/antiSpam.ts) — до проверки
      // времени, чтобы заблокированный не узнавал по ответам, какое время занято
      const channelUserId = params.telegramId ?? params.vkId ?? params.maxId ?? null;
      await assertNotBlocked(tx, params.clientPhone, params.channel, channelUserId);
      await assertAccountLimits(tx, params.channel, channelUserId);

      const startAt = params.startAt;
      const endAt = new Date(startAt.getTime() + service.durationMinutes * 60_000);
      await assertSlotAvailable(tx, { masterId, startAt, endAt });
      const courseSessions = params.courseSessions ?? 1;

      const pendingCount = await tx.booking.count({
        where: { status: "pending_confirmation", client: { phone: params.clientPhone } },
      });
      if (pendingCount >= config.maxPendingBookingsPerPhone) {
        throw new HttpError(
          429,
          "Too many pending bookings for this phone number",
          "TOO_MANY_PENDING"
        );
      }

      // Never attach an unverified submission to another person's profile.
      const client = await tx.client.create({data:{
        name:params.clientName,phone:params.clientPhone,
        policyAcceptedAt:params.policyAccepted ? new Date() : null
      }});
      const expiresAt = pendingExpiresAt(startAt);

      const created = await tx.booking.create({
        data: {
          masterId,
          startAt,
          endAt,
          clientId: client.id,
          serviceId: params.serviceId,
          channel: params.channel,
          status: "pending_confirmation",
          expiresAt,
          idempotencyKey: params.idempotencyKey,
          channelUserId: params.telegramId ?? params.vkId ?? params.maxId ?? null,
          courseSessions,
          // Цену курса считаем здесь, от цены услуги в БД, — не доверяем сумме от клиента.
          coursePrice:
            courseSessions === 1
              ? null
              : coursePrice(Number(service.price), service.category, courseSessions),
        },
        include: bookingInclude,
      });

      await writeAudit(tx, {
        entityType: "booking",
        entityId: created.id,
        action: "created_pending",
        actor: `client:${params.channel}`,
        details: { masterId, startAt, serviceId: params.serviceId, courseSessions },
      });

      if (params.policyAccepted) {
        const version=await tx.legalVersion.findUniqueOrThrow({where:{id:"consent-2"}});
        await tx.consentEvent.create({data:{at:new Date(),clientId:client.id,bookingId:created.id,kind:"processing",
          version:version.id,hash:version.sha256,channel:params.channel,status:"given",
          action:params.channel==="site"?"checkbox_submit":"button_submit"}});
      }
      let result: string|null=null;
      if(params.referralCode) {
        const owner=await tx.client.findFirst({where:{inviteCode:params.referralCode,erasedAt:null},
          select:{phone:true}});
        if(!owner)result="REFERRER_NOT_CLIENT";
        else {
          const outcome=await registerReferral(owner.phone,params.clientPhone,tx);
          result=outcome.ok?"accepted":outcome.reason;
          if(!outcome.ok && outcome.reason==="ALREADY_REGISTERED"){
            const prior=await tx.referral.findUnique({where:{refereePhone:params.clientPhone}});
            if(prior?.status==="pending" && prior.referrerPhone===owner.phone)result="accepted";
          }
        }
        await tx.booking.update({where:{id:created.id},data:{inviteResult:result}});
      }
      return {...created,inviteResult:result,referral:result};
    });
    await notify.newPendingBooking(booking);
    return booking;
  } catch (err) {
    if ((err instanceof HttpError && err.code==="BOOKING_REPLAY") || (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) {
      // Гонка по idempotencyKey — вторая параллельная попытка того же запроса.
      if (params.idempotencyKey) {
        const existing = await prisma.booking.findUnique({
          where: { idempotencyKey: params.idempotencyKey },
          include: bookingInclude,
        });
        if (existing) return replayOf(existing);
      }
    }
    throw err;
  }
}

const CHANNEL_CLIENT_FIELD = { telegram: "telegramId", vk: "vkId", max: "maxId" } as const;

async function linkChannelToClient(
  tx: Prisma.TransactionClient,
  booking: { channel: Channel; channelUserId: string | null; clientId: number }
) {
  const field = CHANNEL_CLIENT_FIELD[booking.channel as keyof typeof CHANNEL_CLIENT_FIELD];
  if (!field || !booking.channelUserId) return;
  await tx.client.updateMany({
    where: { id: booking.clientId, [field]: null },
    data: { [field]: booking.channelUserId },
  });
}

export async function confirmBooking(params: {
  bookingId: number;
  adminId: number | null;
  actor: string;
  verified?: boolean;
}) {
  const booking = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot confirm`);
    }

    // Мастер подтверждает запись звонком на телефон клиента — значит, чат, из которого её
    // создали, действительно принадлежит владельцу телефона: привязываем мессенджер к клиенту
    // (история, курсы, уведомления). Уже привязанный другой чат не перезаписываем.
    await linkChannelToClient(tx, existing);

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: {
        status: "confirmed",
        confirmedAt: new Date(),
        confirmedBy: params.adminId ?? undefined,
        expiresAt: null,
      },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "confirmed",
      actor: params.actor,
    });

    if(params.verified && params.adminId)await confirmInvite(tx,updated,params.adminId);
    return updated;
  });

  await notify.bookingConfirmed(booking);
  return booking;
}

/** Смена услуги у существующей записи. Пересчитывает конец сеанса и проверяет, что новая
 * длительность по-прежнему не пересекается с соседними бронями (иначе — 409, сначала перенести). */
export async function updateBookingService(params: {
  bookingId: number;
  serviceId: number;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id=${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.visitedAt) throw new HttpError(409,"Сначала снимите отметку визита","ALREADY_VISITED");
    if (existing.status !== "pending_confirmation" && existing.status !== "confirmed") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot edit`);
    }

    const service = await tx.service.findUnique({ where: { id: params.serviceId } });
    if (!service || !service.isActive) throw new HttpError(404, "Service not found");

    await lockMaster(tx, existing.masterId);
    const endAt = new Date(existing.startAt.getTime() + service.durationMinutes * 60_000);
    await assertSlotAvailable(tx, {
      masterId: existing.masterId,
      startAt: existing.startAt,
      endAt,
      excludeBookingId: existing.id,
    });

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { serviceId: params.serviceId, endAt },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "service_changed",
      actor: params.actor,
      details: { oldServiceId: existing.serviceId, newServiceId: params.serviceId },
    });

    return updated;
  });
}

export async function rejectBooking(params: {
  bookingId: number;
  actor: string;
  reason?: string;
}) {
  const booking = await prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot reject`);
    }

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: {
        status: "cancelled",
        cancelReason: params.reason ?? "Отклонено администратором",
        expiresAt: null,
      },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "rejected",
      actor: params.actor,
      details: { reason: params.reason },
    });

    return updated;
  });

  await notify.bookingRejected(booking);
  return booking;
}

/** Отмена записи администратором — работает и для confirmed, не только для pending. */
export async function adminCancelBooking(params: {
  bookingId: number;
  actor: string;
  reason?: string;
}) {
  const booking = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id=${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.visitedAt) throw new HttpError(409,"Сначала снимите отметку визита","ALREADY_VISITED");
    if (existing.status !== "pending_confirmation" && existing.status !== "confirmed") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot cancel`);
    }

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: {
        status: "cancelled",
        cancelReason: params.reason ?? "Отменено администратором",
        expiresAt: null,
      },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "cancelled_by_admin",
      actor: params.actor,
      details: { reason: params.reason },
    });

    return updated;
  });

  await notify.bookingCancelled(booking);
  return booking;
}

/** Полное удаление записи из БД — для чистки тестовых/мусорных данных, не бизнес-операция. */
export async function deleteBooking(params: { bookingId: number; actor: string }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");

    // Удаление отмеченного визита по курсу возвращает сеанс (запись-покупку не удалить, пока курс в ходу)
    await revertVisitInCourses(tx, existing.id);
    await tx.booking.delete({ where: { id: existing.id } });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "deleted",
      actor: params.actor,
    });
  });
}

/** Клиент отменяет собственную ещё не подтверждённую запись. */
export async function cancelBookingByClient(params: { bookingId: number; phone: string }) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({
      where: { id: params.bookingId },
      include: { client: true },
    });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (normalizePhone(existing.client.phone) !== normalizePhone(params.phone)) {
      throw new HttpError(403, "Phone number does not match booking owner");
    }
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot cancel`);
    }

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { status: "cancelled", cancelReason: "Отменено клиентом", expiresAt: null },
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "cancelled_by_client",
      actor: "client:site",
    });

    return updated;
  });
}

/**
 * Отмена собственной записи по идентификатору в канале (Telegram/VK/MAX), без сверки
 * телефона — используется кнопкой «Отменить» в списке активных записей бота.
 */
export async function cancelBookingByExternalId(params: {
  bookingId: number;
  channel: Channel;
  externalId: string;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({
      where: { id: params.bookingId },
      include: { client: true },
    });
    if (!existing) throw new HttpError(404, "Booking not found");

    const createdFromThisChat = existing.channel === params.channel && existing.channelUserId === params.externalId;
    if (!createdFromThisChat) {
      throw new HttpError(403, "Not the owner of this booking");
    }
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot cancel`);
    }

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { status: "cancelled", cancelReason: "Отменено клиентом", expiresAt: null },
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "cancelled_by_client",
      actor: `client:${params.channel}`,
    });

    return updated;
  });
}

/** Записи клиента по идентификатору в канале — для «Истории записей» / «Активных записей» в боте. */
export async function listClientBookings(params: {
  channel: Channel;
  externalId: string;
  activeOnly?: boolean;
}) {
  if (!["telegram", "vk", "max"].includes(params.channel)) return [];

  return prisma.booking.findMany({
    where: {
      channel:params.channel,channelUserId:params.externalId,
      ...(params.activeOnly ? { status: { in: ["pending_confirmation", "confirmed"] } } : {}),
    },
    include: { service: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
}

/** Действующие курсы клиента (остались сеансы, срок не истёк) — «Активные записи» в боте. */
export async function listClientCourses(params: { channel: Channel; externalId: string }) {
  if (!["telegram","vk","max"].includes(params.channel)) return [];
  const courses = await prisma.courseSubscription.findMany({
    where: {
      sourceBookingId: { in:(await prisma.booking.findMany({where:{channel:params.channel,channelUserId:params.externalId},select:{id:true}})).map(b=>b.id) },
      status: "active",
      validUntil: { gte: new Date() },
    },
    include: { service: { select: { name: true } } },
    orderBy: { validUntil: "asc" },
  });
  return courses.map((c) => ({ ...toCourseInfo(c), service: c.service }));
}

/**
 * Администратор бронирует по телефонному звонку клиента — сразу подтверждено.
 * Проверки «не в прошлом» (assertClientLeadTime) здесь сознательно нет: мастер может внести
 * запись задним числом (клиент пришёл без записи) — то же для rescheduleBooking.
 */
export async function manualBooking(params: {
  adminId: number;
  actor: string;
  masterId?: number;
  serviceId: number;
  startAt: Date;
  clientName: string;
  clientPhone: string;
  requestedInvitation?:string;
}) {
  params = { ...params, clientPhone: normalizePhone(params.clientPhone) };
  return prisma.$transaction(async (tx) => {
    const service = await tx.service.findUnique({ where: { id: params.serviceId } });
    if (!service || !service.isActive) throw new HttpError(404, "Service not found");

    const masterId = await resolveMasterId(tx, params.masterId);
    await lockMaster(tx, masterId);

    const startAt = params.startAt;
    const endAt = new Date(startAt.getTime() + service.durationMinutes * 60_000);
    await assertSlotAvailable(tx, { masterId, startAt, endAt });

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
    const client=await tx.client.create({data:{name:params.clientName,phone:params.clientPhone}});
    const booking = await tx.booking.create({
      data: {
        masterId,
        startAt,
        endAt,
        clientId: client.id,
        serviceId: params.serviceId,
        channel: "phone",
        status: "confirmed",
        confirmedAt: new Date(),
        confirmedBy: params.adminId,
      },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: booking.id,
      action: "manual_booking",
      actor: params.actor,
      details: { masterId, startAt },
    });

    if(params.requestedInvitation){
      const owner=await tx.client.findFirst({where:{inviteCode:params.requestedInvitation,erasedAt:null},select:{phone:true}});
      const accepted=owner && await registerReferral(owner.phone,params.clientPhone,tx);
      const applied=accepted?.ok===true;
      await tx.booking.update({where:{id:booking.id},data:{inviteResult:applied?"accepted":"REFERRER_NOT_CLIENT"}});
      await tx.privacyLog.create({data:{actor:params.adminId,subject:client.id,event:"friend_code_requested",counts:{booking:booking.id,applied}}});
      return {...booking,inviteResult:applied?"accepted":"REFERRER_NOT_CLIENT"};
    }
    return booking;
  });
}

/**
 * Переносит существующую запись на другое время (используется, например, при
 * перетаскивании карточки записи в календаре админ-панели). Блокирует строку мастера
 * на время проверки, чтобы исключить гонку с параллельным бронированием того же времени.
 */
export async function rescheduleBooking(params: {
  bookingId: number;
  targetStartAt: Date;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id=${params.bookingId} FOR UPDATE`;
    const booking = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!booking) throw new HttpError(404, "Booking not found");
    if (booking.visitedAt) throw new HttpError(409,"Сначала снимите отметку визита","ALREADY_VISITED");
    if (booking.status !== "pending_confirmation" && booking.status !== "confirmed") {
      throw new HttpError(409, `Booking is in status ${booking.status}, cannot reschedule`);
    }
    if (booking.startAt.getTime() === params.targetStartAt.getTime()) {
      throw new HttpError(400, "Booking is already at this time");
    }

    await lockMaster(tx, booking.masterId);

    const service = await tx.service.findUnique({ where: { id: booking.serviceId } });
    if (!service) throw new HttpError(404, "Service not found");

    // Перенос делает только мастер из админки — прошлое время разрешено (см. manualBooking).
    const endAt = new Date(params.targetStartAt.getTime() + service.durationMinutes * 60_000);
    await assertSlotAvailable(tx, {
      masterId: booking.masterId,
      startAt: params.targetStartAt,
      endAt,
      excludeBookingId: booking.id,
    });

    const updated = await tx.booking.update({
      where: { id: booking.id },
      data: { startAt: params.targetStartAt, endAt, reminderSentAt:null },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: booking.id,
      action: "rescheduled",
      actor: params.actor,
      details: { fromStartAt: booking.startAt, toStartAt: params.targetStartAt },
    });

    return updated;
  });
}

export async function checkClosure(tx: Prisma.TransactionClient, masterId: number, from: Date, to: Date) {
  const booking = await tx.booking.findFirst({
    where: {
      masterId,
      status: { in: ["pending_confirmation", "confirmed"] },
      startAt: { lt: new Date(+to + config.bookingPreBufferMinutes * 60000) },
      endAt: { gt: new Date(+from - config.bookingPostBufferMinutes * 60000) },
    },
    select: { id: true },
  });
  if (booking) throw new HttpError(409, "Есть запись или её буфер. Сначала перенесите запись.", "BOOKING_CONFLICT");
}

async function checkOpening(tx: Prisma.TransactionClient, masterId: number, startAt: Date, endAt: Date) {
  if (await tx.scheduleClosure.findFirst({ where: { masterId, startAt: { lt: endAt }, endAt: { gt: startAt } } })) {
    throw new HttpError(409, "Сначала снимите исключение в управлении расписанием", "SCHEDULE_CLOSED");
  }
}

/**
 * Блокировка диапазона времени вручную (обед, выходной) внутри свободного окна —
 * дробит покрывающее окно на 0–2 оставшихся свободных окна вокруг заблокированного куска.
 */
export async function blockRange(params: {
  actor: string;
  masterId: number;
  from: Date;
  to: Date;
  reason?: string;
}) {
  return prisma.$transaction(async (tx) => {
    if (params.to <= params.from) {
      throw new HttpError(400, "Некорректный диапазон времени");
    }

    await lockMaster(tx, params.masterId);
    await checkClosure(tx, params.masterId, params.from, params.to);
    const rows = await tx.$queryRaw<
      { id: number; start_at: Date; end_at: Date; status: SlotStatus }[]
    >`
      SELECT id, start_at, end_at, status FROM time_slots
      WHERE master_id = ${params.masterId} AND start_at <= ${params.from} AND end_at >= ${params.to}
      FOR UPDATE
    `;
    const covering = rows[0];
    if (!covering || covering.status !== "free") {
      throw new HttpError(409, "Этот диапазон недоступен для блокировки", "RANGE_NOT_FREE");
    }

    await tx.timeSlot.delete({ where: { id: covering.id } });

    const pieces: { startAt: Date; endAt: Date; status: SlotStatus }[] = [];
    if (covering.start_at.getTime() < params.from.getTime()) {
      pieces.push({ startAt: covering.start_at, endAt: params.from, status: "free" });
    }
    pieces.push({ startAt: params.from, endAt: params.to, status: "blocked_manual" });
    if (params.to.getTime() < covering.end_at.getTime()) {
      pieces.push({ startAt: params.to, endAt: covering.end_at, status: "free" });
    }

    for (const piece of pieces) {
      await tx.timeSlot.create({
        data: { masterId: params.masterId, startAt: piece.startAt, endAt: piece.endAt, status: piece.status },
      });
    }

    await writeAudit(tx, {
      entityType: "time_slot",
      entityId: covering.id,
      action: "blocked_manual",
      actor: params.actor,
      details: { from: params.from, to: params.to, reason: params.reason },
    });

    return pieces;
  });
}

/** Снятие ручной блокировки — сливает освобождённый диапазон с соседними свободными окнами. */
export async function unblockRange(params: { actor: string; windowId: number }) {
  return prisma.$transaction(async (tx) => {
    const window = await tx.timeSlot.findUnique({ where: { id: params.windowId } });
    if (!window) throw new HttpError(404, "Window not found");
    if (window.status !== "blocked_manual") {
      throw new HttpError(409, "Slot is not blocked");
    }

    await lockMaster(tx, window.masterId);
    await checkOpening(tx, window.masterId, window.startAt, window.endAt);
    const neighbors = await tx.timeSlot.findMany({
      where: {
        masterId: window.masterId,
        status: "free",
        OR: [{ endAt: window.startAt }, { startAt: window.endAt }],
      },
    });

    let start = window.startAt;
    let end = window.endAt;
    for (const n of neighbors) {
      if (n.endAt.getTime() === start.getTime()) start = n.startAt;
      if (n.startAt.getTime() === end.getTime()) end = n.endAt;
    }

    await tx.timeSlot.delete({ where: { id: window.id } });
    for (const n of neighbors) {
      await tx.timeSlot.delete({ where: { id: n.id } });
    }

    const merged = await tx.timeSlot.create({
      data: { masterId: window.masterId, startAt: start, endAt: end, status: "free" },
    });

    await writeAudit(tx, {
      entityType: "time_slot",
      entityId: merged.id,
      action: "unblocked",
      actor: params.actor,
    });

    return merged;
  });
}

/** Полное удаление окна доступности из сетки (ошибочно сгенерированное/тестовое). Брони
 * больше не ссылаются на окна напрямую, поэтому ограничений по истории записей нет. */
export async function deleteSlot(params: { slotId: number; actor: string }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.timeSlot.findUnique({ where: { id: params.slotId } });
    if (!existing) throw new HttpError(404, "Slot not found");

    await lockMaster(tx, existing.masterId);
    await checkClosure(tx, existing.masterId, existing.startAt, existing.endAt);
    await tx.timeSlot.delete({ where: { id: params.slotId } });

    await writeAudit(tx, {
      entityType: "time_slot",
      entityId: params.slotId,
      action: "deleted",
      actor: params.actor,
    });
  });
}

/** Фоновая задача: находит просроченные неподтверждённые записи и освобождает их. */
/**
 * Срок подтверждения заявки: TTL с момента создания, но не позже чем за
 * pendingCancelBeforeStartMinutes до визита (и не позже самого визита).
 */
export function pendingExpiresAt(startAt: Date, now = new Date()): Date {
  const byTtl = now.getTime() + config.pendingConfirmationTtlMinutes * 60_000;
  const beforeStart = startAt.getTime() - config.pendingCancelBeforeStartMinutes * 60_000;
  return new Date(Math.min(byTtl, Math.max(beforeStart, Math.min(now.getTime() + 10 * 60_000, startAt.getTime()))));
}

function cancelBeforeStartDeadline(): Date {
  return new Date(Date.now() + config.pendingCancelBeforeStartMinutes * 60_000);
}

export async function autoCancelExpired(): Promise<number> {
  // Второе условие — заявки со старым сроком (созданные до этого правила) и созданные мастером
  const expired = await prisma.booking.findMany({
    where: {
      status: "pending_confirmation",
      OR: [{ expiresAt: { lt: new Date() } }, { startAt: { lt: cancelBeforeStartDeadline() } }],
    },
    select: { id: true },
  });

  let cancelled = 0;
  for (const { id } of expired) {
    try {
      const booking = await prisma.$transaction(async (tx) => {
        const existing = await tx.booking.findUnique({ where: { id } });
        if (!existing || existing.status !== "pending_confirmation") return null;
        const due =
          (existing.expiresAt && existing.expiresAt <= new Date()) || existing.startAt < cancelBeforeStartDeadline();
        if (!due) return null;

        const updated = await tx.booking.update({
          where: { id: existing.id },
          data: {
            status: "cancelled",
            cancelReason: "Не подтверждено вовремя (авто-отмена)",
            expiresAt: null,
          },
          include: bookingInclude,
        });

        await writeAudit(tx, {
          entityType: "booking",
          entityId: existing.id,
          action: "auto_cancelled",
          actor: "system:scheduler",
        });

        return updated;
      });

      if (booking) {
        cancelled += 1;
        await notify.bookingAutoCancelled(booking);
      }
    } catch (err) {
      safeError("slotBooking");
    }
  }

  return cancelled;
}

/**
 * Свободные времена начала процедуры на дату под конкретную услугу (с учётом буферов).
 * По умолчанию — для клиентов: без прошедшего времени и ближе запаса bookingMinLeadMinutes.
 * includePast — для админки (мастер может перенести запись задним числом).
 */
export async function findAvailableStartTimes(params: {
  masterId?: number;
  date: string; // YYYY-MM-DD
  serviceId: number;
  includePast?: boolean;
}): Promise<Date[]> {
  const service = await prisma.service.findUnique({ where: { id: params.serviceId } });
  if (!service || !service.isActive) throw new HttpError(404, "Service not found", "SERVICE_NOT_FOUND");

  const masterId = await resolveMasterId(prisma, params.masterId);

  const dayStart = new Date(`${params.date}T00:00:00`);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);

  const [windows, bookings] = await Promise.all([
    prisma.timeSlot.findMany({
      where: { masterId, status: "free", startAt: { lt: dayEnd }, endAt: { gt: dayStart } },
      orderBy: { startAt: "asc" },
    }),
    prisma.booking.findMany({
      where: {
        masterId,
        status: { in: ["pending_confirmation", "confirmed"] },
        startAt: { lt: dayEnd },
        endAt: { gt: dayStart },
      },
      select: { startAt: true, endAt: true },
    }),
  ]);

  return computeStartsForWindows(
    windows,
    bookings,
    service.durationMinutes,
    params.includePast ? undefined : earliestClientStart()
  );
}

/**
 * Сколько валидных времён начала есть на каждую дату в диапазоне — используется
 * date-strip в ботах (Telegram/VK), чтобы показывать кликабельными только дни, где
 * реально можно записаться на выбранную услугу.
 */
export async function getAvailabilityCounts(params: {
  masterId?: number;
  from: Date;
  to: Date;
  serviceId: number;
}): Promise<Record<string, number>> {
  const service = await prisma.service.findUnique({ where: { id: params.serviceId } });
  if (!service || !service.isActive) throw new HttpError(404, "Service not found", "SERVICE_NOT_FOUND");

  const masterId = await resolveMasterId(prisma, params.masterId);

  const [windows, bookings] = await Promise.all([
    prisma.timeSlot.findMany({
      where: { masterId, status: "free", startAt: { lt: params.to }, endAt: { gt: params.from } },
      orderBy: { startAt: "asc" },
    }),
    prisma.booking.findMany({
      where: {
        masterId,
        status: { in: ["pending_confirmation", "confirmed"] },
        startAt: { lt: params.to },
        endAt: { gt: params.from },
      },
      select: { startAt: true, endAt: true },
    }),
  ]);

  const notBefore = earliestClientStart();
  const result: Record<string, number> = {};
  const cursorDay = new Date(params.from);
  cursorDay.setHours(0, 0, 0, 0);
  while (cursorDay < params.to) {
    const dayStart = new Date(cursorDay);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
    const dayWindows = windows.filter((w) => w.startAt < dayEnd && w.endAt > dayStart);
    const dayBookings = bookings.filter((b) => b.startAt < dayEnd && b.endAt > dayStart);
    const starts = computeStartsForWindows(dayWindows, dayBookings, service.durationMinutes, notBefore);
    if (starts.length > 0) {
      const iso = `${dayStart.getFullYear()}-${String(dayStart.getMonth() + 1).padStart(2, "0")}-${String(
        dayStart.getDate()
      ).padStart(2, "0")}`;
      result[iso] = starts.length;
    }
    cursorDay.setDate(cursorDay.getDate() + 1);
  }
  return result;
}

/** Создаёт одно окно доступности мастера на день (без привязки к услуге). */
export async function generateAvailabilityWindow(params: {
  masterId: number;
  date: string; // YYYY-MM-DD
  workStart: string; // "10:00"
  workEnd: string; // "19:00"
}) {
  const [startH, startM] = params.workStart.split(":").map(Number);
  const [endH, endM] = params.workEnd.split(":").map(Number);

  const dayStart = new Date(`${params.date}T00:00:00`);
  const startAt = new Date(dayStart);
  startAt.setHours(startH, startM, 0, 0);
  const endAt = new Date(dayStart);
  endAt.setHours(endH, endM, 0, 0);

  if (endAt <= startAt) {
    throw new HttpError(400, "Конец рабочего дня должен быть позже начала");
  }

  return prisma.$transaction(async (tx) => {
    await lockMaster(tx, params.masterId);
    await checkOpening(tx, params.masterId, startAt, endAt);
    const overlapping = await tx.timeSlot.findFirst({
      where: { masterId: params.masterId, startAt: { lt: endAt }, endAt: { gt: startAt } },
    });
    if (overlapping) {
      throw new HttpError(409, "На это время уже есть окно доступности", "WINDOW_OVERLAP");
    }

    return tx.timeSlot.create({
      data: { masterId: params.masterId, startAt, endAt, status: "free" },
    });
  });
}

/**
 * Дни в диапазоне, где у мастера вообще есть открытое окно доступности — без привязки к
 * услуге (используется первым шагом сценария бота/виджета: «на какой день хотите записаться»,
 * до того как клиент решил, на какую услугу). Не учитывает буферы/длительность — это лишь
 * «весь день свободен или нет», а не «есть ли реально время на конкретную процедуру».
 */
export async function getAvailabilityDayFlags(params: {
  masterId?: number;
  from: Date;
  to: Date;
}): Promise<Record<string, boolean>> {
  const masterId = await resolveMasterId(prisma, params.masterId);

  const windows = await prisma.timeSlot.findMany({
    where: { masterId, status: "free", startAt: { lt: params.to }, endAt: { gt: params.from } },
    select: { startAt: true, endAt: true },
  });

  const result: Record<string, boolean> = {};
  const cursorDay = new Date(params.from);
  cursorDay.setHours(0, 0, 0, 0);
  while (cursorDay < params.to) {
    const dayStart = new Date(cursorDay);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);
    const hasWindow = windows.some((w) => w.startAt < dayEnd && w.endAt > dayStart);
    if (hasWindow) {
      const iso = `${dayStart.getFullYear()}-${String(dayStart.getMonth() + 1).padStart(2, "0")}-${String(
        dayStart.getDate()
      ).padStart(2, "0")}`;
      result[iso] = true;
    }
    cursorDay.setDate(cursorDay.getDate() + 1);
  }
  return result;
}

/**
 * «Клиент пришёл» — мастер отмечает состоявшийся визит и какую скидку применил. От визитов
 * (а не от заявок) считается первый визит и начисляется бонус «Приведи друга».
 * Визит записи-покупки курса создаёт курс (первый сеанс списан); `useCourse` — визит по уже
 * купленному курсу: списывается сеанс, к оплате 0 ₽, скидки не применяются.
 */
export async function markVisit(params: {
  bookingId: number;
  discount: VisitDiscountKind | null;
  useCourse?: boolean;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
    await tx.$queryRaw`SELECT id FROM bookings WHERE id=${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId }, include: bookingInclude });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.status !== "confirmed") {
      throw new HttpError(409, "Отметить визит можно только у подтверждённой записи", "NOT_CONFIRMED");
    }
    if (existing.visitedAt) throw new HttpError(409, "Визит уже отмечен", "ALREADY_VISITED");

    // Скидку проверяем по тем же правилам, что подсказываем мастеру: не дать «первый визит» дважды
    const info = (await discountInfoForBookings([existing], tx)).get(existing.id)!;
    if (params.discount && !info.options.some((o) => o.kind === params.discount)) {
      throw new HttpError(409, "Эта скидка клиенту сейчас недоступна", "DISCOUNT_NOT_AVAILABLE");
    }
    if (params.useCourse && (params.discount || !info.courseAvailable)) {
      throw new HttpError(409, "Сеанс по курсу для этой записи недоступен", "COURSE_NOT_AVAILABLE");
    }

    const visitedAt = new Date();
    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { visitedAt, visitDiscount: params.discount },
      include: bookingInclude,
    });
    await applyVisitToReferrals(tx, { id: existing.id, visitedAt, client: existing.client }, params.discount, info.firstVisit);
    const course =
      existing.courseSessions > 1
        ? await createCourseOnVisit(tx, existing, visitedAt)
        : params.useCourse
          ? await useCourseSessionOnVisit(tx, existing, visitedAt)
          : null;

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "visited",
      actor: params.actor,
      details: { discount: params.discount, firstVisit: info.firstVisit, courseId: course?.id ?? null },
    });
    return { ...updated, courseSubscriptionId: course?.id ?? null };
  });
}

/** Снять отметку визита (ошиблись) — бонусы «Приведи друга» возвращаются как были. */
export async function unmarkVisit(params: { bookingId: number; actor: string }) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
    await tx.$queryRaw`SELECT id FROM bookings WHERE id=${params.bookingId} FOR UPDATE`;
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (!existing.visitedAt) throw new HttpError(409, "Визит не отмечен", "NOT_VISITED");

    await revertVisitInCourses(tx, existing.id);
    await revertVisitInReferrals(tx, existing.id);
    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { visitedAt: null, visitDiscount: null },
      include: bookingInclude,
    });
    await writeAudit(tx, { entityType: "booking", entityId: existing.id, action: "visit_unmarked", actor: params.actor });
    return updated;
  });
}
