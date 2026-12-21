import {details,leave} from "../services/referralConsent";
import {sendCode} from "../lib/clientNotifications";
import { Router } from "express";
import { z } from "zod";
import { asyncHandler as handle } from "../middleware/asyncHandler";
import { prisma as db } from "../db";
import { authorizeInvite,inspectInvite,totals,revokeInvite } from "../services/invitations";
import { cardReview, eraseCard, preview, redact, redactDuplicate, retention, settings } from "../services/privacy";
import { policyReport } from "../shield/policy";
import { backup } from "../shield/health";
import { config } from "../config";
import { HttpError } from "../lib/httpError";

export const privacy = Router();
const id = z.number().int().positive().max(2147483647);
const date = z
  .string()
  .datetime()
  .transform((s) => new Date(s));
const types = z.enum(["access", "correct", "withdraw", "stop", "delete", "other"]);
const confirmed = z.literal(true);
const recent = { orderBy: { id: "desc" as const }, take: 50 };
privacy.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
privacy.post(
  "/overview",
  handle(async (req, res) => {
    const { clientId, phone, search, contacts, channel, status, before } = z
      .object({
        clientId: id.optional(),
        search: z.string().trim().min(1).max(100).optional(),
        contacts: z.boolean().optional(),
        phone: z
          .string()
          .regex(/^\+7\d{10}$/)
          .optional(),
        channel: z.enum(["vk", "max", "site", "unknown", "admin"]).optional(),
        status: z.enum(["given", "withdrawn", "legacy"]).optional(),
        before: id.optional(),
      })
      .parse(req.body);
    const number = search?.replace(/[\s()+-]/g, "") ?? "";
    const numeric = !!search && /^[+\d\s()-]+$/.test(search);
    if (numeric && !/^\d{4,11}$/.test(number))
      throw new HttpError(400, "Введите от 4 до 11 цифр телефона или используйте поле ID.");
    if (search && !numeric && !/^[\p{L}\p{M} ’'-]+$/u.test(search))
      throw new HttpError(400, "Введите имя или телефон.");
    const lookup = numeric
      ? { phone: { contains: number.length === 11 ? number.replace(/^8/, "7") : number } }
      : { name: { contains: search, mode: "insensitive" as const } };
    const clients = await db.client.findMany({
      ...recent,
      where: { id: clientId, phone, erasedAt: null, AND: search ? [lookup] : undefined },
      select: { id: true, name: true, phone: true, createdAt: true },
    });
    const filter = { clientId: phone || search ? { in: clients.map((c) => c.id) } : clientId };
    const [total, given, withdrawn, requests, waiting, history, queue, docs, logs, reviews, notices, manual] =
      await Promise.all([
        db.client.count({ where: { erasedAt: null } }),
        db.consentEvent.count({ where: { status: "given" } }),
        db.consentEvent.count({ where: { status: "withdrawn" } }),
        db.privacyRequest.count(),
        db.privacyRequest.count({ where: { completed: null } }),
        db.consentEvent.findMany({
          ...recent,
          where: { ...filter, channel, status, id: before ? { lt: before } : undefined },
        }),
        db.privacyRequest.findMany({
          ...recent,
          where: filter,
          orderBy: [{ completed: { sort: "asc", nulls: "first" } }, { id: "desc" }],
        }),
        db.legalVersion.findMany({ orderBy: { published: "desc" } }),
        db.privacyLog.findMany(recent),
        db.studioReview.findMany(recent),
        db.visitNotice.findMany(recent),
        db.booking.findMany({
          where: {
            channel: { in: ["phone", "site"] },
            status: "confirmed",
            visitedAt: null,
            startAt: { gt: new Date(), lt: new Date(Date.now() + 86400000) },
          },
          select: { id: true, startAt: true },
          orderBy: { startAt: "asc" },
          take: 50,
        }),
      ]);
    res.json({
      referrals: await totals(db),
      total,
      given,
      withdrawn,
      requests,
      waiting,
      history,
      queue,
      docs,
      logs,
      reviews,
      notices,
      manual,
      clients: contacts ? clients : clients.map((c) => ({ id: c.id, createdAt: c.createdAt, phone: "•••" + c.phone.slice(-4) })),
      limits: await settings(),
      expired: await retention(),
      manualMode: process.env.PRIVACY_REDACT === "manual",
      policy: policyReport(),
      backup: await backup(),
      captcha: !!config.smartCaptchaServerKey,
      vk: !!config.vk.groupToken,
      max: !!config.max.botToken,
    });
  }),
);
privacy.post(
  "/case",
  handle(async (req, res) => {
    const { clientId, type, due, received } = z
      .object({ clientId: id, type: types, due: date, received: date })
      .parse(req.body);
    if (+received > Date.now() || due < received) throw new HttpError(400, "Проверьте даты");
    await db.client.findUniqueOrThrow({ where: { id: clientId } });
    res.json(
      await db.privacyRequest.create({ data: { clientId, type, due, received, owner: req.admin!.id } }),
    );
  }),
);
privacy.post(
  "/resolve",
  handle(async (req, res) => {
    const { request, result, due, name } = z
      .object({
        request: id,
        name:z.string().trim().min(1).max(100).regex(/^[\p{L} '-]+$/u).optional(),
        verified: confirmed,
        due: date,
        result: z.enum(["review", "fulfilled", "legal_hold", "refused", "withdrawn"]),
      })
      .parse(req.body);
    await db.$transaction(
      async (tx) => {
        const row = await tx.privacyRequest.findUniqueOrThrow({ where: { id: request } });
        if (
          due < row.received ||
          (result === "withdrawn" && row.type !== "withdraw") ||
          (row.type === "withdraw" && result === "fulfilled")
        )
          throw new HttpError(400, "Проверьте результат отзыва и срок");
        const now = new Date();
        const update = await tx.privacyRequest.updateMany({
          where: { id: request, completed: null },
          data: {
            due,
            owner: req.admin!.id,
            status: result === "review" ? "review" : "closed",
            result,
            completed: result === "review" ? null : now,
          },
        });
        if (!update.count) throw new HttpError(409, "Уже закрыто");
        if (name) {
          if(row.type!=="correct" || result!=="fulfilled")throw new HttpError(400,"Проверьте вид обращения");
          const changed=await tx.client.updateMany({where:{id:row.clientId,erasedAt:null},data:{name}});
          if(!changed.count)throw new HttpError(409,"Карточка недоступна");
        }
        if (result === "withdrawn") {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(7521149)`;
          const clientId = row.clientId;
          await tx.referralAccess.deleteMany({where:{clientId}});
          const prev = await tx.consentEvent.findFirst({
            where: { clientId, kind: "processing" },
            orderBy: { id: "desc" },
          });
          if (!prev || prev.status === "withdrawn") throw new HttpError(409, "Нет активного согласия");
          await tx.consentEvent.create({
            data: {
              clientId,
              version: prev.version,
              hash: prev.hash,
              kind: prev.kind,
              channel: "admin",
              status: "withdrawn",
              action: "case-" + request,
            },
          });
          const rows = await tx.booking.findMany({
            where: { clientId, channel: { in: ["max", "vk"] }, channelUserId: { not: null } },
          });
          for (const b of rows) {
            const key = b.channel + ":" + b.channelUserId;
            await tx.reminderStop.upsert({ where: { key }, create: { key }, update: {} });
          }
        }
        await tx.privacyLog.create({
          data: { event: "case_" + result, subject: row.clientId, actor: req.admin!.id, counts: { request } },
        });
      },
      { isolationLevel: "Serializable" },
    );
    res.json({ ok: true });
  }),
);
privacy.post(
  "/card-review",
  handle(async (req, res) => {
    const clientId = id.parse(req.body.clientId);
    res.json(await db.$transaction(tx => cardReview(tx, clientId, req.admin!.id),
      { isolationLevel: "RepeatableRead" }));
  }),
);
privacy.post(
  "/erase-card",
  handle(async (req, res) => {
    const a = z.object({ clientId: id, confirmed, at: z.number().int().positive(),
      proof: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
    res.json(await eraseCard(a.clientId, req.admin!.id, a.at, a.proof));
  }),
);
privacy.post(
  "/preview",
  handle(async (req, res) => {
    res.json(await db.$transaction((tx) => preview(tx, id.parse(req.body.clientId))));
  }),
);
privacy.post(
  "/duplicate",
  handle(async (req, res) => {
    const a = z.object({
      clientId: id, verified: confirmed, noHold: confirmed, confirm: z.string()
    }).strict().parse(req.body);
    if (a.confirm !== "ДУБЛЬ " + a.clientId) throw new HttpError(400, "Подтвердите ID дубля");
    res.json(await redactDuplicate(a.clientId, req.admin!.id));
  }),
);
privacy.post(
  "/redact",
  handle(async (req, res) => {
    const a = z
      .object({ clientId: id, request: id, verified: confirmed, noHold: confirmed, confirm: z.string() })
      .parse(req.body);
    if (a.confirm !== "СНЯТЬ " + a.clientId) throw new HttpError(400, "Подтвердите ID");
    res.json(await redact(a.clientId, req.admin!.id, a.request));
  }),
);
privacy.post(
  "/code",
  handle(async (req, res) => {
    const clientId = id.parse(req.body?.clientId);
    res.set("Cache-Control","no-store");
    if(req.body.action==="withdraw"){
      const input=z.object({action:z.literal("withdraw"),clientId:id,verified:confirmed,basis:z.enum(["personal","written"]),requested:confirmed}).strict().parse(req.body);
      await db.$transaction(tx=>leave(tx,clientId,"admin",{id:req.admin!.id,basis:input.basis}));
      res.json({code:null,membership:await details(db,clientId)});return;
    }
    const action=z.enum(["show","ticket","revoke","inspect","resend"]).default("show").parse(req.body.action);
    if(action!=="inspect")confirmed.parse(req.body.verified);
    if(action==="inspect"||action==="resend"){
      const result=await inspectInvite(clientId,req.admin!.id,action==="resend");
      if(result?.recipient&&result.view.code&&!await sendCode(result.recipient.channel,result.recipient.user,result.view.code))
        throw new HttpError(502,"Доставка не подтверждена. Проверьте диалог перед повтором.");
      res.json(result?.view??{code:null,membership:await details(db,clientId)});return;
    }
    if(action==="revoke"){await revokeInvite(clientId,req.admin!.id);res.json({revoked:true});return;}
    const issued=await authorizeInvite(clientId,req.admin!.id,action==="ticket");
    const current=issued&&await inspectInvite(clientId,req.admin!.id);
    res.json(current?{...current.view,ticket:issued?.ticket}:{code:null});
  }),
);
privacy.post(
  "/settings",
  handle(async (req, res) => {
    const data = z
      .object({
        reminders: z.boolean(),
        hours: z
          .array(z.number().int().min(1).max(72))
          .min(1)
          .max(2)
          .refine((v) => new Set(v).size === v.length),
        historyDays: id.max(1095),
        cancelledDays: id.max(365),
      })
      .parse(req.body);
    res.json(await db.privacyConfig.upsert({ where: { id: 1 }, create: data, update: data }));
  }),
);
privacy.post(
  "/review",
  handle(async (req, res) => {
    const { review, authorized, ...data } = z
      .object({
        review: id.optional(),
        authorized: z.boolean(),
        text: z
          .string()
          .trim()
          .min(1)
          .max(1200)
          .refine((t) => !/@|https?:|www\.|(?:\d[\s()+-]*){7}/i.test(t)),
        source: z.enum(["VK", "offline"]),
        date,
        rank: z.number().int().min(0).max(999),
        evidence: z
          .string()
          .trim()
          .max(50)
          .regex(/^[A-Za-z0-9_-]*$/),
        status: z.enum(["draft", "published", "withdrawn"]),
      })
      .parse(req.body);
    if (data.status === "published" && (!authorized || !data.evidence))
      throw new HttpError(400, "Нет подтверждения прав");
    await db.$transaction(async (tx) => {
      const row = review
        ? await tx.studioReview.update({ where: { id: review }, data })
        : await tx.studioReview.create({ data });
      await tx.privacyLog.create({
        data: { actor: req.admin!.id, event: "review_" + row.status, counts: { review: row.id, authorized } },
      });
    });
    res.json({ ok: true });
  }),
);
