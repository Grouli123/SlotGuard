import { HttpError } from "../lib/httpError";
import {
  bonusWindowStart,
  REFERRAL_MONTHLY_LIMIT,
  discountInfoForBookings,
} from "../lib/discounts";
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
  return prisma.$transaction((tx) => grantInvite(tx, clientId, actor, issue));
}

export async function grantInvite(
  tx: Tx,
  clientId: number,
  actor?: number,
  issue = false,
) {
  await lock(tx);
  await tx.$queryRaw`SELECT id FROM clients WHERE id=${clientId} FOR UPDATE`;
  const card = await tx.client.findFirst({
    where: { id: clientId, erasedAt: null, bookings: { some: eligible } },
  });
  if (!card) return null;
  const consent = await tx.consentEvent.findFirst({
    where: { clientId, kind: "processing" },
    orderBy: { id: "desc" },
  });
  if (consent?.status === "withdrawn")
    throw new HttpError(409, "Согласие отозвано. Проверьте карточку.");
  const conflicts = await tx.client.count({
    where: { erasedAt: null, phone: card.phone, inviteCode: { not: null } },
  });
  const samePhone = await tx.client.findFirst({
    where: {
      phone: card.phone,
      erasedAt: null,
      access: { isNot: null },
      OR: [
        ...(card.maxId ? [{ maxId: { not: card.maxId } }] : []),
        ...(card.vkId ? [{ vkId: { not: card.vkId } }] : []),
      ],
    },
  });
  const otherOwner = await tx.client.findFirst({
    where: {
      phone: { not: card.phone },
      erasedAt: null,
      access: { isNot: null },
      OR: [
        ...(card.maxId ? [{ maxId: card.maxId }] : []),
        ...(card.vkId ? [{ vkId: card.vkId }] : []),
      ],
    },
  });
  if (conflicts > 1 || samePhone || otherOwner)
    throw new HttpError(
      409,
      "Конфликт привязок. Проверьте номер и диалог. Подтвердить запись можно без выдачи доступа.",
    );

  const owner =
    (await tx.client.findFirst({
      where: { phone: card.phone, erasedAt: null, inviteCode: { not: null } },
      orderBy: { id: "asc" },
    })) ?? card;
  const code =
    owner.inviteCode ?? "LAVI-" + randomBytes(8).toString("hex").toUpperCase();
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

export function personalChat(channel: string, user: string) {
  return (
    /^[1-9]\d*$/.test(user) &&
    ((channel === "vk" && Number(user) < 2000000000) ||
      (channel === "max" && Number.isSafeInteger(Number(user))))
  );
}

// Caller holds the same transaction lock as grantInvite/revokeInvite.
// The public invitation is separate from permission to read account data.
async function automaticCode(tx: Tx, clientId: number) {
  const card = await tx.client.findFirst({
    where: { id: clientId, erasedAt: null, bookings: { some: eligible } },
  });
  if (!card) return null;
  const cards = await tx.client.findMany({
    where: { phone: card.phone, erasedAt: null },
    select: { id: true, inviteCode: true, maxId: true, vkId: true },
    orderBy: { id: "asc" },
  });
  const ids = cards.map(c => c.id);
  if (await tx.privacyLog.findFirst({
    where: { event: "invite_unlinked", subject: { in: ids } },
  })) return null;
  const consent = await tx.consentEvent.findMany({
    where: { clientId: { in: ids }, kind: "processing" },
    orderBy: { id: "desc" }, distinct: ["clientId"],
  });
  if (consent.some(c => c.status === "withdrawn")) return null;
  for (const field of ["vkId", "maxId"] as const) {
    const users = new Set(cards.map(c => c[field]).filter(Boolean));
    if (users.size > 1) return null;
    const user = card[field];
    if (user && await tx.client.findFirst({
      where: { [field]: user, phone: { not: card.phone }, erasedAt: null },
    })) return null;
  }
  const owners = cards.filter(c => c.inviteCode);
  if (owners.length > 1) return null;
  const owner = owners[0] ?? { id: card.id, inviteCode: null, maxId: card.maxId, vkId: card.vkId };
  const code = owner.inviteCode ?? "LAVI-" + randomBytes(8).toString("hex").toUpperCase();
  if (!owner.inviteCode) {
    await tx.client.update({ where: { id: owner.id }, data: { inviteCode: code } });
    await tx.privacyLog.create({
      data: { subject: owner.id, event: "invite_auto", counts: {} },
    });
  }
  return { code, owner };
}

type InviteBooking = {
  clientId: number;
  channel: string;
  channelUserId: string | null;
  client: { vkId: string | null; maxId: string | null; phone: string };
};

export async function automaticConfirmation(tx: Tx, b: InviteBooking, lookup = false) {
  const chat = b.channel === "vk" || b.channel === "max";
  if (!chat) {
    if (b.channel === "site" || b.channel === "phone") await automaticCode(tx, b.clientId);
    return;
  }
  const user = b.channelUserId;
  const field = b.channel === "vk" ? "vkId" : "maxId";
  if (!user || !personalChat(b.channel, user) || b.client[field] !== user) return;
  if (!lookup && (await verifiedChat(tx, b.channel, user)).length) return;
  const value = await automaticCode(tx, b.clientId);
  // A new chat cannot claim a different account's code by supplying its phone.
  if (!value || value.owner[field] !== user) return;
  return value.code;
}

export async function siteBookingCode(id: number) {
  return prisma.$transaction(async tx => {
    await lock(tx);
    const booking = await tx.booking.findFirst({
      where: { id, channel: "site", ...eligible,
        createdAt: { gte: new Date(Date.now() - 86400000) } },
    });
    if (!booking) return null;
    const value = await automaticCode(tx, booking.clientId);
    // A receipt proves ownership of this booking only.
    return value?.owner.id === booking.clientId ? value.code : null;
  });
}

export async function chatInvite(
  channel: string,
  user: string,
  action: string,
) {
  if (!personalChat(channel, user)) return "Только личные сообщения";
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const links = await verifiedChat(tx, channel, user);
    if (!links.length && (action === "code" || action === "share")) {
      const booking = await tx.booking.findFirst({
        where: { ...eligible, channel: channel as "vk" | "max", channelUserId: user,
          client: { erasedAt: null, ...(channel === "vk" ? { vkId: user } : { maxId: user }) } },
        orderBy: { id: "desc" }, include: { client: true },
      });
      if (!booking) return "Код появится после подтверждения записи из этого личного чата.";
      const code = await automaticConfirmation(tx, booking, true);
      if (!code) return "Не удалось однозначно определить владельца кода. Уточните привязку у мастера.";
      return invitationText(code, action);
    }
    if (!links.length)
      return "Для просмотра личных бонусов и выдачи ключа подтвердите контакт у мастера. Для приглашения выберите «Мой код».";
    const view = await accessView(tx, links[0].clientId, action === "ticket");
    if (!view) return "Подтвердите контакт у мастера.";
    if (action === "ticket")
      return (
        "Разовый ключ сайта на 10 минут: " +
        view.ticket +
        "\nВведите в разделе «Приведи друга» на lavie-massage.ru. Не пересылайте ключ."
      );
    if (action === "bonuses") {
      const usedLimit = await tx.referral.count({
        where: {
          referrerPhone: links[0].client.phone,
          status: "granted",
          firstVisitAt: { gte: bonusWindowStart(new Date()) },
        },
      });
      return `🎁 Приведи друга
Приглашено: ${view.invited} · посетили: ${view.visits}
Ожидают визита: ${view.pending}
Доступно: ${view.available} · начислено: ${view.granted} · использовано: ${view.used}
${view.available ? "Скидка за друга: 15% на следующий визит" : "Пока нет доступной скидки за друга"}
Осталось начислений за скользящий месяц: ${Math.max(0, REFERRAL_MONTHLY_LIMIT - usedLimit)} из ${REFERRAL_MONTHLY_LIMIT}.${view.invitationPending ? "\nПриглашение на первый визит принято. Скидки не складываются." : ""}`;
    }
    return invitationText(view.code, action);
  });
}

