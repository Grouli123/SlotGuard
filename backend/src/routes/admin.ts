import {privacy as privacyRoutes} from "./privacy";
import {browser,boundary,createSession,clearSession} from "../lib/session";
import {observe} from "../lib/incidents";
import {hostReport} from "../shield/host";
import {policyReport} from "../shield/policy";
import {testMail,smtpSettings} from "../shield/smtp";
import {backup} from "../shield/health";
import {adminCard,readings} from "../shield/health";
import {manualCheck} from "../shield/tasks";
import {maxSettings} from "../shield/max";
import { checkAll } from "../lib/botGuard";
import { channels } from "../lib/incidents";
import * as schedule from "../services/schedule";
import { Router } from "express";
import argon2 from "argon2";
import { authenticator } from "otplib";
import { z } from "zod";
import { prisma } from "../db";
import { asyncHandler } from "../middleware/asyncHandler";
import { adminAuth } from "../middleware/adminAuth";
import { adminLoginRateLimit, adminRefreshRateLimit, adminTwoFactorRateLimit } from "../middleware/rateLimit";
import { isWeakAdminPassword, newPasswordProblem } from "../lib/passwordPolicy";
import { isPhone, normalizePhone } from "../lib/phone";
import { loginLockedMinutes, registerLoginFailure, registerLoginSuccess } from "../lib/loginGuard";
import { HttpError } from "../lib/httpError";
import { writeAudit } from "../lib/audit";
import { TOTP_ISSUER, consumeTotp, regenerateBackupCodes, totpStep, verifySecondFactor } from "../lib/twoFactor";
import { signAccessToken, signRefreshToken, verifyToken } from "../lib/jwt";
import {
  adminCancelBooking,
  blockRange,
  confirmBooking,
  deleteBooking,
  deleteSlot,
  findAvailableStartTimes,
  generateAvailabilityWindow,
  manualBooking,
  markVisit,
  rejectBooking,
  rescheduleBooking,
  unblockRange,
  unmarkVisit,
  updateBookingService,
} from "../services/slotBooking";
import { discountInfoForBookings } from "../lib/discounts";
import { adjustCourseSessions } from "../lib/courses";
import { getBookingAnalytics, getRevenue, getServiceAnalytics } from "../services/analytics";

export const adminRouter = Router();
adminRouter.use(boundary);
const dummyHash=argon2.hash(require("node:crypto").randomBytes(32));

function issueTokens(req:import("express").Request,res:import("express").Response,admin: { id: number; login: string; role: string; tokenVersion: number }) {
  if(browser(req))return createSession(res,admin);
  const payload = { sub: admin.id, login: admin.login, role: admin.role, ver: admin.tokenVersion };
  return { access_token: signAccessToken(payload), refresh_token: signRefreshToken(payload) };
}

const loginSchema = z.object({
  login: z.string().min(1).max(100),
  // argon2 хэширует пароль любой длины — без ограничения мегабайтный «пароль» нагружает CPU.
  password: z.string().min(1).max(256),
  // 6 цифр TOTP или резервный код «abcde-fghjk».
  totp_code: z.string().max(20).optional(),
});

