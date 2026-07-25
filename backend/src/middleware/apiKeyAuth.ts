import { NextFunction, Request, Response } from "express";
import { config } from "../config";
import { HttpError } from "../lib/httpError";

// Публичные эндпоинты требуют заголовок X-Api-Key, уникальный для каждого канала
// (сайт, telegram-бот, vk-бот, max-бот). Так компрометация одного ключа не задевает остальные.
export function apiKeyAuth(req: Request, res: Response, next: NextFunction) {
  const key = req.header("X-Api-Key");
  if (!key) {
    throw new HttpError(401, "Missing X-Api-Key header");
  }
  const channel = config.channelApiKeys.get(key);
  if (!channel) {
    throw new HttpError(403, "Invalid API key");
  }
  req.channel = channel;
  next();
}
