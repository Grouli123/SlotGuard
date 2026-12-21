import { redeemInvite, siteBookingCode } from "../services/invitations";
import { rateLimit } from "express-rate-limit";
import {allowed,strict,analyticsAllowed} from "../shield/policy";
import { createHmac } from "node:crypto";
import { config } from "../config";
import { safeEqual } from "../lib/secureCompare";
import { recordPoll } from "../lib/botGuard";
import { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { asyncHandler } from "../middleware/asyncHandler";
import { apiKeyAuth } from "../middleware/apiKeyAuth";
import { csrfProtection } from "../middleware/csrfProtection";
import { createBookingDailyRateLimit, createBookingRateLimit, publicFailureRateLimit, publicRateLimit } from "../middleware/rateLimit";
import { HttpError } from "../lib/httpError";
import { issueCsrfToken } from "../lib/csrf";
import { verifyCaptcha } from "../lib/captcha";
import { courseOptions } from "../lib/discounts";
import { isPhone, isRussianPhone } from "../lib/phone";
import { FEATURED, NOT_BOOKABLE, catalogLayout } from "../content/siteContent";
import {
  cancelBookingByClient,
  cancelBookingByExternalId,
  createClientBooking,
  getAvailabilityCounts,
  getAvailabilityDayFlags,
  listClientBookings,
  listClientCourses,
  findAvailableStartTimes,
} from "../services/slotBooking";

export const publicRouter = Router();

publicRouter.get("/browser-policy",(_req,res)=>{
  res.set("Cache-Control","no-store").json({captcha:allowed("captcha"),maps:!strict(),analytics:analyticsAllowed()});
});
publicRouter.use(publicFailureRateLimit, apiKeyAuth, publicRateLimit);
publicRouter.post("/invitation",csrfProtection,rateLimit({windowMs:600000,limit:10,standardHeaders:true,legacyHeaders:false}),
  asyncHandler(async(req,res)=>{
    res.set("Cache-Control","no-store");
    if(req.channel!=="site")throw new HttpError(403,"Только для сайта");
    const ticket=z.string().regex(/^[A-F0-9]{24}$/);
    const input=z.union([
      z.object({ticket}).strict(),
      z.object({ticket,action:z.literal("join"),accepted:z.literal(true),version:z.literal("referral-consent-1")}).strict(),
      z.object({ticket,action:z.literal("leave"),confirmed:z.literal(true)}).strict()
    ]).parse(req.body);
    const view=await redeemInvite(input.ticket,"action" in input?input.action:"view","version" in input?input.version:"");
    if(!view)throw new HttpError(403,"Получите новый ключ у мастера");
    res.json(view);
  }));
publicRouter.get("/reviews",asyncHandler(async(_req,res)=>{
  res.set("Cache-Control","no-store").json(await prisma.studioReview.findMany({where:{status:"published"},
    select:{text:true,date:true,source:true},orderBy:[{rank:"asc"},{date:"desc"}],take:30}));
}));
publicRouter.post("/bot-heartbeat", (req, res) => {
  if (req.channel !== "telegram") return res.sendStatus(403);
  return res.sendStatus(recordPoll("client", req.body?.state) ? 204 : 400);
});

const BOT_CHANNELS = new Set(["telegram", "vk", "max"]);

// Ключ канала «site» лежит в HTML страницы и по сути публичен. Эндпоинты, которые работают с
// записями конкретного человека по его id в мессенджере, доступны только серверным ботам.
function botChannelsOnly(req: Request, res: Response, next: NextFunction) {
  if (!req.channel || !BOT_CHANNELS.has(req.channel)) {
    throw new HttpError(403, "This endpoint is available to messenger bots only", "BOT_CHANNEL_ONLY");
  }
  next();
}

type BookingLike = {
  id: number;
  status: string;
  startAt: Date;
  endAt: Date;
  expiresAt?: Date | null;
  channel: string;
  courseSessions?: number;
  coursePrice?: unknown;
  service?: { id: number; name: string; durationMinutes: number; price: unknown } | null;
};

/**
 * Что о записи можно отдать наружу: без данных клиента (имя, телефон, id в мессенджерах),
 * внутренних id мастера/админа, ключа идемпотентности и причины отмены.
 */
function toPublicBooking(b: BookingLike) {
  return {
    id: b.id,
    status: b.status,
    startAt: b.startAt,
    endAt: b.endAt,
    expiresAt: b.expiresAt ?? null,
    channel: b.channel,
    courseSessions: b.courseSessions ?? 1,
    coursePrice: b.coursePrice ?? null,
    service: b.service
      ? { id: b.service.id, name: b.service.name, durationMinutes: b.service.durationMinutes, price: b.service.price }
      : null,
  };
}

publicRouter.get(
  "/services",
  asyncHandler(async (req, res) => {
    const services = await prisma.service.findMany({
      where: { isActive: true },
      select: { id: true, name: true, description: true, durationMinutes: true, price: true, category: true, kind: true },
    });
    // Курсы 5/10 сеансов — не позиции каталога, а скидка от цены услуги: отдаём готовые цены,
    // чтобы сайт и боты не дублировали правило скидки у себя.
    // bookable/featuredOrder — из единой раскладки каталога (content/siteContent.ts): виджет записи
    // скрывает то, что отдельно не бронируется, и показывает популярные первыми.
    res.json(
      services.map((s) => {
        const featuredIndex = FEATURED.findIndex((f) => f.name === s.name);
        return {
          ...s,
          courses: courseOptions(Number(s.price), s.category),
          bookable: !NOT_BOOKABLE.includes(s.name),
          featuredOrder: featuredIndex === -1 ? null : featuredIndex,
        };
      })
    );
  })
);

// Раскладка каталога для сайта (популярные, группы по задаче, состав комплексов, абонементы) —
// та же, по которой строит меню бот: см. content/siteContent.ts.
publicRouter.get("/catalog-layout", (req, res) => {
  res.json(catalogLayout());
});

// Форма записи на сайте запрашивает токен перед отправкой (защита от CSRF, см. раздел 10.5 ТЗ).
publicRouter.get("/csrf-token", (req, res) => {
  res.json({ csrf_token: issueCsrfToken(), expires_in_seconds: 300 });
});

const slotsQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  service_id: z.coerce.number().int().positive(),
});

