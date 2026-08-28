import { Channel, Prisma, SlotStatus } from "@prisma/client";
import { prisma } from "../db";
import { config } from "../config";
import { HttpError } from "../lib/httpError";
import { writeAudit } from "../lib/audit";
import { notify } from "../lib/notify";
import { registerReferral } from "../lib/discounts";

const bookingInclude = { client: true, service: true, slot: true } as const;

/**
 * Клиент бронирует свободный слот сам (сайт/telegram/vk/max).
 * Слот сразу переходит в pending_confirmation ("серый") — блокируется
 * для всех каналов до подтверждения администратором по звонку.
 */
export async function createClientBooking(params: {
  channel: Channel;
  serviceId: number;
  slotId: number;
  clientName: string;
  clientPhone: string;
  telegramId?: string;
  vkId?: string;
  maxId?: string;
  idempotencyKey?: string;
  policyAccepted?: boolean;
  /** Телефон пригласившего по программе «Приведи друга» — регистрируется только для нового клиента. */
  referrerPhone?: string;
}) {
  if (params.idempotencyKey) {
    const existing = await prisma.booking.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
      include: bookingInclude,
    });
    if (existing) return existing;
  }

  let isNewClient = false;

  try {
    const booking = await prisma.$transaction(async (tx) => {
      // Блокируем строку слота, чтобы исключить гонку при одновременных запросах на один слот.
      const rows = await tx.$queryRaw<{ id: number; status: SlotStatus }[]>`
        SELECT id, status FROM time_slots WHERE id = ${params.slotId} FOR UPDATE
      `;
      const slot = rows[0];
      if (!slot) throw new HttpError(404, "Slot not found", "SLOT_NOT_FOUND");
      if (slot.status !== "free") {
        throw new HttpError(409, "Slot is no longer available", "SLOT_TAKEN");
      }

      const service = await tx.service.findUnique({ where: { id: params.serviceId } });
      if (!service || !service.isActive) {
        throw new HttpError(404, "Service not found", "SERVICE_NOT_FOUND");
      }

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

      let client = await tx.client.findFirst({ where: { phone: params.clientPhone } });
      isNewClient = !client;
      if (!client) {
        client = await tx.client.create({
          data: {
            name: params.clientName,
            phone: params.clientPhone,
            telegramId: params.telegramId,
            vkId: params.vkId,
            maxId: params.maxId,
            policyAcceptedAt: params.policyAccepted ? new Date() : null,
          },
        });
      } else if (params.policyAccepted && !client.policyAcceptedAt) {
        client = await tx.client.update({
          where: { id: client.id },
          data: { policyAcceptedAt: new Date() },
        });
      }

      const expiresAt = new Date(
        Date.now() + config.pendingConfirmationTtlMinutes * 60_000
      );

      await tx.timeSlot.update({
        where: { id: params.slotId },
        data: { status: "pending_confirmation", createdByChannel: params.channel },
      });

      const created = await tx.booking.create({
        data: {
          slotId: params.slotId,
          clientId: client.id,
          serviceId: params.serviceId,
          channel: params.channel,
          status: "pending_confirmation",
          expiresAt,
          idempotencyKey: params.idempotencyKey,
        },
        include: bookingInclude,
      });

      await writeAudit(tx, {
        entityType: "booking",
        entityId: created.id,
        action: "created_pending",
        actor: `client:${params.channel}`,
        details: { slotId: params.slotId, serviceId: params.serviceId, phone: params.clientPhone },
      });

      return created;
    });

    if (isNewClient && params.referrerPhone && params.referrerPhone !== params.clientPhone) {
      // Лучшее-старание: сама заявка уже создана, отказ в регистрации приглашения (лимит,
      // приглашённый уже есть в базе) не должен откатывать бронирование.
      await registerReferral(params.referrerPhone, params.clientPhone).catch((err) =>
        console.error(`Failed to register referral for booking ${booking.id}:`, err)
      );
    }

    await notify.newPendingBooking(booking);
    return booking;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      // Гонка по idempotencyKey — вторая параллельная попытка того же запроса.
      if (params.idempotencyKey) {
        const existing = await prisma.booking.findUnique({
          where: { idempotencyKey: params.idempotencyKey },
          include: bookingInclude,
        });
        if (existing) return existing;
      }
    }
    throw err;
  }
}

