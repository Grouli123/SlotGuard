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

const ALLOWED_PATHS = [/^\/webhook\/(vk|max|shield-max)\/?$/, /^\/health\/?$/];

export function isWebhookOnlyHost(hostHeader: string | undefined): boolean {
  const host = (hostHeader ?? "").toLowerCase().split(":")[0];
  if (!host) return false;
  if (config.webhookOnlyHosts.includes(host)) return true;
  return TUNNEL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]", "::1"];

function hostname(hostHeader: string | undefined): string {
  const h = (hostHeader ?? "").toLowerCase().trim();
  return h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
}

export function tunnelGuard(req: Request, res: Response, next: NextFunction) {
  // X-Forwarded-Host — на случай, если туннель/прокси подменяет Host на localhost
  const viaTunnel = isWebhookOnlyHost(req.header("host")) || isWebhookOnlyHost(req.header("x-forwarded-host"));
  if (viaTunnel) {
    if (!ALLOWED_PATHS.some((re) => re.test(req.path))) return res.status(404).json({ error: "Not found" });
    return next();
  }
  // DNS rebinding: чужой сайт, чей домен указывает на 127.0.0.1, не должен обращаться к API
  const host = hostname(req.header("host"));
  if (!LOCAL_HOSTS.includes(host) && !config.allowedHosts.includes(host)) {
    return res.status(421).json({ error: "Misdirected request" });
  }
  next();
}