// Свободные времена начала процедуры на дату под конкретную услугу (с учётом буферов
// переодевания/душа/отдыха) — не предгенерированные ячейки, а посчитанные на лету.
publicRouter.get(
  "/slots",
  asyncHandler(async (req, res) => {
    const { date, service_id } = slotsQuerySchema.parse(req.query);
    const starts = await findAvailableStartTimes({ date, serviceId: service_id });
    res.json(starts.map((startAt) => ({ startAt: startAt.toISOString() })));
  })
);

const MAX_RANGE_DAYS = 93;
function parseRange(from: string, to: string) {
  const fromDate = new Date(`${from}T00:00:00`);
  const toDate = new Date(`${to}T00:00:00`);
  const days = (toDate.getTime() - fromDate.getTime()) / 86_400_000;
  // Ограничиваем диапазон: запрос «за 100 лет» — это нагрузка на БД, а не сценарий клиента.
  if (!(days >= 0 && days <= MAX_RANGE_DAYS)) {
    throw new HttpError(400, `Range must be 0..${MAX_RANGE_DAYS} days`, "INVALID_RANGE");
  }
  return { fromDate, toDate };
}

const availabilityQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  service_id: z.coerce.number().int().positive(),
});

// Сколько свободных слотов на каждую дату месяца — для инлайн-календаря в ботах.
publicRouter.get(
  "/availability",
  asyncHandler(async (req, res) => {
    const { from, to, service_id } = availabilityQuerySchema.parse(req.query);
    const { fromDate, toDate } = parseRange(from, to);
    const availability = await getAvailabilityCounts({ from: fromDate, to: toDate, serviceId: service_id });
    res.json(availability);
  })
);

const availabilityDaysQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

// Какие дни вообще открыты для записи, без привязки к услуге — первый шаг сценария
// «дата → услуга → время» (виджет на сайте, боты).
publicRouter.get(
  "/availability-days",
  asyncHandler(async (req, res) => {
    const { from, to } = availabilityDaysQuerySchema.parse(req.query);
    const { fromDate, toDate } = parseRange(from, to);
    const days = await getAvailabilityDayFlags({ from: fromDate, to: toDate });
    res.json(days);
  })
);