adminRouter.post(
  "/login",
  adminLoginRateLimit,
  asyncHandler(async (req, res) => {
    const { login, password, totp_code } = loginSchema.parse(req.body);

    // Перебор пароля к одному логину блокируется независимо от IP (см. lib/loginGuard.ts)
    const lockedFor = loginLockedMinutes(login);
    if (lockedFor) {
      throw new HttpError(429, `Слишком много неудачных попыток входа. Попробуйте через ${lockedFor} мин.`, "LOGIN_LOCKED");
    }

    const admin = await prisma.admin.findUnique({ where: { login } });
    // Постоянная работа независимо от того, найден ли логин — против тайминг-атак на перебор логинов.
    const passwordHash=admin?.passwordHash ?? await dummyHash;
    const passwordValid = await argon2.verify(passwordHash, password).catch(() => false);

    if (!admin || !passwordValid || admin.role!=="admin") {
      registerLoginFailure(login);
      if(loginLockedMinutes(login))await observe("access","limited");
      if (admin) {
        await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "login_failed", actor: "authentication" });
      }
      throw new HttpError(401, "Invalid credentials");
    }

    if (admin.totpSecret) {
      const factor = await verifySecondFactor(admin, totp_code);
      if (!factor) {
        if (totp_code) {
          registerLoginFailure(login);
      if(loginLockedMinutes(login))await observe("access","limited");
          await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_login_failed", actor: admin.login });
        }
        throw new HttpError(401, "Invalid or missing 2FA code", "TOTP_REQUIRED");
      }
      if (factor === "backup_code") {
        const left = await prisma.adminBackupCode.count({ where: { adminId: admin.id, usedAt: null } });
        await writeAudit(prisma, {
          entityType: "admin",
          entityId: admin.id,
          action: "2fa_backup_code_used",
          actor: admin.login,
          details: { backup_codes_left: left },
        });
      }
    }

    registerLoginSuccess(login);
    // Слабый или общеизвестный пароль (в т.ч. учебный из seed): до смены доступна только смена пароля
    const mustChange = admin.mustChangePassword || isWeakAdminPassword(password, admin.login);
    if (mustChange !== admin.mustChangePassword) {
      await prisma.admin.update({ where: { id: admin.id }, data: { mustChangePassword: mustChange } });
    }
    await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "login", actor: "authentication" });
    const current=browser(req)?await prisma.admin.update({where:{id:admin.id,tokenVersion:admin.tokenVersion},data:{tokenVersion:{increment:1},totpPendingSecret:null}}):admin;
    res.json({ ...issueTokens(req,res,current), must_change_password: mustChange });
  })
);

const refreshSchema = z.object({ refresh_token: z.string().max(2048) });

adminRouter.post(
  "/refresh",
  adminRefreshRateLimit,
  asyncHandler(async (req, res) => {
    if(browser(req))return res.sendStatus(401);
    const { refresh_token } = refreshSchema.parse(req.body);
    let payload;
    try {
      payload = verifyToken(refresh_token, "refresh");
    } catch {
      throw new HttpError(401, "Invalid or expired refresh token");
    }
    // Берём логин и роль из БД, а не из токена: удалённый админ не продлит доступ,
    // а смена роли вступает в силу при следующем обновлении токена.
    const admin = await prisma.admin.findUnique({ where: { id: payload.sub } });
    // Версия не совпала — сессия отозвана (выход, включение/отключение 2FA).
    if (!admin || admin.tokenVersion !== payload.ver) throw new HttpError(401, "Invalid or expired refresh token");
    res.json({
      access_token: signAccessToken({ sub: admin.id, login: admin.login, role: admin.role, ver: admin.tokenVersion }),
    });
  })
);

adminRouter.use(adminAuth);
adminRouter.get("/session",(_req,res)=>res.json({authenticated:true}));
adminRouter.use((req,res,next)=>{
  if(["POST","PATCH","DELETE","PUT"].includes(req.method)){
    const id=req.admin!.id;
    res.once("finish",()=>{
      const route=req.route?.path;
      if(typeof route!=="string"||res.statusCode>=400)return;
      void writeAudit(prisma,{entityType:"security",entityId:id,action:req.method+" "+route,actor:"admin:"+id})
        .catch(()=>console.warn("Audit unavailable"));
    });
  }
  next();
});
adminRouter.use("/privacy",privacyRoutes);
adminRouter.get("/shield/actions",asyncHandler(async(req,res)=>{
  const query=z.string().max(48).regex(/^[а-яёa-z0-9_ /:-]*$/i).default("").parse(req.query.q);
  const items=await prisma.auditLog.findMany({where:{entityType:{in:["security","admin","shield","consent"]},action:{contains:query,mode:"insensitive"}},select:{id:true,action:true,timestamp:true},take:50,orderBy:{id:"desc"}});
  res.json(items.map(i=>({...i,level:i.action.includes("failed")?"warning":"info"})));
}));
adminRouter.get("/shield",asyncHandler(async (req,res)=>{
  const severity=z.enum(["warning","critical"]).optional().parse(req.query.severity);
  const [rows,maxAdmin,openCount,incidents]=await Promise.all([
    readings(),adminCard(),prisma.shieldIncident.count({where:{openKey:{not:null}}}),
    prisma.shieldIncident.findMany({where:{severity},take:100,orderBy:{lastAt:"desc"},
      include:{deliveries:{select:{channel:true,phase:true,state:true,attempts:true,lastAt:true}}}})
  ]);
  const privacy={...policyReport(),backup:await backup(),testReady:!!smtpSettings(true),
    smtp:await prisma.shieldReading.findUnique({where:{source:"smtp-test"},select:{checkedAt:true,state:true,successAt:true}}),
    history:await prisma.shieldDelivery.findMany({where:{channel:"email"},orderBy:{lastAt:{sort:"desc",nulls:"last"}},take:8,select:{state:true,lastAt:true,attempts:true}})};
  res.set("Cache-Control","no-store").json({host:await hostReport(),privacy,rows,maxAdmin,openCount,incidents:incidents.map(({ackBy,openKey,...rest})=>rest),channels:channels()});
}));
adminRouter.post("/shield/:id/ack",asyncHandler(async(req,res)=>{
  const id=z.string().uuid().parse(req.params.id);
  const result=await prisma.shieldIncident.updateMany({where:{id,status:"open"},
    data:{status:"acknowledged",ackAt:new Date(),ackBy:req.admin!.id}});
  res.json({updated:result.count});
}));

