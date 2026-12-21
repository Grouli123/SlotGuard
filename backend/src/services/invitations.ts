import {
  button,
  participate,
  leave,
  state,
  details,
  version,
} from "./referralConsent";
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
  createHash("sha256")
    .update("referral-v1:" + token)
    .digest("hex");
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
    })) ??
    (await tx.client.findFirst({
      where: { phone: card.phone, erasedAt: null, linked: { some: {} } },
      orderBy: { id: "asc" },
    })) ??
    card;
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
  if (!access || access.owner.phone !== access.client.phone) return null;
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
  if (!access.owner.inviteCode || !(await state(tx, access.ownerId)).active)
    return { code: null, ticket };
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

export async function redeemInvite(
  ticket: string,
  action: "view" | "join" | "leave" = "view",
  revision = "",
) {
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const ticketHash = digest(ticket);
    const match = await tx.referralAccess.findUnique({
      where: { ticketHash },
      select: { clientId: true },
    });
    if (!match) return null;
    const lease = await tx.referralAccess.updateMany({
      where: { ticketHash, expires: { gt: new Date() } },
      data: { ticketHash: null, expires: null },
    });
    if (!lease.count) return null;
    if (!(await accessView(tx, match.clientId, false))) return null;
    if (action === "join")
      await participate(tx, match.clientId, "site", revision);
    if (action === "leave") {
      await leave(tx, match.clientId, "site");
      return { withdrawn: true };
    }
    const view = await accessView(tx, match.clientId, false);
    return view?.code ? view : { code: null };
  });
}

export function personalChat(channel: string, user: string) {
  return (
    /^[1-9]\d*$/.test(user) &&
    ((channel === "vk" && Number(user) < 2000000000) ||
      (channel === "max" && Number.isSafeInteger(Number(user))))
  );
}

export async function siteBookingCode(_id: number) {
  return null;
} // Old receipts never confer membership.

const offer =
  "🎁 Приглашайте друзей и получайте скидки!\n\nВаш друг получит скидку 15% на первый визит, а вы — 15% на следующий визит после первого посещения друга.\n\nУчастие добровольное и не влияет на вашу запись.\n\nДля получения персонального кода необходимо предоставить отдельное согласие на обработку персональных данных в рамках программы приглашений.";
const terms = { label: "📋 Правила программы", value: "invite:rules" };
export async function programmeMenu(
  channel: string,
  user: string,
  value = "menu:friends",
) {
  if ((channel !== "max" && channel !== "vk") || !personalChat(channel, user))
    return { text: "Только личные сообщения" };
  if (value === "invite:later")
    return { text: "Выбор не изменён. Ваша запись сохранена." };
  if (value === "invite:doc")
    return {
      text: "Отдельное согласие: https://lavie-massage.ru/referral-consent.html",
    };
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const links = await verifiedChat(tx, channel, user);
    if (!links.length)
      return {
        text:
          offer +
          "\n\nПосле подтверждения записи попросите мастера проверить номер и этот личный чат. Затем откройте раздел снова.",
        options: [
          { label: "📄 Ознакомиться с согласием", value: "invite:doc" },
          terms,
          { label: "Не сейчас", value: "invite:later" },
        ],
        columns: 1,
      };
    const { clientId, ownerId } = links[0];
    const sign = (action: string) =>
      button(tx, clientId, channel, user, action);
    const current = await state(tx, ownerId);
    const stale = {
      text: "Кнопка устарела. Откройте раздел «Приведи друга» заново.",
    };
    if (value.startsWith("invite:join:")) {
      if (value !== (await sign("join")) || !current.current) return stale;
      await participate(tx, clientId, channel, version);
    } else if (value.startsWith("invite:exit:")) {
      if (value !== (await sign("exit")) || !current.active) return stale;
      await leave(tx, clientId, channel);
      return {
        text: "Участие прекращено. Код отключён, записи и уже возникшие обязательства сохранены.",
      };
    } else if (!current.active) {
      return {
        text: offer,
        columns: 1,
        options: [
          { label: "📄 Ознакомиться с согласием", value: "invite:doc" },
          terms,
          { label: "✅ Даю согласие и получаю код", value: await sign("join") },
          { label: "Не сейчас", value: "invite:later" },
        ],
      };
    } else if (value === "invite:stop") {
      return {
        text: "Отказаться от участия в программе приглашений? Код и ключи перестанут действовать, статистика и новые начисления отключатся. Записи и заработанные бонусы сохраняются.",
        columns: 1,
        options: [
          { label: "Подтверждаю выход", value: await sign("exit") },
          { label: "Остаться", value: "menu:friends" },
        ],
      };
    }
    const view = await accessView(tx, clientId, false);
    if (!view?.code) return stale;
    return {
      text:
        "Ваш код: " +
        view.code +
        "\nКнопка «Пригласить друга» подготовит сообщение для пересылки.",
      columns: 1,
      options: [
        { label: "🎁 Пригласить друга", value: "invite:share" },
        { label: "Мои бонусы", value: "invite:bonuses" },
        terms,
        { label: "Отказаться от участия", value: "invite:stop" },
        { label: "Записаться на массаж", value: "menu:book" },
      ],
    };
  });
}

export async function chatInvite(
  channel: string,
  user: string,
  action: string,
) {
  if (!personalChat(channel, user)) return "Только личные сообщения";
  // Old keyboards remain clickable. Never mint a private ticket from them.
  if (action === "ticket")
    return "Для приглашения нажмите «Пригласить друга». Личный ключ для сайта можно получить у мастера. Не пересылайте его.";
  return prisma.$transaction(async (tx) => {
    await lock(tx);
    const links = await verifiedChat(tx, channel, user);
    if (!links.length)
      return "Для просмотра личных бонусов подтвердите контакт у мастера. Чтобы пригласить друга, нажмите «Пригласить друга».";
    const view = await accessView(tx, links[0].clientId, false);
    if (!view?.code)
      return "Откройте «Приведи друга» и ознакомьтесь с отдельным согласием. Участие добровольное.";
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
    return invitationText(view.code);
  });
}

function invitationText(code: string) {
  return `🎁 Приглашаю тебя в «Ла Ви» в Арзамасе!

Скидка 15% вместо 10% на первый визит. Перейди по ссылке, и код подставится автоматически.

https://lavie-massage.ru/#invite=${code}`;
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
      if (!linked || !view.code)
        throw new HttpError(409, "Нет однозначной привязки");
      await claimSend(tx, clientId, actor);
    }
    return {
      view: {
        ...view,
        membership: await details(tx, clientId),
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
