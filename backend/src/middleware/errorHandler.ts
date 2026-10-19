import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { HttpError } from "../lib/httpError";

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: NextFunction
) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Validation failed", details: err.flatten() });
  }
  // Ошибки разбора тела запроса (битый JSON, слишком большое тело) — это ошибка клиента, а не 500.
  const bodyError = err as { type?: string; status?: number };
  if (bodyError?.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Malformed JSON body" });
  }
  if (bodyError?.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large" });
  }
  // Подробности (стек, SQL, данные клиентов) — только в лог сервера, клиенту — общий текст.
  console.error(`[error] ${req.method} ${req.path}:`, err);
  return res.status(500).json({ error: "Internal server error" });
}