adminRouter.post("/shield/smtp-test",asyncHandler(async(req,res)=>{
  const status=await testMail(req.admin!.id);
  res.status(status).json({accepted:status===200});
}));
adminRouter.post("/shield/max-check",asyncHandler(async(_req,res)=>{
  if(!maxSettings())return res.status(409).json({error:"MAX не настроен"});
  const checked=await manualCheck(()=>checkAll(true,true));
  if(checked===null)return res.sendStatus(429);
  res.json({checked});
}));
adminRouter.post("/shield/check",asyncHandler(async(_req,res)=>{
  const checked=await manualCheck(()=>checkAll(true));
  if(checked===null)return res.sendStatus(429);
  res.json({checked});
}));

// Выход отзывает все сессии администратора (на всех устройствах): токены из localStorage
// мог унести кто-то ещё, а удалить их на клиенте недостаточно.
adminRouter.post(
  "/logout",
  asyncHandler(async (req, res) => {
    const admin = await prisma.admin.update({
      where: { id: req.admin!.id },
      data: { tokenVersion: { increment: 1 }, totpPendingSecret: null },
    });
    await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "logout_all_sessions", actor: admin.login });
    clearSession(res);
    res.json({ ok: true });
  })
);

// --- Смена пароля ---
// Текущий пароль + код 2FA (если включена); новый пароль — по политике (lib/passwordPolicy.ts).
// Смена отзывает все прежние сессии, этой вкладке выдаются новые токены.
const passwordSchema = z.object({
  current_password: z.string().min(1).max(256),
  new_password: z.string().min(1).max(256),
  totp_code: z.string().max(20).optional(),
});

adminRouter.post(
  "/password",
  adminLoginRateLimit,
  asyncHandler(async (req, res) => {
    const { current_password, new_password, totp_code } = passwordSchema.parse(req.body);
    const admin = await currentAdmin(req.admin!.id);
    if (!(await argon2.verify(admin.passwordHash, current_password).catch(() => false))) {
      registerLoginFailure(admin.login);
      throw new HttpError(400, "Текущий пароль указан неверно", "WRONG_PASSWORD");
    }
    if (admin.totpSecret && !(await verifySecondFactor(admin, totp_code))) {
      throw new HttpError(400, "Нужен действующий код 2FA", "TOTP_REQUIRED");
    }
    const problem = newPasswordProblem(new_password, admin.login);
    if (problem) throw new HttpError(400, problem, "WEAK_PASSWORD");
    if (new_password === current_password) throw new HttpError(400, "Новый пароль совпадает с текущим", "WEAK_PASSWORD");

    const updated = await prisma.admin.update({
      where: { id: admin.id },
      data: {
        passwordHash: await argon2.hash(new_password, { type: argon2.argon2id }),
        mustChangePassword: false,
        totpPendingSecret: null,
        tokenVersion: { increment: 1 },
      },
    });
    await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "password_changed", actor: admin.login });
    res.json(issueTokens(req,res,updated));
  })
);

// --- Двухфакторная аутентификация (TOTP) ---

async function currentAdmin(id: number) {
  const admin = await prisma.admin.findUnique({ where: { id } });
  if (!admin) throw new HttpError(401, "Invalid or expired token");
  return admin;
}

