import { NextFunction, Request, Response } from "express";
import { HttpError } from "../lib/httpError";
import { verifyCsrfToken } from "../lib/csrf";

// Требуется только для канала "site" — публичной формы записи на сайте, где актуальна
// защита от подделки межсайтовых запросов. Боты авторизуются собственным API-ключом канала
// и не обслуживают браузерные сессии, поэтому CSRF на них не распространяется.
export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  if (req.channel !== "site") return next();

  const token = req.header("X-Csrf-Token") ?? req.body?.csrf_token;
  if (!token || !verifyCsrfToken(token)) {
    throw new HttpError(403, "Missing or invalid CSRF token", "CSRF_INVALID");
  }
  next();
}
