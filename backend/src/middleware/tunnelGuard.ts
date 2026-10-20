import { NextFunction, Request, Response } from "express";
import { config } from "../config";

/**
 * Публичный туннель (ngrok, cloudflared и т.п.) нужен только для вебхуков ботов: VK и MAX
 * присылают события на публичный HTTPS-адрес. Всё остальное — админ-API, API записи, сайт —
 * через туннель недоступно: иначе любой в интернете получает вход в админку и API ботов
 * по адресу туннеля (аудит 21.10.2026: вход с учебным паролем через ngrok удался).
 *
 * Туннель узнаём по Host: известные домены туннелей + WEBHOOK_ONLY_HOSTS из .env.
 */
const TUNNEL_SUFFIXES = [
  ".ngrok-free.dev",
  ".ngrok-free.app",
  ".ngrok.app",
  ".ngrok.dev",
  ".ngrok.io",
  ".trycloudflare.com",
  ".loca.lt",
  ".localtunnel.me",
];

const ALLOWED_PATHS = [/^\/webhook\/(vk|max)\/?$/, /^\/health\/?$/];

export function isWebhookOnlyHost(hostHeader: string | undefined): boolean {
  const host = (hostHeader ?? "").toLowerCase().split(":")[0];
  if (!host) return false;
  if (config.webhookOnlyHosts.includes(host)) return true;
  return TUNNEL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export function tunnelGuard(req: Request, res: Response, next: NextFunction) {
  // X-Forwarded-Host — на случай, если туннель/прокси подменяет Host на localhost
  const viaTunnel = isWebhookOnlyHost(req.header("host")) || isWebhookOnlyHost(req.header("x-forwarded-host"));
  if (viaTunnel && !ALLOWED_PATHS.some((re) => re.test(req.path))) {
    return res.status(404).json({ error: "Not found" });
  }
  next();
}