adminRouter.get(
  "/2fa/status",
  asyncHandler(async (req, res) => {
    const admin = await currentAdmin(req.admin!.id);
    const backupCodesLeft = admin.totpSecret
      ? await prisma.adminBackupCode.count({ where: { adminId: admin.id, usedAt: null } })
      : 0;
    res.json({ enabled: Boolean(admin.totpSecret), backup_codes_left: backupCodesLeft });
  })
);

// Выдаёт новый секрет как ожидающий: вход он не меняет, пока не подтверждён кодом в /2fa/enable.
adminRouter.post(
  "/2fa/setup",
  adminTwoFactorRateLimit,
  asyncHandler(async (req, res) => {
    const admin = await currentAdmin(req.admin!.id);
    const password=z.string().min(1).max(256).parse(req.body?.password);
    if(!await argon2.verify(admin.passwordHash,password).catch(()=>false))throw new HttpError(403,"Неверный пароль");
    if (admin.totpSecret) throw new HttpError(409, "2FA is already enabled", "TOTP_ALREADY_ENABLED");
    const secret = authenticator.generateSecret();
    await prisma.admin.update({ where: { id: admin.id, tokenVersion: admin.tokenVersion, totpSecret: null }, data: { totpPendingSecret: secret } });
    await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_setup_started", actor: admin.login });
    res.json({ secret, otpauth_url: authenticator.keyuri(admin.login, TOTP_ISSUER, secret) });
  })
);

const totpCodeSchema = z.object({ code: z.string().min(1).max(20) });

adminRouter.post(
  "/2fa/enable",
  adminTwoFactorRateLimit,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const admin = await currentAdmin(req.admin!.id);
    if (admin.totpSecret) throw new HttpError(409, "2FA is already enabled", "TOTP_ALREADY_ENABLED");
    if (!admin.totpPendingSecret) throw new HttpError(400, "Start 2FA setup first", "TOTP_SETUP_REQUIRED");
    const step = totpStep(code.trim(), admin.totpPendingSecret);
    if (step === null) {
      await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_enable_failed", actor: admin.login });
      throw new HttpError(400, "Invalid 2FA code", "TOTP_INVALID");
    }
    // Новая версия сессий: все прежние токены (выданные до 2FA) отзываются, текущая вкладка
    // получает новые токены в ответе.
    const updated = await prisma.admin.update({
      where: { id: admin.id, tokenVersion: admin.tokenVersion, totpSecret: null, totpPendingSecret: admin.totpPendingSecret },
      data: {
        totpSecret: admin.totpPendingSecret,
        totpPendingSecret: null,
        totpLastStep: step,
        tokenVersion: { increment: 1 },
      },
    });
    const backupCodes = await regenerateBackupCodes(admin.id);
    await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_enabled", actor: admin.login });
    res.json({ enabled: true, backup_codes: backupCodes, ...issueTokens(req,res,updated) });
  })
);

const disableSchema = z.object({ password: z.string().min(1).max(256), code: z.string().min(1).max(20) });

// Отключение требует и пароль, и второй фактор: украденного access-токена недостаточно.
adminRouter.post(
  "/2fa/disable",
  adminTwoFactorRateLimit,
  asyncHandler(async (req, res) => {
    const { password, code } = disableSchema.parse(req.body);
    const admin = await currentAdmin(req.admin!.id);
    if (!admin.totpSecret) throw new HttpError(409, "2FA is not enabled", "TOTP_NOT_ENABLED");
    const passwordValid = await argon2.verify(admin.passwordHash, password).catch(() => false);
    const factor = passwordValid ? await verifySecondFactor(admin, code) : null;
    if (!factor) {
      await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_disable_failed", actor: admin.login });
      throw new HttpError(400, "Invalid password or 2FA code", "TOTP_INVALID");
    }
    const [updated] = await prisma.$transaction([
      prisma.admin.update({
        where: { id: admin.id },
        data: { totpSecret: null, totpPendingSecret: null, totpLastStep: null, tokenVersion: { increment: 1 } },
      }),
      prisma.adminBackupCode.deleteMany({ where: { adminId: admin.id } }),
    ]);
    await writeAudit(prisma, {
      entityType: "admin",
      entityId: admin.id,
      action: "2fa_disabled",
      actor: admin.login,
      details: { factor },
    });
    res.json({ enabled: false, ...issueTokens(req,res,updated) });
  })
);