export async function confirmBooking(params: {
  bookingId: number;
  adminId: number | null;
  actor: string;
}) {
  const booking = await prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot confirm`);
    }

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

    await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "confirmed" } });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "confirmed",
      actor: params.actor,
    });

    return updated;
  });

  await notify.bookingConfirmed(booking);
  return booking;
}

/** Смена услуги у существующей записи (администратор поправляет, что на самом деле забронировано). */
export async function updateBookingService(params: {
  bookingId: number;
  serviceId: number;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.status !== "pending_confirmation" && existing.status !== "confirmed") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot edit`);
    }

    const service = await tx.service.findUnique({ where: { id: params.serviceId } });
    if (!service || !service.isActive) throw new HttpError(404, "Service not found");

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { serviceId: params.serviceId },
      include: bookingInclude,
    });

    await tx.timeSlot.update({ where: { id: existing.slotId }, data: { serviceId: params.serviceId } });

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

    await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "free" } });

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
    const existing = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!existing) throw new HttpError(404, "Booking not found");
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

    await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "free" } });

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

    await tx.booking.delete({ where: { id: existing.id } });

    if (existing.status === "pending_confirmation" || existing.status === "confirmed") {
      await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "free" } });
    }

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
    const existing = await tx.booking.findUnique({
      where: { id: params.bookingId },
      include: { client: true },
    });
    if (!existing) throw new HttpError(404, "Booking not found");
    if (existing.client.phone !== params.phone) {
      throw new HttpError(403, "Phone number does not match booking owner");
    }
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot cancel`);
    }

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { status: "cancelled", cancelReason: "Отменено клиентом", expiresAt: null },
    });

    await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "free" } });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "cancelled_by_client",
      actor: `client:${params.phone}`,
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
    const existing = await tx.booking.findUnique({
      where: { id: params.bookingId },
      include: { client: true },
    });
    if (!existing) throw new HttpError(404, "Booking not found");

    const ownerId =
      params.channel === "telegram"
        ? existing.client.telegramId
        : params.channel === "vk"
          ? existing.client.vkId
          : params.channel === "max"
            ? existing.client.maxId
            : null;
    if (!ownerId || ownerId !== params.externalId) {
      throw new HttpError(403, "Not the owner of this booking");
    }
    if (existing.status !== "pending_confirmation") {
      throw new HttpError(409, `Booking is in status ${existing.status}, cannot cancel`);
    }

    const updated = await tx.booking.update({
      where: { id: existing.id },
      data: { status: "cancelled", cancelReason: "Отменено клиентом", expiresAt: null },
    });

    await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "free" } });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: existing.id,
      action: "cancelled_by_client",
      actor: `client:${params.channel}:${params.externalId}`,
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
  const where =
    params.channel === "telegram"
      ? { telegramId: params.externalId }
      : params.channel === "vk"
        ? { vkId: params.externalId }
        : { maxId: params.externalId };

  const clients = await prisma.client.findMany({ where, select: { id: true } });
  if (!clients.length) return [];

  return prisma.booking.findMany({
    where: {
      clientId: { in: clients.map((c) => c.id) },
      ...(params.activeOnly ? { status: { in: ["pending_confirmation", "confirmed"] } } : {}),
    },
    include: { service: true, slot: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
}

/** Администратор бронирует слот по телефонному звонку клиента — сразу подтверждено. */
export async function manualBooking(params: {
  adminId: number;
  actor: string;
  slotId: number;
  serviceId: number;
  clientName: string;
  clientPhone: string;
}) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number; status: SlotStatus }[]>`
      SELECT id, status FROM time_slots WHERE id = ${params.slotId} FOR UPDATE
    `;
    const slot = rows[0];
    if (!slot) throw new HttpError(404, "Slot not found");
    if (slot.status !== "free") {
      throw new HttpError(409, "Slot is no longer available", "SLOT_TAKEN");
    }

    let client = await tx.client.findFirst({ where: { phone: params.clientPhone } });
    if (!client) {
      client = await tx.client.create({ data: { name: params.clientName, phone: params.clientPhone } });
    }

    await tx.timeSlot.update({
      where: { id: params.slotId },
      data: { status: "confirmed", createdByChannel: "phone" },
    });

    const booking = await tx.booking.create({
      data: {
        slotId: params.slotId,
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
      details: { slotId: params.slotId, phone: params.clientPhone },
    });

    return booking;
  });
}

/**
 * Переносит существующую запись на другой свободный слот (используется, например,
 * при перетаскивании карточки записи в календаре админ-панели). Атомарно: блокирует
 * строки обоих слотов, чтобы исключить гонку с параллельным бронированием целевого слота.
 */
export async function rescheduleBooking(params: {
  bookingId: number;
  targetSlotId: number;
  actor: string;
}) {
  return prisma.$transaction(async (tx) => {
    const booking = await tx.booking.findUnique({ where: { id: params.bookingId } });
    if (!booking) throw new HttpError(404, "Booking not found");
    if (booking.status !== "pending_confirmation" && booking.status !== "confirmed") {
      throw new HttpError(409, `Booking is in status ${booking.status}, cannot reschedule`);
    }
    if (booking.slotId === params.targetSlotId) {
      throw new HttpError(400, "Booking is already on this slot");
    }

    // Блокируем обе строки в стабильном порядке (по id), чтобы исключить deadlock
    // при параллельных переносах между теми же двумя слотами.
    const ids = [booking.slotId, params.targetSlotId].sort((a, b) => a - b);
    const rows = await tx.$queryRaw<{ id: number; status: SlotStatus }[]>`
      SELECT id, status FROM time_slots WHERE id IN (${ids[0]}, ${ids[1]}) ORDER BY id FOR UPDATE
    `;
    const targetSlot = rows.find((r) => r.id === params.targetSlotId);
    if (!targetSlot) throw new HttpError(404, "Target slot not found");
    if (targetSlot.status !== "free") {
      throw new HttpError(409, "Target slot is no longer available", "SLOT_TAKEN");
    }

    await tx.timeSlot.update({ where: { id: booking.slotId }, data: { status: "free" } });
    await tx.timeSlot.update({
      where: { id: params.targetSlotId },
      data: { status: booking.status, createdByChannel: booking.channel },
    });

    const updated = await tx.booking.update({
      where: { id: booking.id },
      data: { slotId: params.targetSlotId },
      include: bookingInclude,
    });

    await writeAudit(tx, {
      entityType: "booking",
      entityId: booking.id,
      action: "rescheduled",
      actor: params.actor,
      details: { fromSlotId: booking.slotId, toSlotId: params.targetSlotId },
    });

    return updated;
  });
}

/** Блокировка слота вручную (обед, выходной) — без записи клиента. */
export async function blockSlot(params: {
  adminId: number;
  actor: string;
  slotId: number;
  reason?: string;
}) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number; status: SlotStatus }[]>`
      SELECT id, status FROM time_slots WHERE id = ${params.slotId} FOR UPDATE
    `;
    const slot = rows[0];
    if (!slot) throw new HttpError(404, "Slot not found");
    if (slot.status !== "free") {
      throw new HttpError(409, "Only free slots can be blocked", "SLOT_NOT_FREE");
    }

    const updated = await tx.timeSlot.update({
      where: { id: params.slotId },
      data: { status: "blocked_manual" },
    });

    await writeAudit(tx, {
      entityType: "time_slot",
      entityId: params.slotId,
      action: "blocked_manual",
      actor: params.actor,
      details: { reason: params.reason },
    });

    return updated;
  });
}

/** Снятие ручной блокировки — слот снова свободен. */
export async function unblockSlot(params: { actor: string; slotId: number }) {
  return prisma.$transaction(async (tx) => {
    const slot = await tx.timeSlot.findUnique({ where: { id: params.slotId } });
    if (!slot) throw new HttpError(404, "Slot not found");
    if (slot.status !== "blocked_manual") {
      throw new HttpError(409, "Slot is not blocked");
    }
    const updated = await tx.timeSlot.update({
      where: { id: params.slotId },
      data: { status: "free" },
    });
    await writeAudit(tx, {
      entityType: "time_slot",
      entityId: params.slotId,
      action: "unblocked",
      actor: params.actor,
    });
    return updated;
  });
}

/**
 * Полное удаление слота из сетки (для чистки ошибочно сгенерированных/тестовых слотов).
 * Разрешено только для free/blocked_manual и только если у слота нет ни одной записи в
 * истории (даже отменённой) — иначе упрётся в FK bookings.slot_id (ON DELETE RESTRICT),
 * которая специально не даёт стереть слот с реальной историей записей.
 */
export async function deleteSlot(params: { slotId: number; actor: string }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const existing = await tx.timeSlot.findUnique({ where: { id: params.slotId } });
    if (!existing) throw new HttpError(404, "Slot not found");
    if (existing.status !== "free" && existing.status !== "blocked_manual") {
      throw new HttpError(
        409,
        "Нельзя удалить слот с активной записью — сначала отмените запись",
        "SLOT_HAS_ACTIVE_BOOKING"
      );
    }

    const bookingsCount = await tx.booking.count({ where: { slotId: params.slotId } });
    if (bookingsCount > 0) {
      throw new HttpError(
        409,
        "У слота есть история записей — удалите их в «Все записи», прежде чем удалять слот",
        "SLOT_HAS_BOOKING_HISTORY"
      );
    }

    await tx.timeSlot.delete({ where: { id: params.slotId } });

    await writeAudit(tx, {
      entityType: "time_slot",
      entityId: params.slotId,
      action: "deleted",
      actor: params.actor,
    });
  });
}

/** Фоновая задача: находит просроченные неподтверждённые записи и освобождает слоты. */
export async function autoCancelExpired(): Promise<number> {
  const expired = await prisma.booking.findMany({
    where: { status: "pending_confirmation", expiresAt: { lt: new Date() } },
    select: { id: true },
  });

  let cancelled = 0;
  for (const { id } of expired) {
    try {
      const booking = await prisma.$transaction(async (tx) => {
        const existing = await tx.booking.findUnique({ where: { id } });
        if (!existing || existing.status !== "pending_confirmation") return null;
        if (!existing.expiresAt || existing.expiresAt > new Date()) return null;

        const updated = await tx.booking.update({
          where: { id: existing.id },
          data: {
            status: "cancelled",
            cancelReason: "Не подтверждено вовремя (авто-отмена)",
            expiresAt: null,
          },
          include: bookingInclude,
        });

        await tx.timeSlot.update({ where: { id: existing.slotId }, data: { status: "free" } });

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
      console.error(`Failed to auto-cancel booking ${id}:`, err);
    }
  }

  return cancelled;
}

export async function listFreeSlots(params: { from: Date; to: Date; serviceId?: number }) {
  return prisma.timeSlot.findMany({
    where: {
      status: "free",
      startAt: { gte: params.from, lt: params.to },
      ...(params.serviceId ? { serviceId: params.serviceId } : {}),
    },
    orderBy: { startAt: "asc" },
    include: { master: true, service: true },
  });
}

/**
 * Сколько свободных слотов есть на каждую дату в диапазоне — используется календарём
 * в ботах (Telegram/VK), чтобы показывать кликабельными только дни, где реально есть запись.
 */
export async function getAvailability(params: {
  from: Date;
  to: Date;
  serviceId: number;
}): Promise<Record<string, number>> {
  const rows = await prisma.$queryRaw<{ day: Date; count: bigint }[]>`
    SELECT date_trunc('day', start_at) AS day, COUNT(*) AS count
    FROM time_slots
    WHERE status = 'free' AND service_id = ${params.serviceId}
      AND start_at >= ${params.from} AND start_at < ${params.to}
    GROUP BY day
  `;

  const result: Record<string, number> = {};
  for (const row of rows) {
    const d = new Date(row.day);
    const iso = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
      d.getUTCDate()
    ).padStart(2, "0")}`;
    result[iso] = Number(row.count);
  }
  return result;
}

