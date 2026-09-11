import "dotenv/config";

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  nodeEnv: process.env.NODE_ENV ?? "development",

  databaseUrl: required("DATABASE_URL"),

  jwtSecret: required("JWT_SECRET"),
  jwtAccessTtl: process.env.JWT_ACCESS_TTL ?? "15m",
  jwtRefreshTtl: process.env.JWT_REFRESH_TTL ?? "7d",

  // "||", а не "??" — CSRF_SECRET="" (пустая строка в .env) не должен считаться заданным значением
  csrfSecret: process.env.CSRF_SECRET || required("JWT_SECRET"),

  turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY,

  // Каждому каналу — свой ключ. Формат: "site:key1,telegram:key2,vk:key3"
  channelApiKeys: parseChannelKeys(process.env.CHANNEL_API_KEYS ?? ""),
  channelApiKeysByName: reverseChannelKeys(process.env.CHANNEL_API_KEYS ?? ""),

  // Куда боты-адаптеры ходят за REST API (сам backend, обычно localhost)
  internalApiBaseUrl: process.env.INTERNAL_API_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}/api`,

  pendingConfirmationTtlMinutes: Number(
    process.env.PENDING_CONFIRMATION_TTL_MINUTES ?? 120
  ),
  autoCancelCheckIntervalMinutes: Number(
    process.env.AUTO_CANCEL_CHECK_INTERVAL_MINUTES ?? 5
  ),
  maxPendingBookingsPerPhone: Number(
    process.env.MAX_PENDING_BOOKINGS_PER_PHONE ?? 2
  ),
  // Как часто проверять, кому сегодня пора напомнить о записи (см. lib/clientNotifications.ts).
  reminderCheckIntervalMinutes: Number(
    process.env.REMINDER_CHECK_INTERVAL_MINUTES ?? 60
  ),

  // Буферы вокруг длительности услуги — переодевание+душ до процедуры и душ+отдых после.
  // Кабинет физически занят [start - preBuffer, start + duration + postBuffer), а не только
  // временем самого сеанса — см. assertSlotAvailable в services/slotBooking.ts.
  bookingPreBufferMinutes: Number(process.env.BOOKING_PRE_BUFFER_MINUTES ?? 15),
  bookingPostBufferMinutes: Number(process.env.BOOKING_POST_BUFFER_MINUTES ?? 20),
  // Шаг перебора кандидатов времени начала при поиске свободных интервалов (UI-гранулярность,
  // не привязана к длительности услуги).
  bookingSlotStepMinutes: Number(process.env.BOOKING_SLOT_STEP_MINUTES ?? 15),

  adminBotToken: process.env.ADMIN_BOT_TOKEN,
  adminBotChatId: process.env.ADMIN_BOT_CHAT_ID,

  clientBotToken: process.env.CLIENT_BOT_TOKEN,

  vk: {
    groupToken: process.env.VK_GROUP_TOKEN,
    groupId: process.env.VK_GROUP_ID ? Number(process.env.VK_GROUP_ID) : undefined,
    confirmationCode: process.env.VK_CONFIRMATION_CODE,
    secretKey: process.env.VK_SECRET_KEY,
  },

  // ВНИМАНИЕ: точная схема Bot API MAX не подтверждена (платформа молодая, см. README раздел
  // "MAX-бот"). Значения ниже — заготовка под будущую сверку с актуальной документацией.
  max: {
    botToken: process.env.MAX_BOT_TOKEN,
    webhookSecret: process.env.MAX_WEBHOOK_SECRET,
    apiBaseUrl: process.env.MAX_API_BASE_URL ?? "https://botapi.max.ru",
  },
};

function parseChannelKeys(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of raw.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const [channel, key] = trimmed.split(":");
    if (channel && key) map.set(key, channel);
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