// Новый набор резервных кодов (старые перестают действовать). Только по коду из приложения:
// резервным кодом нельзя выпустить себе новые.
adminRouter.post(
  "/2fa/backup-codes",
  adminTwoFactorRateLimit,
  asyncHandler(async (req, res) => {
    const { code } = totpCodeSchema.parse(req.body);
    const admin = await currentAdmin(req.admin!.id);
    if (!admin.totpSecret) throw new HttpError(409, "2FA is not enabled", "TOTP_NOT_ENABLED");
    if (!(await consumeTotp(admin.id, code.trim(), admin.totpSecret))) {
      await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_backup_codes_failed", actor: admin.login });
      throw new HttpError(400, "Invalid 2FA code", "TOTP_INVALID");
    }
    const backupCodes = await regenerateBackupCodes(admin.id);
    await writeAudit(prisma, { entityType: "admin", entityId: admin.id, action: "2fa_backup_codes_regenerated", actor: admin.login });
    res.json({ backup_codes: backupCodes });
  })
);

adminRouter.get(
  "/services",
  asyncHandler(async (req, res) => {
    const services = await prisma.service.findMany({ orderBy: { id: "asc" } });
    res.json(services);
  })
);

const createServiceSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  duration_minutes: z.number().int().positive(),
  price: z.number().nonnegative(),
  category: z.enum(["manual", "apparatus"]).optional(),
  kind: z.enum(["single", "complex"]).optional(),
});

adminRouter.post(
  "/services",
  asyncHandler(async (req, res) => {
    const body = createServiceSchema.parse(req.body);
    const service = await prisma.service.create({
      data: {
        name: body.name,
        description: body.description,
        durationMinutes: body.duration_minutes,
        price: body.price,
        category: body.category,
        kind: body.kind,
      },
    });
    res.status(201).json(service);
  })
);

const updateServiceSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
  duration_minutes: z.number().int().positive().optional(),
  price: z.number().nonnegative().optional(),
  category: z.enum(["manual", "apparatus"]).optional(),
  kind: z.enum(["single", "complex"]).optional(),
  is_active: z.boolean().optional(),
});

adminRouter.patch(
  "/services/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid service id");
    const body = updateServiceSchema.parse(req.body);

    const existing = await prisma.service.findUnique({ where: { id } });
    if (!existing) throw new HttpError(404, "Service not found");

    const service = await prisma.service.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.duration_minutes !== undefined ? { durationMinutes: body.duration_minutes } : {}),
        ...(body.price !== undefined ? { price: body.price } : {}),
        ...(body.category !== undefined ? { category: body.category } : {}),
        ...(body.kind !== undefined ? { kind: body.kind } : {}),
        ...(body.is_active !== undefined ? { isActive: body.is_active } : {}),
      },
    });
    res.json(service);
  })
);

adminRouter.delete(
  "/services/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid service id");

    const existing = await prisma.service.findUnique({ where: { id } });
    if (!existing) throw new HttpError(404, "Service not found");

    const bookingsCount = await prisma.booking.count({ where: { serviceId: id } });
    if (bookingsCount > 0) {
      throw new HttpError(
        409,
        "Нельзя удалить услугу с историей записей — скройте её вместо удаления",
        "SERVICE_HAS_BOOKINGS"
      );
    }

    await prisma.service.delete({ where: { id } });
    res.status(204).send();
  })
);

adminRouter.get(
  "/masters",
  asyncHandler(async (req, res) => {
    const masters = await prisma.master.findMany({ orderBy: { id: "asc" } });
    res.json(masters);
  })
);

const listBookingsQuery = z.object({
  id: z.coerce.number().int().positive().max(2147483647).optional(),
  status: z
    .enum(["free", "pending_confirmation", "confirmed", "blocked_manual", "cancelled"])
    .optional(),
});