// Id пользователя/чата в Telegram, VK, MAX — целое число (у групповых чатов Telegram отрицательное).
const externalId = z.string().regex(/^-?\d{1,20}$/, "Invalid messenger id");

function invitationProof(id: number) {
  return createHmac("sha256", config.jwtSecret).update("site-invite:v1:" + id).digest("base64url");
}

publicRouter.post("/bookings/:id/invitation", csrfProtection,
  rateLimit({ windowMs: 60000, limit: 30, standardHeaders: true, legacyHeaders: false }),
  asyncHandler(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = z.coerce.number().int().positive().max(2147483647).parse(req.params.id);
    if (req.channel !== "site" || typeof req.body?.proof !== "string" ||
        !safeEqual(req.body.proof, invitationProof(id))) {
      throw new HttpError(403, "Booking confirmation required");
    }
    res.json({ code: await siteBookingCode(id) });
  })
);

function cancellationProof(id:number) {
  return createHmac("sha256",config.jwtSecret).update("site-cancel:v1:"+id).digest("base64url");
}

const createBookingSchema = z.object({
  service_id: z.number().int().positive(),
  start_at: z.string().min(1).max(40),
  client_name: z.string().trim().min(1).max(100),
  client_phone: z.string().max(30).refine(isPhone, "Invalid phone").transform(s => s.trim()),
  telegram_id: externalId.optional(),
  vk_id: externalId.optional(),
  max_id: externalId.optional(),
  referrer_phone: z.never().optional(),
  referral_code: z.string().regex(/^LAVI-[A-F0-9]{16}$/).optional(),
  consent_version: z.literal("consent-2"),
  course_sessions: z.union([z.literal(1), z.literal(5), z.literal(10)]).optional(),
  idempotency_key: z.string().max(100).optional(),
  captcha_token: z.string().max(4096).optional(),
  policy_accepted: z.boolean().optional(),
  // Ловушка для ботов: поле скрыто от людей в форме сайта, автозаполнители его заполняют
  website: z.string().max(200).optional(),
});

publicRouter.post(
  "/bookings",
  createBookingRateLimit,
  createBookingDailyRateLimit,
  csrfProtection,
  asyncHandler(async (req, res) => {
    const body = createBookingSchema.parse(req.body);
    const sender = req.channel === "vk" ? body.vk_id : req.channel === "max" ? body.max_id : body.telegram_id;
    if (req.channel !== "site" && (!BOT_CHANNELS.has(req.channel || "") || !sender || !/^[1-9]\d*$/.test(sender))) {
      throw new HttpError(400, "Sender ID required for this channel", "INVALID_SENDER");
    }
    if (req.channel === "site" && body.website) {
      throw new HttpError(400, "Заявка не прошла проверку. Позвоните нам, пожалуйста.", "BOT_DETECTED");
    }
    // Форма на сайте принимает только российские номера (по ним узнаём клиента и звоним).
    // Боты не ограничены: номер из контакта мессенджера может быть зарубежным.
    if (req.channel === "site") {
      if (!isRussianPhone(body.client_phone)) {
        throw new HttpError(400, "Укажите российский номер телефона: +7 и 10 цифр.", "INVALID_PHONE");
      }
    }
    const idempotencyKey = z.string().trim().min(1).max(100).optional()
      .parse(req.header("Idempotency-Key") ?? body.idempotency_key);

    // Согласие на обработку персональных данных обязательно в любом канале (152-ФЗ): на сайте —
    // отдельная галочка формы, в ботах — отдельный шаг «Даю согласие» до ввода имени и телефона.
    if (!body.policy_accepted) {
      throw new HttpError(400, "Consent to personal data processing is required", "POLICY_NOT_ACCEPTED");
    }

    const startAt = new Date(body.start_at);
    if (Number.isNaN(startAt.getTime())) {
      throw new HttpError(400, "Invalid start_at", "INVALID_START_AT");
    }

    if (req.channel === "site") {
      const captchaOk = await verifyCaptcha(body.captcha_token, req.ip);
      if (!captchaOk) {
        throw new HttpError(400, "Captcha verification failed", "CAPTCHA_FAILED");
      }
    }

    // Id в мессенджере принимаем только от бота этого же мессенджера: иначе через публичный
    // ключ сайта можно было бы «привязать» свою заявку к чужому Telegram/VK/MAX-аккаунту.
    const booking = await createClientBooking({
      channel: req.channel as any,
      serviceId: body.service_id,
      startAt,
      clientName: body.client_name,
      clientPhone: body.client_phone,
      telegramId: req.channel === "telegram" ? body.telegram_id : undefined,
      vkId: req.channel === "vk" ? body.vk_id : undefined,
      maxId: req.channel === "max" ? body.max_id : undefined,
      referralCode: body.referral_code,
      courseSessions: body.course_sessions,
      idempotencyKey,
      policyAccepted: body.policy_accepted,
    });

    // A valid shared code must not become a public phone-history lookup.
    // The operator and verified client can see eligibility after confirmation.
    const recognised=!!booking.referral && booking.referral!=="REFERRER_NOT_CLIENT";
    const referral = !booking.referral ? null : {
      recognised,
      message: !recognised ? "Код не распознан. Запись сохранена. Проверьте код с мастером."
        : booking.courseSessions>1 ? "Код распознан. Скидки не складываются со стоимостью курса."
        : "Код распознан. Мастер проверит право на 15% при подтверждении первого визита. Выпуск своего кода для этого не требуется."
    };
    res.set("Cache-Control","no-store");
    res.status(201).json({ ...toPublicBooking(booking), referral,

      cancel_token:req.channel==="site" ? cancellationProof(booking.id) : undefined });
  })
);

