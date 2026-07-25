import rateLimit from "express-rate-limit";

// Не более 5 попыток логина в минуту с одного IP (см. раздел 10.1 ТЗ)
export const adminLoginRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts, try again later" },
});

// Общий лимит на публичные эндпоинты — защита от спама заявками
export const publicRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