adminRouter.get(
  "/bookings",
  asyncHandler(async (req, res) => {
    const { status, id } = listBookingsQuery.parse(req.query);
    const bookings = await prisma.booking.findMany({
      where: { ...(status ? { status } : {}), ...(id ? { id } : {}) },
      include: { client: true, service: true },
      orderBy: { createdAt: "desc" },
    });
    // Пометки для мастера: первый визит, пришёл по приглашению, есть бонус за друга
    const discounts = await discountInfoForBookings(bookings);
    res.json(bookings.map((b) => ({ ...b, discount: discounts.get(b.id) })));
  })
);

const visitSchema = z.object({
  discount: z.enum(["first_visit", "referee", "referrer_bonus"]).nullable(),
  // Сеанс по купленному курсу: списать сеанс, к оплате 0 ₽
  use_course: z.boolean().optional(),
});

// «Клиент пришёл»: фиксирует визит и применённую скидку (от этого считаются бонусы «Приведи друга»)
adminRouter.post(
  "/bookings/:id/visit",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { discount, use_course } = visitSchema.parse(req.body);
    res.json(await markVisit({ bookingId: id, discount, useCourse: use_course, actor: `admin:${req.admin!.login}` }));
  })
);

const courseSessionsSchema = z.object({ delta: z.union([z.literal(1), z.literal(-1)]) });

// Ручное списание (delta 1) или возврат (delta -1) сеанса курса — сеанс прошёл без записи в системе
adminRouter.post(
  "/courses/:id/sessions",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid course id");
    const { delta } = courseSessionsSchema.parse(req.body);
    res.json(await adjustCourseSessions({ courseId: id, delta, actor: `admin:${req.admin!.login}` }));
  })
);

adminRouter.delete(
  "/bookings/:id/visit",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    res.json(await unmarkVisit({ bookingId: id, actor: `admin:${req.admin!.login}` }));
  })
);

adminRouter.post(
  "/bookings/:id/confirm",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const booking = await confirmBooking({
      verified:z.boolean().optional().parse(req.body?.verified),
      bookingId: id,
      adminId: req.admin!.id,
      actor: `admin:${req.admin!.login}`,
    });
    res.json(booking);
  })
);

const rejectSchema = z.object({ reason: z.string().max(500).optional() });

adminRouter.post(
  "/bookings/:id/reject",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { reason } = rejectSchema.parse(req.body ?? {});
    const booking = await rejectBooking({
      bookingId: id,
      actor: `admin:${req.admin!.login}`,
      reason,
    });
    res.json(booking);
  })
);

// «Отклонить и заблокировать»: телефон и аккаунт мессенджера заявки — в чёрный список
// (ложные записи от конкурентов, спам). Неподтверждённая заявка отклоняется.
adminRouter.post(
  "/bookings/:id/block",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { reason } = rejectSchema.parse(req.body ?? {});
    const booking = await prisma.booking.findUnique({ where: { id }, include: { client: true } });
    if (!booking) throw new HttpError(404, "Booking not found");

    const entries = [{ kind: "phone", value: normalizePhone(booking.client.phone) }];
    if (booking.channelUserId && ["telegram", "vk", "max"].includes(booking.channel)) {
      entries.push({ kind: booking.channel, value: booking.channelUserId });
    }
    for (const e of entries) {
      await prisma.blockedContact.upsert({
        where: { kind_value: e },
        create: { ...e, reason: reason ?? `заявка №${id}` },
        update: {},
      });
    }
    if (booking.status === "pending_confirmation") {
      await rejectBooking({ bookingId: id, actor: `admin:${req.admin!.login}`, reason: reason ?? "Заблокировано" });
    }
    await writeAudit(prisma, { entityType: "booking", entityId: id, action: "contact_blocked", actor: `admin:${req.admin!.login}`, details: { kinds: entries.map((e) => e.kind) } });
    res.json({ ok: true, blocked: entries.length });
  })
);

adminRouter.get(
  "/blocked",
  asyncHandler(async (_req, res) => {
    res.json(await prisma.blockedContact.findMany({ orderBy: { createdAt: "desc" }, take: 500 }));
  })
);

adminRouter.delete(
  "/blocked/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid id");
    await prisma.blockedContact.delete({ where: { id } }).catch(() => {
      throw new HttpError(404, "Not found");
    });
    await writeAudit(prisma, { entityType: "blocked_contact", entityId: id, action: "unblocked", actor: `admin:${req.admin!.login}` });
    res.json({ ok: true });
  })
);

const cancelBookingSchema = z.object({ reason: z.string().max(500).optional() });

