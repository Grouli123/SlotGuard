import { createHmac, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { HttpError } from "../lib/httpError";

import { inspectInvite,chatInvite } from "./invitations";

export async function invite(clientId:number){
  return (await inspectInvite(clientId,0))?.view.code ?? null;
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
  if(action==="code")return chatInvite(channel,user,action);
  const last = await prisma.booking.findFirst({
    where: {
      channel: channel as "vk" | "max",
      channelUserId: user,

    },
    orderBy: { id: "desc" },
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
  return "Для своего кода после подтверждения записи откройте «Приведи друга» и дайте отдельное согласие. Отзыв согласия и другие обращения — через мастера или по контактам https://lavie-massage.ru/privacy.html";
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
  await prisma.referralAccess.updateMany({where:{expires:{lte:new Date()}},data:{ticketHash:null,expires:null}});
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
  const otherProfiles = await tx.client.count({ where: { phone: c.phone, erasedAt: null, id: { not: id } } });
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
  // A phone can be shared by multiple cards. Only a genuinely unused duplicate
  // may be removed independently of phone-level invitations.
  const ownership = await tx.referralAccess.count({ where: { OR: [{ clientId: id }, { ownerId: id }] } });
  const protectedLinks = Boolean(c.inviteCode || c.vkId || c.maxId || c.telegramId || ownership);
  const revoked = await tx.privacyLog.count({ where: { subject: id, event: "invite_unlinked" } });
  const deletionRequests = await tx.privacyRequest.count({
    where: { clientId: id, completed: null, type: "delete" },
  });
  const duplicateOnly = otherProfiles > 0 && !rows.length && !protectedLinks &&
    !courses && !blocks && !requests && !revoked && !c.notes?.trim();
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
    protectedLinks,
    revoked,
    hasNotes: !!c.notes?.trim(),
    duplicateOnly,
    deletionRequests,
    blocked: !duplicateOnly && !!(open || courses || referrals || blocks || requests || otherProfiles),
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
      await tx.referralAccess.deleteMany({where:{OR:[{clientId:id},{ownerId:id}]}});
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

/** Administrative correction, never fabricate a client deletion request. */
export async function redactDuplicate(id: number, actor: number) {
  if (process.env.PRIVACY_REDACT !== "manual") throw new HttpError(403, "Только просмотр");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
    await tx.$queryRaw`SELECT id FROM clients WHERE id=${id} FOR UPDATE`;
    const counts = await preview(tx, id);
    if (!counts.duplicateOnly || counts.deletionRequests)
      throw new HttpError(409, "Карточка изменилась или есть открытое обращение. Повторите проверку.");
    const result = await tx.client.updateMany({
      where: { id, erasedAt: null, bookings: { none: {} }, linked: { none: {} },
        access: { is: null }, inviteCode: null, maxId: null, vkId: null, telegramId: null },
      data: { name: "Обезличено", phone: randomBytes(16).toString("hex"),
        notes: null, erasedAt: new Date() },
    });
    if (result.count !== 1) throw new HttpError(409, "Повторите проверку карточки.");
    await tx.privacyLog.create({ data: {
      event: "duplicate_redacted", actor, subject: id, counts,
    } });
    return counts;
  }, { isolationLevel: "Serializable" });
}


// Short-lived proof of exactly what the administrator reviewed. Never log the proof or contact fields.
const reviewKey = randomBytes(32);
export async function cardReview(tx: Prisma.TransactionClient, id: number, actor: number, at = Date.now()) {
  const card = await tx.client.findFirst({ where: { id, erasedAt: null } });
  if (!card) throw new HttpError(409, "Карточка уже удалена или недоступна.");
  const stats = await preview(tx, id);
  const dependent = await tx.referralAccess.count({ where: { ownerId: id, clientId: { not: id } } });
  const sharedCode = !!card.inviteCode && !!stats.otherProfiles && !!(await tx.client.count({
    where: { id: { not: id }, phone: card.phone, erasedAt: null,
      bookings: { some: { OR: [{ status: "confirmed" }, { visitedAt: { not: null } }] } } },
  }));
  const reasons: string[] = [];
  if (stats.otherProfiles && (stats.revoked || (await tx.consentEvent.findFirst({
    where: { clientId: id, kind: "processing" }, orderBy: { id: "desc" },
  }))?.status === "withdrawn"))
    reasons.push("Проверьте отзыв согласия или доступа для общего номера.");
  if (stats.open) reasons.push("Завершите или отмените активные записи в календаре, чтобы клиент не потерял связь с мастером.");
  if (dependent || sharedCode) reasons.push("Кодом или доступом пользуется другая карточка. Сначала проверьте её в разделе «Приведи друга».");
  if (stats.courses && !stats.duplicateOnly) reasons.push("Проверьте курсы по этому телефону.");
  // Include both directions and bonus state in the proof, never in the response.
  const history = stats.referrals && !stats.otherProfiles ? await tx.referral.findMany({
    where: { OR: [{ referrerPhone: card.phone }, { refereePhone: card.phone }] },
    orderBy: { id: "asc" },
  }) : [];
  if (stats.blocks) reasons.push("Проверьте блокировки контакта.");
  if (stats.requests) reasons.push("Сначала обработайте открытые обращения.");
  if (stats.deletionRequests) reasons.push("Используйте открытое обращение об удалении ниже.");
  const proof = createHmac("sha256", reviewKey)
    .update(JSON.stringify([actor, at, card, stats, dependent, sharedCode, history])).digest("hex");
  return { at, proof, reasons, stats, name: card.name, phone: card.phone, hasCode: !!card.inviteCode };
}

export async function eraseCard(id: number, actor: number, at: number, proof: string) {
  if (process.env.PRIVACY_REDACT !== "manual") throw new HttpError(403, "Только просмотр");
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
    await tx.$queryRaw`SELECT id FROM clients WHERE id=${id} FOR UPDATE`;
    const review = await cardReview(tx, id, actor, at);
    if (at > Date.now() || Date.now() - at > 300000 || review.proof !== proof)
      throw new HttpError(409, "Данные изменились или время вышло. Откройте проверку заново.");
    if (review.reasons.length) throw new HttpError(409, review.reasons.join(" "));
    await tx.booking.updateMany({ where: { clientId: id },
      data: { channelUserId: null, idempotencyKey: null, cancelReason: null } });
    await tx.referralAccess.deleteMany({ where: { clientId: id } });
    const anonymous = randomBytes(16).toString("hex");
    if (review.stats.referrals && !review.stats.otherProfiles) {
      // Preserve the other party, visit attribution, grant and redemption.
      await tx.referral.updateMany({
        where: { referrerPhone: review.phone }, data: { referrerPhone: anonymous },
      });
      await tx.referral.updateMany({
        where: { refereePhone: review.phone }, data: { refereePhone: anonymous },
      });
    }
    await tx.client.update({ where: { id }, data: {
      name: "Обезличено", phone: anonymous, notes: null,
      maxId: null, telegramId: null, vkId: null, inviteCode: null, erasedAt: new Date(),
    } });
    const { blocked, duplicateOnly, ...counts } = review.stats;
    await tx.privacyLog.create({ data: { event: "admin_card_redacted", actor, subject: id, counts } });
    return { ok: true };
  }, { isolationLevel: "Serializable" });
}
