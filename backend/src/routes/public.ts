import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { asyncHandler } from "../middleware/asyncHandler";
import { apiKeyAuth } from "../middleware/apiKeyAuth";
import { csrfProtection } from "../middleware/csrfProtection";
import { publicRateLimit } from "../middleware/rateLimit";
import { HttpError } from "../lib/httpError";
import { issueCsrfToken } from "../lib/csrf";
import { verifyTurnstile } from "../lib/turnstile";
import {
  cancelBookingByClient,
  cancelBookingByExternalId,
  createClientBooking,
  getAvailabilityCounts,
  getAvailabilityDayFlags,
  listClientBookings,
  findAvailableStartTimes,
} from "../services/slotBooking";

export const publicRouter = Router();

publicRouter.use(publicRateLimit, apiKeyAuth);

publicRouter.get(
  "/services",
  asyncHandler(async (req, res) => {
    const services = await prisma.service.findMany({ where: { isActive: true } });
    res.json(services);
  })
);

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
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);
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
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);
    const days = await getAvailabilityDayFlags({ from: fromDate, to: toDate });
    res.json(days);
  })
);

const createBookingSchema = z.object({
  service_id: z.number().int().positive(),
  start_at: z.string().min(1),
  client_name: z.string().min(1).max(200),
  client_phone: z.string().min(5).max(30),
  telegram_id: z.string().optional(),
  vk_id: z.string().optional(),
  max_id: z.string().optional(),
  referrer_phone: z.string().min(5).max(30).optional(),
  idempotency_key: z.string().max(100).optional(),
  turnstile_token: z.string().optional(),
  policy_accepted: z.boolean().optional(),
});

publicRouter.post(
  "/bookings",
  csrfProtection,
  asyncHandler(async (req, res) => {
    const body = createBookingSchema.parse(req.body);
    const idempotencyKey = req.header("Idempotency-Key") ?? body.idempotency_key;

    if (req.channel === "site") {
      if (!body.policy_accepted) {
        throw new HttpError(400, "Consent to personal data processing is required", "POLICY_NOT_ACCEPTED");
      }
      const captchaOk = await verifyTurnstile(body.turnstile_token, req.ip);
      if (!captchaOk) {
        throw new HttpError(400, "Captcha verification failed", "CAPTCHA_FAILED");
      }
    }

    const startAt = new Date(body.start_at);
    if (Number.isNaN(startAt.getTime())) {
      throw new HttpError(400, "Invalid start_at", "INVALID_START_AT");
    }

    const booking = await createClientBooking({
      channel: req.channel as any,
      serviceId: body.service_id,
      startAt,
      clientName: body.client_name,
      clientPhone: body.client_phone,
      telegramId: body.telegram_id,
      vkId: body.vk_id,
      maxId: body.max_id,
      referrerPhone: body.referrer_phone,
      idempotencyKey,
      policyAccepted: body.policy_accepted,
    });

    res.status(201).json(booking);
  })
);

publicRouter.get(
  "/bookings/:id/status",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const booking = await prisma.booking.findUnique({
      where: { id },
      include: { service: true },
    });
    if (!booking) throw new HttpError(404, "Booking not found");
    res.json(booking);
  })
);

const cancelSchema = z.object({ phone: z.string().min(5).max(30) });

publicRouter.post(
  "/bookings/:id/cancel",
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { phone } = cancelSchema.parse(req.body);
    const booking = await cancelBookingByClient({ bookingId: id, phone });
    res.json(booking);
  })
);

const mineQuerySchema = z.object({
  external_id: z.string().min(1),
  active_only: z.enum(["true", "false"]).optional(),
});

// Список записей клиента по его id в канале (Telegram/VK/MAX) — «История»/«Активные записи» в боте.
publicRouter.get(
  "/bookings/mine",
  asyncHandler(async (req, res) => {
    const { external_id, active_only } = mineQuerySchema.parse(req.query);
    const bookings = await listClientBookings({
      channel: req.channel as any,
      externalId: external_id,
      activeOnly: active_only === "true",
    });
    res.json(bookings);
  })
);

const cancelMineSchema = z.object({ external_id: z.string().min(1) });

publicRouter.post(
  "/bookings/:id/cancel-mine",
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { external_id } = cancelMineSchema.parse(req.body);
    const booking = await cancelBookingByExternalId({
      bookingId: id,
      channel: req.channel as any,
      externalId: external_id,
    });
    res.json(booking);
  })
);