function invitationText(code: string, action: string) {
    const url = "https://lavie-massage.ru/#invite=" + code;
    if (action === "share")
      return `Привет! Приглашаю тебя в массажный кабинет „Ла Ви“ в Арзамасе 💆

По моему приглашению ты получишь скидку 15% на первый массаж по условиям программы!

Мой код: ${code}

Записаться:
${url}`;
    return "Ваш код приглашения: " + code + "\n" + url;
}

async function verifiedChat(tx: Tx, channel: string, user: string) {
  if (!personalChat(channel, user)) return [];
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
    select: {
      clientId: true,
      ownerId: true,
      client: { select: { phone: true } },
      owner: { select: { phone: true } },
    },
  });
  if (
    links.some((l) => l.owner.phone !== l.client.phone) ||
    new Set(links.map((l) => l.ownerId)).size !== 1
  )
    return [];
  return links;
}

export async function inspectInvite(
  clientId: number,
  actor: number,
  resend = false,
) {
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const current = await tx.booking.findFirst({
      where: { clientId, ...eligible },
      include: { client: true },
      orderBy: { startAt: "desc" },
    });
    if (!current) return null;
    let view = await accessView(tx, clientId, false);
    if (
      !view &&
      !resend &&
      (current.channel === "vk" || current.channel === "max") &&
      current.channelUserId &&
      (current.channel === "vk"
        ? current.client.vkId
        : current.client.maxId) === current.channelUserId
    ) {
      const links = await verifiedChat(
        tx,
        current.channel,
        current.channelUserId,
      );
      if (links.length && links[0].client.phone === current.client.phone) {
        clientId = links[0].clientId;
        view = await accessView(tx, clientId, false);
      }
    }
    if (!view && !resend) {
      const result = await automaticCode(tx, clientId);
      if (result) return {
        view: { code: result.code, codeOnly: true, channel: null, accessId: clientId },
        recipient: null,
      };
    }
    if (!view) return null;
    const discount = (await discountInfoForBookings([current], tx)).get(
      current.id,
    );
    const label = current.visitedAt
      ? current.visitDiscount
        ? "Применено " +
          (current.visitDiscount === "first_visit" ? "10%" : "15%")
        : "Визит без разовой скидки"
      : discount?.options.length
        ? "Доступно " +
          discount.options.map((x) => x.percent + "%").join(" или ")
        : "Разовая скидка не применяется";
    const targets = await tx.booking.findMany({
      where: { clientId, ...eligible, channel: { in: ["max", "vk"] } },
      select: { channel: true, channelUserId: true },
      distinct: ["channel", "channelUserId"],
    });
    const target = targets.length === 1 ? targets[0] : null;
    const user = target?.channelUserId;
    const linked =
      target &&
      user &&
      personalChat(target.channel, user) &&
      (await verifiedChat(tx, target.channel, user)).some(
        (l) => l.clientId === clientId,
      );
    if (resend) {
      if (!linked) throw new HttpError(409, "Нет однозначной привязки");
      await claimSend(tx, clientId, actor);
    }
    return {
      view: {
        ...view,
        accessId: clientId,
        discount: label,
        channel: linked ? target.channel : null,
      },
      recipient: resend && linked ? { channel: target.channel, user } : null,
    };
  });
}

