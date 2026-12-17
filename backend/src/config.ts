import "dotenv/config";
import {allowed} from "./shield/policy";
import { createHmac } from "crypto";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  // Только этот компьютер: иначе админ-API доступен всей локальной сети (Wi-Fi). В Docker —
  // 0.0.0.0 (наружу порт всё равно публикуется на 127.0.0.1, см. docker-compose.yml).
  host: process.env.HOST ?? "127.0.0.1",
  nodeEnv: process.env.NODE_ENV ?? "development",

  databaseUrl: required("DATABASE_URL"),

  jwtSecret: required("JWT_SECRET"),
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? "15m",
  jwtRefreshTtl: process.env.JWT_REFRESH_TTL ?? "7d",

  // CSRF-токены формы выдаются анонимно, поэтому их секрет НИКОГДА не должен совпадать с секретом
  // токенов админки. Если CSRF_SECRET не задан, выводим отдельный ключ из JWT_SECRET через HMAC.
  // "||", а не "??" — CSRF_SECRET="" (пустая строка в .env) не должен считаться заданным значением.
  csrfSecret:
    process.env.CSRF_SECRET ||
    createHmac("sha256", required("JWT_SECRET")).update("slotguard:csrf-secret:v1").digest("hex"),

  // Серверный ключ Яндекс SmartCaptcha (капча на форме записи сайта). Пусто = проверка отключена (dev).
  smartCaptchaServerKey: process.env.SMARTCAPTCHA_SERVER_KEY,

  // Публичный адрес сайта — для ссылок на Политику и Согласие в сообщениях ботов.
  sitePublicUrl: (process.env.SITE_PUBLIC_URL ?? "").replace(/\/+$/, ""),

  // Откуда браузеру разрешено обращаться к API (сайт и админ-панель). Через запятую.
  // Запросы без Origin (боты, сервер-сервер) CORS не касается.
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:8080,http://localhost:5173")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  // Сколько обратных прокси (nginx и т.п.) стоит перед backend: нужно, чтобы лимиты запросов
  // считались по реальному IP клиента, а не по IP прокси. 0 — backend смотрит прямо в интернет.
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  // Адреса, через которые доступны только вебхуки ботов (свой туннель/прокси), через запятую.
  // Известные домены ngrok/cloudflared распознаются и без этого — см. middleware/tunnelGuard.ts.
  // Домены, по которым принимается весь API (кроме localhost). Остальные — 421 (DNS rebinding).
  allowedHosts: (process.env.ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
  webhookOnlyHosts: (process.env.WEBHOOK_ONLY_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),

  // Каждому каналу — свой ключ. Формат: "site:key1,telegram:key2,vk:key3"
  channelApiKeys: parseChannelKeys(process.env.CHANNEL_API_KEYS ?? ""),
  channelApiKeysByName: reverseChannelKeys(process.env.CHANNEL_API_KEYS ?? ""),

  // Куда боты-адаптеры ходят за REST API (сам backend, обычно localhost)
  internalApiBaseUrl: process.env.INTERNAL_API_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}/api`,

  pendingConfirmationTtlMinutes: Number(
    process.env.PENDING_CONFIRMATION_TTL_MINUTES ?? 120
  ),
  // Неподтверждённая запись отменяется не позже чем за столько минут до визита (даже если TTL
  // ещё не истёк): иначе запись на ближайшее время отменялась бы уже после начала сеанса.
  pendingCancelBeforeStartMinutes: Number(
    process.env.PENDING_CANCEL_BEFORE_START_MINUTES ?? 30
  ),
  // Минимальный запас до начала сеанса при записи клиентом (сайт/боты): раньше «сейчас + N мин»
  // время не предлагается и заявка отклоняется — мастеру нужно успеть позвонить и подготовиться.
  bookingMinLeadMinutes: Number(process.env.BOOKING_MIN_LEAD_MINUTES ?? 60),
  autoCancelCheckIntervalMinutes: Number(
    process.env.AUTO_CANCEL_CHECK_INTERVAL_MINUTES ?? 5
  ),
  maxPendingBookingsPerPhone: Number(
    process.env.MAX_PENDING_BOOKINGS_PER_PHONE ?? 2
  ),
  // Напоминание о визите — за столько часов до начала; проверка раз в N минут
  // (напоминание приходит в пределах этих минут после отметки «за 3 часа»). См. lib/clientNotifications.ts.
  reminderHoursBefore: Number(process.env.REMINDER_HOURS_BEFORE ?? 3),
  reminderCheckIntervalMinutes: Number(
    process.env.REMINDER_CHECK_INTERVAL_MINUTES ?? 5
  ),

  // Буферы вокруг длительности услуги — переодевание+душ до процедуры и душ+отдых после.
  // Кабинет физически занят [start - preBuffer, start + duration + postBuffer), а не только
  // временем самого сеанса — см. assertSlotAvailable в services/slotBooking.ts.
  bookingPreBufferMinutes: Number(process.env.BOOKING_PRE_BUFFER_MINUTES ?? 15),
  bookingPostBufferMinutes: Number(process.env.BOOKING_POST_BUFFER_MINUTES ?? 20),
  // Шаг перебора кандидатов времени начала при поиске свободных интервалов (UI-гранулярность,
  // не привязана к длительности услуги).
  bookingSlotStepMinutes: Number(process.env.BOOKING_SLOT_STEP_MINUTES ?? 15),

  adminBotToken: allowed("telegram") ? process.env.ADMIN_BOT_TOKEN : undefined,
  adminBotChatId: process.env.ADMIN_BOT_CHAT_ID,

  clientBotToken: allowed("telegram") ? process.env.CLIENT_BOT_TOKEN : undefined,

  vk: {
    groupToken: allowed("vk") ? process.env.VK_GROUP_TOKEN : undefined,
    groupId: process.env.VK_GROUP_ID ? Number(process.env.VK_GROUP_ID) : undefined,
    confirmationCode: process.env.VK_CONFIRMATION_CODE,
    secretKey: process.env.VK_SECRET_KEY,
  },

  // ВНИМАНИЕ: точная схема Bot API MAX не подтверждена (платформа молодая, см. README раздел
  // "MAX-бот"). Значения ниже — заготовка под будущую сверку с актуальной документацией.
  max: {
    botToken: allowed("max") ? process.env.MAX_BOT_TOKEN : undefined,
    webhookSecret: process.env.MAX_WEBHOOK_SECRET,
    apiBaseUrl: process.env.MAX_API_BASE_URL ?? "https://platform-api.max.ru",
  },
};

/**
 * Проверки безопасности конфигурации. В production при нарушении процесс не стартует —
 * лучше упасть при деплое, чем работать с учебным паролем или публично известным ключом.
 * В development те же проблемы выводятся предупреждениями.
 */
export function assertSecureConfig(): void {
  const problems: string[] = [];
  const isProd = config.nodeEnv === "production";

  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED==="0") problems.push("TLS certificate checks required");
  if (config.jwtSecret.length < 32 || /change-me/i.test(config.jwtSecret)) {
    problems.push("JWT_SECRET слишком короткий или учебный — сгенерируйте: openssl rand -hex 32");
  }
  if (process.env.CSRF_SECRET && process.env.CSRF_SECRET === config.jwtSecret) {
    problems.push("CSRF_SECRET совпадает с JWT_SECRET — задайте разные значения");
  }
  for (const key of new Set([...config.channelApiKeys.keys(), ...config.channelApiKeysByName.values()])) {
    if (/-dev-key$/.test(key) || key.length < 16) {
      problems.push(`Ключ канала учебный или короче 16 символов (CHANNEL_API_KEYS)`);
    }
  }
  if (!config.smartCaptchaServerKey) {
    // На боевом сайте без капчи — массовые ложные заявки скриптом; локально только предупреждение
    if (isProd) problems.push("SMARTCAPTCHA_SERVER_KEY не задан — форма записи не защищена от ложных заявок");
    else console.warn("[security] SMARTCAPTCHA_SERVER_KEY не задан — форма записи на сайте не защищена капчей от спама");
  }
  if (isProd && (process.env.MAX_BOT_TOKEN || process.env.VK_GROUP_TOKEN || config.max.botToken || config.vk.groupToken) &&
      (!/^[a-f0-9]{64}$/i.test(process.env.SHIELD_INBOX_KEY ?? "") || process.env.SHIELD_INBOX_KEY === config.jwtSecret)) {
    problems.push("Задайте независимый SHIELD_INBOX_KEY (openssl rand -hex 32)");
  }
  if (isProd && config.smartCaptchaServerKey?.startsWith("ysc1_")) {
    problems.push("Для сервера нужен секретный ключ SmartCaptcha");
  }
  if (isProd && config.trustProxy === 0) {
    problems.push("TRUST_PROXY=0 за прокси: все клиенты будут одним IP — один спамер закроет запись всем (задайте 1)");
  }
  if (isProd && !config.allowedHosts.length) {
    problems.push("ALLOWED_HOSTS не задан — укажите домен API (защита от DNS rebinding и чужих доменов)");
  }
  if (!config.sitePublicUrl) {
    problems.push("SITE_PUBLIC_URL не задан — боты не смогут дать клиенту ссылку на Политику и Согласие");
  }
  if (config.vk.groupToken && !config.vk.secretKey) {
    problems.push("VK-бот включён, но VK_SECRET_KEY не задан — вебхук принимает поддельные события");
  }
  if (config.max.botToken && !config.max.webhookSecret) {
    problems.push("MAX-бот включён, но MAX_WEBHOOK_SECRET не задан — вебхук принимает поддельные события");
  }
  if (isProd && config.corsOrigins.some((o) => /localhost|127\.0\.0\.1/.test(o))) {
    problems.push("CORS_ORIGINS содержит localhost — укажите боевые адреса сайта и админки");
  }

  if (!problems.length) return;
  const text = problems.map((p) => `  • ${p}`).join("\n");
  if (isProd) {
    throw new Error(`Небезопасная конфигурация, запуск остановлен:\n${text}`);
  }
  console.warn(`[security] Конфигурация не готова к production:\n${text}`);
}

export function parseChannelKeys(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  const assigned = new Map<string, string>();
  for (const pair of raw.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(":");
    if (separator <= 0) continue;
    const channel = trimmed.slice(0,separator).trim();
    const key = trimmed.slice(separator+1).trim();
    if (!key || !["site","telegram","max","vk"].includes(channel)) continue;
    if (assigned.has(key) && assigned.get(key) !== channel)
      throw Error("CHANNEL_API_KEYS must use a distinct key for each channel");
    assigned.set(key,channel);
    if (channel === "site" || allowed(channel as "telegram" | "max" | "vk")) map.set(key, channel);
  }
  return map;
}

function reverseChannelKeys(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const [key, channel] of parseChannelKeys(raw)) {
    map.set(channel, key);
  }
  return map;
}
