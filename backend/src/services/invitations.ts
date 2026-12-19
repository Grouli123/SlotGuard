import { Prisma } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";

type Tx = Prisma.TransactionClient;
const eligible: Prisma.BookingWhereInput = {
  OR: [{ status: "confirmed" }, { visitedAt: { not: null } }],
};
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
async function lock(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
}

export async function totals(tx: Tx, referrerPhone?: string) {
  const where = { referrerPhone };
  const [invited, pending, granted, used, visits] = await Promise.all([
    tx.referral.count({ where }),
    tx.referral.count({ where: { ...where, status: "pending" } }),
    tx.referral.count({ where: { ...where, status: "granted" } }),
    tx.referral.count({
      where: { ...where, status: "granted", bonusUsedAt: { not: null } },
    }),
    tx.referral.count({ where: { ...where, firstVisitAt: { not: null } } }),
  ]);
  return { invited, pending, granted, used, available: granted - used, visits };
}

// Only after the operator has checked the person, the contact and the selected channel.
// Never attach an inbound booking to a client merely because the numbers match.
export async function authorizeInvite(
  clientId: number,
  actor?: number,
  issue = false,
) {
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    await tx.$queryRaw`SELECT id FROM clients WHERE id=${clientId} FOR UPDATE`;
    const card = await tx.client.findFirst({
      where: { id: clientId, erasedAt: null, bookings: { some: eligible } },
    });
    if (!card) return null;
    const owner =
      (await tx.client.findFirst({
        where: { phone: card.phone, erasedAt: null, inviteCode: { not: null } },
        orderBy: { id: "asc" },
      })) ?? card;
    const code =
      owner.inviteCode ??
      "LAVI-" + randomBytes(8).toString("hex").toUpperCase();
    if (!owner.inviteCode)
      await tx.client.update({
        where: { id: owner.id },
        data: { inviteCode: code },
      });
    const link = { ownerId: owner.id, verifiedAt: new Date() };
    await tx.referralAccess.upsert({
      where: { clientId },
      create: { clientId, ...link },
      update: link,
    });
    if (actor)
      await tx.privacyLog.create({
        data: {
          actor,
          subject: clientId,
          event: issue ? "invite_ticket" : "invite_verified",
          counts: {},
        },
      });
    return accessView(tx, clientId, issue);
  });
}

async function accessView(tx: Tx, clientId: number, issue: boolean) {
  const access = await tx.referralAccess.findFirst({
    where: {
      clientId,
      client: { erasedAt: null, bookings: { some: eligible } },
      owner: { erasedAt: null },
    },
    select: {
      ownerId: true,
      owner: { select: { phone: true, inviteCode: true } },
      client: { select: { phone: true } },
    },
  });
  if (!access?.owner.inviteCode || access.owner.phone !== access.client.phone)
    return null;
  let ticket: string | undefined;
  if (issue) {
    ticket = randomBytes(12).toString("hex").toUpperCase();
    await tx.referralAccess.updateMany({
      where: { ownerId: access.ownerId },
      data: { ticketHash: null, expires: null },
    });
    await tx.referralAccess.update({
      where: { clientId },
      data: {
        ticketHash: digest(ticket),
        expires: new Date(Date.now() + 600000),
      },
    });
  }
  const pending = await tx.referral.findFirst({
    where: { refereePhone: access.client.phone, status: "pending" },
    select: { id: true },
  });
  return {
    code: access.owner.inviteCode,
    ticket,
    invitationPending: !!pending,
    ...(await totals(tx, access.client.phone)),
  };
}

export async function redeemInvite(ticket: string) {
  return prisma.$transaction(async (tx) => {
    const ticketHash = digest(ticket);
    const match = await tx.referralAccess.findUnique({
      where: { ticketHash },
      select: { clientId: true },
    });
    if (!match) return null;
    await lock(tx);
    const lease = await tx.referralAccess.updateMany({
      where: { ticketHash, expires: { gt: new Date() } },
      data: { ticketHash: null, expires: null },
    });
    if (!lease.count) return null;
    return accessView(tx, match.clientId, false);
  });
}

export async function chatInvite(
  channel: string,
  user: string,
  action: string,
) {
  if (!["max", "vk"].includes(channel) || !/^\d+$/.test(user))
    return "Только личные сообщения";
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const links = await tx.referralAccess.findMany({
      where: {
        client: {
          erasedAt: null,
          ...(channel === "vk" ? { vkId: user } : { maxId: user }),
          bookings: {
            some: {
              ...eligible,
              channel: channel as "max" | "vk",
              channelUserId: user,
            },
          },
        },
      },
      select: { clientId: true, ownerId: true },
    });
    if (new Set(links.map((l) => l.ownerId)).size !== 1)
      return "Для доступа после подтверждения записи попросите мастера проверить вашу личность и привязать этот диалог.";
    const view = await accessView(tx, links[0].clientId, action === "ticket");
    if (!view) return "Подтвердите контакт у мастера.";
    if (action === "ticket")
      return (
        "Разовый ключ сайта на 10 минут: " +
        view.ticket +
        "\nВведите в разделе «Приведи друга» на lavie-massage.ru. Не пересылайте ключ."
      );
    if (action === "share")
      return (
        "Приглашаю в студию массажа «Ла Ви»! Скидка 15% на первый визит по коду " +
        view.code +
        " по условиям программы.\nhttps://lavie-massage.ru/#invite=" +
        view.code
      );
    if (action === "bonuses")
      return `Бонусы по 15% · доступно ${view.available}\nОжидают визита: ${view.pending}\nНачислено: ${view.granted} · Использовано: ${view.used}${view.invitationPending ? "\nДля вашего первого визита принято приглашение. Скидки не складываются." : ""}`;
    return "Ваш код приглашения: " + view.code;
  });
}
export async function revokeInvite(clientId: number, actor: number) {
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    await tx.referralAccess.deleteMany({ where: { clientId } });
    await tx.privacyLog.create({
      data: { actor, subject: clientId, event: "invite_unlinked", counts: {} },
    });
  });
}
