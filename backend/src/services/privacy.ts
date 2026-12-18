import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../lib/httpError";

export async function invite(clientId: number) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM clients WHERE id=${clientId} FOR UPDATE`;
    const c = await tx.client.findFirst({
      where: {
        id: clientId,
        erasedAt: null,
        bookings: {
          some: {
            OR: [{ status: "confirmed" }, { visitedAt: { not: null } }],
          },
        },
      },
    });
    if (!c) return null;
    if (c.inviteCode) return c.inviteCode;
    const inviteCode = "LAVI-" + randomBytes(8).toString("hex").toUpperCase();
    await tx.client.update({ where: { id: clientId }, data: { inviteCode } });
    return inviteCode;
  });
}
export async function chatPrivacy(channel: string, user: string, action: string) {
  if (!["max", "vk"].includes(channel) || !/^\d+$/.test(user)) return "Только личные сообщения";
  const key = channel + ":" + user;
  if (action === "off") {
    await prisma.reminderStop.createMany({ data: [{ key }], skipDuplicates: true });
    return "Напоминания отключены в этом чате.";
  }
  if (action === "on") {
    await prisma.reminderStop.deleteMany({ where: { key } });
    return "Напоминания разрешены в этом чате.";
  }
  const last = await prisma.booking.findFirst({
    where: {
      channel: channel as "vk" | "max",
      channelUserId: user,
      ...(action === "code" ? { OR: [{ status: "confirmed" as const }, { visitedAt: { not: null } }] } : {}),
    },
    orderBy: { id: action === "code" ? "asc" : "desc" },
  });
  if (action === "delete") {
    if (!last) return "Для обращения напишите на адрес из политики.";
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521148)`;
      const where = { clientId: last.clientId, type: "delete" };
      if (!(await tx.privacyRequest.count({ where: { ...where, completed: null } })))
        await tx.privacyRequest.create({ data: where });
    });
    return "Запрос по последней заявке зарегистрирован. Мастер проверит принадлежность данных и основания хранения. Для других заявок уточните объём обращения у мастера.";
  }
  if (action === "code" && last)
    return "Ваш код приглашения: " + ((await invite(last.clientId)) ?? "пока недоступен");
  return "Код доступен после подтверждения записи. Отзыв согласия и другие обращения — через мастера или по контактам https://lavie-massage.ru/privacy.html";
}

export async function settings() {
  return (
    (await prisma.privacyConfig.findUnique({ where: { id: 1 } })) ?? {
      id: 1,
      reminders: true,
      hours: [24, 2],
      historyDays: 1095,
      cancelledDays: 365,
    }
  );
}
export async function retention() {
  const cfg = await settings();
  const ago = (days: number) => new Date(Date.now() - days * 86400000);
  const clients = await prisma.client.count({
    where: {
      erasedAt: null,
      createdAt: { lt: ago(cfg.historyDays) },
      id: {
        notIn: (
          await prisma.privacyRequest.findMany({
            where: { OR: [{ completed: null }, { received: { gte: ago(cfg.historyDays) } }] },
            select: { clientId: true },
            distinct: ["clientId"],
          })
        ).map((r) => r.clientId),
      },
      bookings: {
        none: {
          OR: [{ startAt: { gte: ago(cfg.historyDays) } }, { createdAt: { gte: ago(cfg.historyDays) } }],
        },
      },
    },
  });
  const cancelled = await prisma.booking.count({
    where: { status: "cancelled", createdAt: { lt: ago(cfg.cancelledDays) }, client: { erasedAt: null } },
  });
  const notices = await prisma.notificationLog.count({ where: { sentAt: { lt: ago(30) } } });
  const audit = await prisma.auditLog.count({ where: { timestamp: { lt: ago(30) } } });
  const pending = await prisma.booking.count({
    where: { status: "pending_confirmation", createdAt: { lt: ago(cfg.cancelledDays) } },
  });
  const deliveries = await prisma.visitNotice.count({ where: { updated: { lt: ago(30) } } });
  return { clients, cancelled, pending, notices, audit, deliveries };
}
export async function dailyReview() {
  const batch = "preview-" + new Date(Date.now() + 10800000).toISOString().slice(0, 10);
  if (await prisma.privacyLog.findUnique({ where: { batch } })) return;
  try {
    await prisma.privacyLog.create({ data: { event: "preview", batch, counts: await retention() } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return;
    await prisma.privacyLog.create({ data: { event: "preview_failed", counts: {} } });
    throw e;
  }
}
export async function preview(tx: Prisma.TransactionClient, id: number) {
  const c = await tx.client.findFirstOrThrow({ where: { id, erasedAt: null } });
  const rows = await tx.booking.findMany({
    where: { clientId: id },
    select: { id: true, status: true, endAt: true, channel: true, channelUserId: true },
  });
  const ids = rows.map((b) => b.id);
  const otherProfiles = await tx.client.count({ where: { phone: c.phone, id: { not: id } } });
  const open = rows.filter(
    (b) => b.status === "pending_confirmation" || (b.status === "confirmed" && b.endAt > new Date()),
  ).length;
  const courses = await tx.courseSubscription.count({ where: { clientPhone: c.phone } });
  const referrals = await tx.referral.count({
    where: { OR: [{ refereePhone: c.phone }, { referrerPhone: c.phone }] },
  });
  const blocks = await tx.blockedContact.count({
    where: {
      value: {
        in: [c.phone, c.telegramId, c.maxId, c.vkId, ...rows.map((b) => b.channelUserId)].filter(
          (v): v is string => !!v,
        ),
      },
    },
  });
  const requests = await tx.privacyRequest.count({
    where: { clientId: id, completed: null, type: { not: "delete" } },
  });
  const logs = await tx.notificationLog.count({ where: { bookingId: { in: ids } } });
  const audit = await tx.auditLog.count({ where: { entityType: "booking", entityId: { in: ids } } });
  return {
    bookings: ids.length,
    logs,
    audit,
    otherProfiles,
    open,
    courses,
    referrals,
    blocks,
    requests,
    blocked: !!(open || courses || referrals || blocks || requests || otherProfiles),
  };
}
export async function redact(id: number, actor: number, request: number) {
  if (process.env.PRIVACY_REDACT !== "manual") throw new HttpError(403, "Только просмотр");
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM clients WHERE id=${id} FOR UPDATE`;
      const counts = await preview(tx, id);
      if (counts.blocked) throw new HttpError(409, "Нужен ручной разбор связей");
      const result = await tx.privacyRequest.updateMany({
        where: { id: request, clientId: id, type: "delete", completed: null },
        data: { completed: new Date(), owner: actor, status: "redacted", result: "direct_fields_only" },
      });
      if (!result.count) throw new HttpError(409, "Нужен открытый запрос удаления");
      await tx.booking.updateMany({
        where: { clientId: id },
        data: { channelUserId: null, idempotencyKey: null, cancelReason: null },
      });
      await tx.client.update({
        where: { id },
        data: {
          name: "Обезличено",
          phone: randomBytes(16).toString("hex"),
          notes: null,
          maxId: null,
          telegramId: null,
          vkId: null,
          inviteCode: null,
          erasedAt: new Date(),
        },
      });
      await tx.privacyLog.create({ data: { event: "direct_fields_removed", actor, subject: id, counts } });
      return counts;
    },
    { isolationLevel: "Serializable" },
  );
}