adminRouter.post(
  "/bookings/:id/cancel",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { reason } = cancelBookingSchema.parse(req.body ?? {});
    const booking = await adminCancelBooking({
      bookingId: id,
      actor: `admin:${req.admin!.login}`,
      reason,
    });
    res.json(booking);
  })
);

const changeBookingServiceSchema = z.object({ service_id: z.number().int().positive() });

adminRouter.post(
  "/bookings/:id/service",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { service_id } = changeBookingServiceSchema.parse(req.body);
    const booking = await updateBookingService({
      bookingId: id,
      serviceId: service_id,
      actor: `admin:${req.admin!.login}`,
    });
    res.json(booking);
  })
);

adminRouter.delete(
  "/bookings/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    await deleteBooking({ bookingId: id, actor: `admin:${req.admin!.login}` });
    res.status(204).send();
  })
);

const manualBookingSchema = z.object({
  friend_request:z.object({code:z.string().regex(/^LAVI-[A-F0-9]{16}$/),requested:z.literal(true)}).strict().optional(),
  master_id: z.number().int().positive().optional(),
  service_id: z.number().int().positive(),
  start_at: z.string().min(1),
  client_name: z.string().trim().min(1).max(200),
  client_phone: z.string().max(30).refine(isPhone, "Invalid phone"),
});

adminRouter.post(
  "/bookings/manual",
  asyncHandler(async (req, res) => {
    const body = manualBookingSchema.parse(req.body);
    const startAt = new Date(body.start_at);
    if (Number.isNaN(startAt.getTime())) throw new HttpError(400, "Invalid start_at", "INVALID_START_AT");
    const booking = await manualBooking({
      requestedInvitation:body.friend_request?.code,
      adminId: req.admin!.id,
      actor: `admin:${req.admin!.login}`,
      masterId: body.master_id,
      serviceId: body.service_id,
      startAt,
      clientName: body.client_name,
      clientPhone: body.client_phone,
    });
    res.status(201).json(booking);
  })
);

const rescheduleSchema = z.object({ start_at: z.string().min(1) });

adminRouter.post(
  "/bookings/:id/reschedule",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid booking id");
    const { start_at } = rescheduleSchema.parse(req.body);
    const targetStartAt = new Date(start_at);
    if (Number.isNaN(targetStartAt.getTime())) throw new HttpError(400, "Invalid start_at", "INVALID_START_AT");
    const booking = await rescheduleBooking({
      bookingId: id,
      targetStartAt,
      actor: `admin:${req.admin!.login}`,
    });
    res.json(booking);
  })
);

const availableStartsQuery = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  service_id: z.coerce.number().int().positive(),
  master_id: z.coerce.number().int().positive().optional(),
});

// Свободные времена начала на дату+услугу для формы переноса записи в админке (тот же
// расчёт, что и публичный /api/slots, но под JWT вместо X-Api-Key). Прошедшее время не
// скрываем — мастер может перенести запись задним числом.
adminRouter.get(
  "/slots/available",
  asyncHandler(async (req, res) => {
    const { date, service_id, master_id } = availableStartsQuery.parse(req.query);
    const starts = await findAvailableStartTimes({
      date,
      serviceId: service_id,
      masterId: master_id,
      includePast: true,
    });
    res.json(starts.map((startAt) => ({ startAt: startAt.toISOString() })));
  })
);

const calendarQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  master_id: z.coerce.number().int().positive().optional(),
});

adminRouter.get(
  "/calendar",
  asyncHandler(async (req, res) => {
    const { from, to, master_id } = calendarQuery.parse(req.query);
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);

    // Окна доступности — фон дня (открыто/заблокировано). Брони — отдельные интервалы
    // поверх фона (позиционируются на клиенте по startAt/endAt), а не одна на ячейку.
    const [windows, bookings] = await Promise.all([
      prisma.timeSlot.findMany({
        where: {
          startAt: { lt: toDate },
          endAt: { gt: fromDate },
          ...(master_id ? { masterId: master_id } : {}),
        },
        include: { master: true },
        orderBy: { startAt: "asc" },
      }),
      prisma.booking.findMany({
        where: {
          startAt: { lt: toDate },
          endAt: { gt: fromDate },
          status: { in: ["pending_confirmation", "confirmed"] },
          ...(master_id ? { masterId: master_id } : {}),
        },
        include: { client: true, service: true },
        orderBy: { startAt: "asc" },
      }),
    ]);

    res.json({ windows, bookings });
  })
);

