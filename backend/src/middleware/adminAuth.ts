import { NextFunction, Request, Response } from "express";
import { prisma } from "../db";
import { HttpError } from "../lib/httpError";
import { verifyToken } from "../lib/jwt";

const PASSWORD_CHANGE_ALLOWED = ["/password", "/2fa/status", "/logout"];

export async function adminAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.header("Authorization");
  if (!header?.startsWith("Bearer ")) {
    return next(new HttpError(401, "Missing bearer token"));
  }
  const token = header.slice("Bearer ".length);
  let payload;
  try {
    // Только access-токен: refresh-токен (живёт 7 дней) и любые другие JWT здесь не принимаются.
    payload = verifyToken(token, "access");
  } catch {
    return next(new HttpError(401, "Invalid or expired token"));
  }
  try {
    // Сверяем версию сессий с БД: после выхода или смены 2FA старые токены сразу перестают работать.
    const admin = await prisma.admin.findUnique({ where: { id: payload.sub } });
    if (!admin || admin.tokenVersion !== payload.ver) {
      return next(new HttpError(401, "Invalid or expired token"));
    }
    // Слабый/учебный пароль: пока не сменён, разрешены только смена пароля, статус 2FA и выход
    if (admin.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.includes(req.path)) {
      return next(new HttpError(403, "Сначала смените пароль: раздел «Безопасность»", "PASSWORD_CHANGE_REQUIRED"));
    }
    req.admin = { id: admin.id, login: admin.login, role: admin.role };
    next();
  } catch (err) {
    next(err);
  }
}
