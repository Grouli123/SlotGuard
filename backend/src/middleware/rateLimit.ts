import rateLimit from "express-rate-limit";

// Не более 5 попыток логина в минуту с одного IP (см. раздел 10.1 ТЗ)
export const adminLoginRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Слишком много попыток входа с этого адреса. Подождите минуту и попробуйте снова.", code: "TOO_MANY_REQUESTS" },
});

// Настройка и отключение 2FA проверяют коды и пароль — тот же лимит, что у логина,
// но свой счётчик, чтобы попытки настройки не блокировали вход.
export const adminTwoFactorRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts, try again later" },
});

// Обновление access-токена: легальный клиент делает это раз в 15 минут.
export const adminRefreshRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, try again later" },
});

// До проверки ключа: считаем только неудачные запросы (неверный ключ, ошибки) — защита от
// перебора X-Api-Key. Успешные запросы ботов в этот лимит не попадают.
export const publicFailureRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
});

// Общий лимит на публичные эндпоинты для браузеров (канал «site»). Боты ходят с адреса
// сервера: если считать их по IP, все клиенты ботов делили бы один лимит на всех.
export const publicRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.channel !== "site",
});

// Отдельно — создание заявок: без этого один IP может «занять» весь график фиктивными
// неподтверждёнными записями с разными телефонами (лимит на телефон это не останавливает).
// Боты ходят с адреса сервера, поэтому лимит применяется только к каналу сайта (см. public.ts).
export const createBookingRateLimit = rateLimit({
  windowMs: 10 * 60_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Слишком много заявок с вашего адреса. Позвоните нам или попробуйте позже.", code: "TOO_MANY_REQUESTS" },
  skip: (req) => req.channel !== "site",
});