const blockRangeSchema = z.object({
  master_id: z.number().int().positive(),
  from: z.string().min(1),
  to: z.string().min(1),
  reason: z.string().max(300).optional(),
});

adminRouter.post(
  "/slots/block",
  asyncHandler(async (req, res) => {
    const body = blockRangeSchema.parse(req.body);
    const from = new Date(body.from);
    const to = new Date(body.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw new HttpError(400, "Invalid from/to", "INVALID_RANGE");
    }
    const windows = await blockRange({
      actor: `admin:${req.admin!.login}`,
      masterId: body.master_id,
      from,
      to,
      reason: body.reason,
    });
    res.json(windows);
  })
);

adminRouter.post(
  "/slots/:id/unblock",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid slot id");
    const window = await unblockRange({ actor: `admin:${req.admin!.login}`, windowId: id });
    res.json(window);
  })
);

adminRouter.delete(
  "/slots/:id",
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "Invalid slot id");
    await deleteSlot({ actor: `admin:${req.admin!.login}`, slotId: id });
    res.status(204).send();
  })
);

adminRouter.get("/schedule/:masterId", asyncHandler(async (req, res) => {
  const masterId = schedule.id.parse(Number(req.params.masterId));
  const rule = await prisma.scheduleRule.findUnique({ where: { masterId } });
  const closures = await prisma.scheduleClosure.findMany({
    where: { masterId, endAt: { gt: new Date() } }, orderBy: { startAt: "asc" },
  });
  res.json({ rule, closures, zone: schedule.zone, today: schedule.today() });
}));

adminRouter.post("/schedule/open", asyncHandler(async (req, res) => {
  res.json(await schedule.openSchedule(schedule.pattern.parse(req.body), `admin:${req.admin!.login}`));
}));

adminRouter.post("/schedule/close", asyncHandler(async (req, res) => {
  res.json(await schedule.closeSchedule(schedule.closure.parse(req.body), `admin:${req.admin!.login}`));
}));

adminRouter.delete("/schedule/:masterId/rule", asyncHandler(async (req, res) => {
  await schedule.removeSetting(schedule.id.parse(Number(req.params.masterId)), undefined, `admin:${req.admin!.login}`);
  res.sendStatus(204);
}));

adminRouter.delete("/schedule/:masterId/closures/:id", asyncHandler(async (req, res) => {
  await schedule.removeSetting(schedule.id.parse(Number(req.params.masterId)), schedule.id.parse(Number(req.params.id)), `admin:${req.admin!.login}`);
  res.sendStatus(204);
}));

const generateWindowSchema = z.object({
  master_id: schedule.id,
  date: schedule.day,
  work_start: schedule.clock.default("10:00"),
  work_end: schedule.clock.default("19:00"),
});

adminRouter.post(
  "/slots/generate",
  asyncHandler(async (req, res) => {
    const body = generateWindowSchema.parse(req.body);
    const window = await generateAvailabilityWindow({
      masterId: body.master_id,
      date: body.date,
      workStart: body.work_start,
      workEnd: body.work_end,
    });
    res.status(201).json({ created: 1, window });
  })
);

const analyticsQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

adminRouter.get(
  "/analytics",
  asyncHandler(async (req, res) => {
    const { from, to } = analyticsQuery.parse(req.query);
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);
    const stats = await getBookingAnalytics(fromDate, toDate);
    res.json(stats);
  })
);

adminRouter.get(
  "/analytics/services",
  asyncHandler(async (req, res) => {
    const { from, to } = analyticsQuery.parse(req.query);
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);
    const stats = await getServiceAnalytics(fromDate, toDate);
    res.json(stats);
  })
);

adminRouter.get(
  "/analytics/revenue",
  asyncHandler(async (req, res) => {
    const { from, to } = analyticsQuery.parse(req.query);
    const fromDate = new Date(`${from}T00:00:00`);
    const toDate = new Date(`${to}T00:00:00`);
    const revenue = await getRevenue(fromDate, toDate);
    res.json({ revenue });
  })
);
