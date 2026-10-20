import rateLimit from "express-rate-limit";
import { config } from "../config";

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
  message: { error: "Слишком много запросов. Подождите минуту и попробуйте снова.", code: "TOO_MANY_REQUESTS" },
});

// До проверки ключа: считаем только неудачные запросы (неверный ключ, ошибки) — защита от
// перебора X-Api-Key. Успешные запросы ботов в этот лимит не попадают.
export const publicFailureRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  // Запросы с действующим ключом бота не считаем: боты ходят с адреса сервера, и их обычные
  // отказы («время заняли») иначе исчерпали бы лимит и на минуту отключили запись во всех ботах.
  // Лимит нужен против подбора ключа — с действующим ключом подбирать нечего.
  skip: (req) => {
    const channel = config.channelApiKeys.get(req.header("X-Api-Key") ?? "");
    return !!channel && channel !== "site";
  },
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
// Сутки: не больше 10 заявок с одного IP (поверх 5 за 10 минут) — медленный спам тоже упрётся.
export const createBookingDailyRateLimit = rateLimit({
  windowMs: 24 * 3600_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Слишком много заявок с вашего адреса за сутки. Позвоните нам, пожалуйста.", code: "TOO_MANY_REQUESTS" },
  skip: (req) => req.channel !== "site",
});

export const createBookingRateLimit = rateLimit({
  windowMs: 10 * 60_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Слишком много заявок с вашего адреса. Позвоните нам или попробуйте позже.", code: "TOO_MANY_REQUESTS" },
  skip: (req) => req.channel !== "site",
});
