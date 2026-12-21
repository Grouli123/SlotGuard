import { Prisma } from "@prisma/client";
import { createHash, randomBytes, createHmac } from "node:crypto";
import { config } from "../config";
import { HttpError } from "../lib/httpError";

type Tx = Prisma.TransactionClient;
export const version = "referral-consent-2";
// An existing valid opt-in keeps its original evidence and invitation links.
const legacyHash = "07f3648e98dc6c003507ecda0550fdf6ae636214be700d48c91f7d4d1d85adab";
const kind = "referral_program";
export async function locked(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
}
export async function state(tx: Tx, clientId: number) {
  const last = await tx.consentEvent.findFirst({
    where: { clientId, kind },
    orderBy: { id: "desc" },
  });
  const doc = await tx.legalVersion.findFirst({
    where: {
      kind: "referral-consent",
      status: "published",
      effective: { lte: new Date() },
    },
    orderBy: [{ effective: "desc" }, { id: "desc" }],
  });
  const current =
    doc?.id === version &&
    doc.sha256 ===
      "c3b6a3d8eed9f7f7b96b06036c1bf657e1fef8c51b9e3bb89eaedd9e049a601e" &&
    doc.sha256 === createHash("sha256").update(doc.content).digest("hex");
  const active = !!(
    current &&
    last?.status === "given" &&
    ((last.version === version && last.hash === doc?.sha256) ||
      (last.version === "referral-consent-1" && last.hash === legacyHash))
  );
  return { last, doc, current, active };
}
export async function activeEvent(tx: Tx, phone: string) {
  const rows = await tx.client.findMany({
    where: { phone, erasedAt: null, inviteCode: { not: null } },
    select: { id: true },
    take: 2,
  });
  if (rows.length !== 1) return null;
  const s = await state(tx, rows[0].id);
  return s.active ? s.last : null;
}
export async function details(tx: Tx, clientId: number) {
  const link = await tx.referralAccess.findUnique({ where: { clientId } });
  const owner = link?.ownerId ?? clientId;
  const card = await tx.client.findUniqueOrThrow({
    where: { id: owner },
    select: { inviteCode: true, erasedAt: true },
  });
  const s = await state(tx, owner);
  const history = await tx.consentEvent.findMany({
    where: { clientId: owner, kind },
    orderBy: { id: "desc" },
    take: 30,
    select: {
      at: true,
      status: true,
      channel: true,
      version: true,
      action: true,
    },
  });
  const status =
    s.active && !card.erasedAt
      ? "Участвует"
      : s.last?.status === "withdrawn"
        ? "Согласие отозвано"
        : card.inviteCode || link
          ? "Ожидает согласия"
          : "Не участвует";
  return {
    status,
    history,
    codeState: !card.inviteCode
      ? "Не выпущен"
      : s.active
        ? "Активен"
        : "Приостановлен",
  };
}

export async function button(
  tx: Tx,
  clientId: number,
  channel: string,
  user: string,
  action: string,
) {
  const link = await tx.referralAccess.findUniqueOrThrow({
    where: { clientId },
  });
  const s = await state(tx, link.ownerId);
  const mac = createHmac("sha256", config.csrfSecret)
    .update(
      JSON.stringify([
        action,
        channel,
        user,
        clientId,
        link.ownerId,
        link.verifiedAt,
        s.last?.id,
        version,
        s.doc?.sha256,
      ]),
    )
    .digest("base64url")
    .slice(0, 24);
  return "invite:" + action + ":" + mac;
}

// The verified link establishes identity, never intent. Only explicit client routes call this.
export async function participate(
  tx: Tx,
  clientId: number,
  channel: "vk" | "max",
  revision: string,
) {
  await locked(tx);
  const access = await tx.referralAccess.findUniqueOrThrow({
    where: { clientId },
    include: { owner: true, client: true },
  });
  const { owner, client } = access;
  const s = await state(tx, owner.id);
  if (!s.current || revision !== version || !s.doc)
    throw new HttpError(409, "Откройте актуальную редакцию согласия.");
  const eligible = await tx.booking.findFirst({
    where: {
      clientId,
      OR: [{ status: "confirmed" }, { visitedAt: { not: null } }],
    },
  });
  const prior = await tx.consentEvent.findFirst({
    where: { clientId, kind: "processing" },
    orderBy: { id: "desc" },
  });
  if (
    !eligible ||
    prior?.status === "withdrawn" ||
    client.erasedAt ||
    owner.erasedAt ||
    owner.phone !== client.phone ||
    (await tx.client.count({
      where: {
        phone: owner.phone,
        erasedAt: null,
        id: { not: owner.id },
        inviteCode: { not: null },
      },
    }))
  )
    throw new HttpError(409, "Проверьте привязку у мастера.");
  if (s.active) return;
  await tx.consentEvent.create({
    data: {
      at: new Date(),
      clientId: owner.id,
      bookingId: eligible.id,
      kind,
      version,
      hash: s.doc.sha256,
      status: "given",
      channel,
      action: "personal_callback_accept",
    },
  });
  if (!owner.inviteCode)
    await tx.client.update({
      where: { id: owner.id },
      data: {
        inviteCode: "LAVI-" + randomBytes(8).toString("hex").toUpperCase(),
      },
    });
}

export async function leave(
  tx: Tx,
  clientId: number,
  channel: "vk" | "max" | "admin",
  operator?: { id: number; basis: "personal" | "written" },
) {
  await locked(tx);
  const access = await tx.referralAccess.findUnique({ where: { clientId } });
  const owner = access?.ownerId ?? clientId;
  const s = await state(tx, owner);
  if (!s.last || s.last.status !== "given") return false;
  const request = operator
    ? await tx.privacyRequest.create({
        data: {
          clientId: owner,
          type: "withdraw_referral",
          owner: operator.id,
          received: new Date(),
          completed: new Date(),
          result: "withdrawn",
          status: "closed",
        },
      })
    : null;
  await tx.consentEvent.create({
    data: {
      at: new Date(),
      clientId: owner,
      kind,
      channel,
      status: "withdrawn",
      version: s.last.version,
      hash: s.last.hash,
      action: operator ? "verified_request_" + operator.basis : "confirm_exit",
    },
  });
  await tx.referralAccess.updateMany({
    where: { ownerId: owner },
    data: { ticketHash: null, expires: null },
  });
  await tx.privacyLog.create({
    data: {
      at: new Date(),
      actor: operator?.id,
      subject: owner,
      event: "referral_withdrawn",
      counts: request ? { request: request.id } : {},
    },
  });
  return true;
}