/** Генерация сетки свободных слотов для мастера на день под конкретную услугу. */
export async function generateSlotGrid(params: {
  masterId: number;
  serviceId: number;
  date: string; // YYYY-MM-DD
  workStart: string; // "10:00"
  workEnd: string; // "19:00"
}) {
  const service = await prisma.service.findUnique({ where: { id: params.serviceId } });
  if (!service) throw new HttpError(404, "Service not found");

  const [startH, startM] = params.workStart.split(":").map(Number);
  const [endH, endM] = params.workEnd.split(":").map(Number);

  const dayStart = new Date(`${params.date}T00:00:00`);
  const cursor = new Date(dayStart);
  cursor.setHours(startH, startM, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setHours(endH, endM, 0, 0);

  const slotsData: { masterId: number; startAt: Date; endAt: Date; serviceId: number }[] = [];
  while (cursor.getTime() + service.durationMinutes * 60_000 <= dayEnd.getTime()) {
    const startAt = new Date(cursor);
    const endAt = new Date(cursor.getTime() + service.durationMinutes * 60_000);
    slotsData.push({ masterId: params.masterId, startAt, endAt, serviceId: params.serviceId });
    cursor.setTime(endAt.getTime());
  }

  const result = await prisma.timeSlot.createMany({
    data: slotsData,
    skipDuplicates: true,
  });

  return result.count;
}