publicRouter.post(
  "/bookings/:id/status",
  botChannelsOnly,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const owner = externalId.parse(req.body.external_id);
    const booking = await prisma.booking.findFirst({
      where: { id, channel:req.channel as "telegram"|"vk"|"max",channelUserId:owner },
      include: { service: true },
    });
    if (!booking) throw new HttpError(404, "Booking not found");
    res.json(toPublicBooking(booking));
  })
);

const cancelSchema = z.object({ phone: z.string().max(30).refine(isRussianPhone, "Invalid phone") });

publicRouter.post(
  "/bookings/:id/cancel",
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    if (req.channel !== "site" || !safeEqual(req.body?.cancel_token,cancellationProof(id))) {
      throw new HttpError(403,"Booking confirmation required");
    }
    const { phone } = cancelSchema.parse(req.body);
    const booking = await cancelBookingByClient({ bookingId: id, phone });
    res.json(toPublicBooking(booking));
  })
);

const mineQuerySchema = z.object({
  external_id: externalId,
  active_only: z.enum(["true", "false"]).optional(),
});

// Список записей клиента по его id в канале (Telegram/VK/MAX) — «История»/«Активные записи» в боте.
publicRouter.post(
  "/bookings/mine",
  botChannelsOnly,
  asyncHandler(async (req, res) => {
    const { external_id, active_only } = mineQuerySchema.parse(req.body);
    const bookings = await listClientBookings({
      channel: req.channel as any,
      externalId: external_id,
      activeOnly: active_only === "true",
    });
    res.json(bookings.map(toPublicBooking));
  })
);

// Действующие курсы клиента — остаток сеансов в «Активных записях» бота.
publicRouter.post(
  "/courses/mine",
  botChannelsOnly,
  asyncHandler(async (req, res) => {
    const { external_id } = mineQuerySchema.parse(req.body);
    res.json(await listClientCourses({ channel: req.channel as any, externalId: external_id }));
  })
);

const cancelMineSchema = z.object({ external_id: externalId });

publicRouter.post(
  "/bookings/:id/cancel-mine",
  botChannelsOnly,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { external_id } = cancelMineSchema.parse(req.body);
    const booking = await cancelBookingByExternalId({
      bookingId: id,
      channel: req.channel as any,
      externalId: external_id,
    });
    res.json(toPublicBooking(booking));
  })
);