async function claimSend(tx: Tx, clientId: number, actor: number) {
  const recent = await tx.privacyLog.findFirst({
    where: {
      subject: clientId,
      event: "invite_send",
      at: { gte: new Date(Date.now() - 60000) },
    },
  });
  if (recent)
    throw new HttpError(429, "Код уже отправлялся. Подождите минуту.");
  await tx.privacyLog.create({
    data: { actor, subject: clientId, event: "invite_send", counts: {} },
  });
}

// Only the check made by the authenticated operator can create an access record.
// A later booking has a fresh card; do not copy grants by telephone.
export async function confirmInvite(
  tx: Tx,
  b: {
    clientId: number;
    channel: string;
    channelUserId: string | null;
    client: { vkId: string | null; maxId: string | null; phone: string };
  },
  actor: number,
) {
  const chat = b.channel === "vk" || b.channel === "max";
  const user = b.channelUserId;
  if (
    chat &&
    (!user ||
      !personalChat(b.channel, user) ||
      (b.channel === "vk" ? b.client.vkId : b.client.maxId) !== user)
  )
    throw new HttpError(
      409,
      "Диалог не соответствует карточке. Подтвердите без выдачи доступа.",
    );
  const prior = chat && user ? await verifiedChat(tx, b.channel, user) : [];
  if (prior.length && prior[0].client.phone === b.client.phone) return;
  const view = await grantInvite(tx, b.clientId, actor);
  if (!view) throw new HttpError(409, "Проверьте карточку перед выдачей кода.");
  if (chat) {
    await claimSend(tx, b.clientId, actor);
    return view.code;
  }
}

export async function revokeInvite(clientId: number, actor: number) {
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const card = await tx.client.findUniqueOrThrow({ where: { id: clientId } });
    // A repeat appointment has its own card. Revoke any grants to this same
    // verified personal dialogue, never a different account merely sharing a phone.
    const sameChat = [
      ...(card.maxId ? [{ maxId: card.maxId }] : []),
      ...(card.vkId ? [{ vkId: card.vkId }] : []),
    ];
    const links = await tx.referralAccess.findMany({
      where: {
        OR: [{ clientId }, { client: { phone: card.phone, OR: sameChat } }],
      },
      select: { ownerId: true, clientId: true },
    });
    await tx.referralAccess.updateMany({
      where: { ownerId: { in: links.map((l) => l.ownerId) } },
      data: { ticketHash: null, expires: null },
    });
    await tx.referralAccess.deleteMany({
      where: { clientId: { in: links.map((l) => l.clientId) } },
    });
    await tx.privacyLog.create({
      data: { actor, subject: clientId, event: "invite_unlinked", counts: {} },
    });
  });
}
