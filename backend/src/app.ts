import express from "express";
import cors from "cors";
import helmet from "helmet";
import { config } from "./config";
import { publicRouter } from "./routes/public";
import { adminRouter } from "./routes/admin";
import { webhookRouter } from "./routes/webhook";
import { errorHandler } from "./middleware/errorHandler";
import { tunnelGuard } from "./middleware/tunnelGuard";

export function createApp() {
  const app = express();

  // За обратным прокси лимиты запросов должны считаться по реальному IP клиента (X-Forwarded-For),
  // но доверять этому заголовку можно только от своих прокси — их число задаёт TRUST_PROXY.
  app.set("trust proxy", config.trustProxy);

  // Через публичный туннель (ngrok) доступны только вебхуки ботов — не админка и не API
  app.use(tunnelGuard);

  // API отдаёт только JSON: запрещаем встраивание и любые активные ресурсы в ответах.
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: "same-site" },
    })
  );
  app.use(
    cors({
      // Браузерам разрешены только свои сайт и админ-панель; запросы без Origin (боты) не затрагиваются.
      origin: (origin, cb) => cb(null, !origin || config.corsOrigins.includes(origin)),
      methods: ["GET", "POST", "PATCH", "DELETE"],
      credentials:true,
      allowedHeaders: ["X-SlotGuard","Content-Type", "Authorization", "X-Api-Key", "X-Csrf-Token", "Idempotency-Key"],
      maxAge: 600,
    })
  );
  app.use(express.json({ limit: "32kb" }));

  app.get("/health", (req, res) => res.json({ status: "ok" }));

  // Более специфичный префикс "/api/admin" должен быть смонтирован раньше "/api" —
  // иначе Express отдаёт /api/admin/* в publicRouter (он тоже матчится по префиксу /api),
  // и его middleware apiKeyAuth отклоняет запрос раньше, чем тот дойдёт до adminRouter.
  // Codes may be returned only by the protected, consent-aware referral endpoints.
  app.set("json replacer", (key:string,value:unknown)=>key==="inviteCode"?undefined:value);
  app.use("/api/admin", adminRouter);
  app.use("/api", publicRouter);
  app.use("/webhook", webhookRouter);

  app.use((req, res) => res.status(404).json({ error: "Not found" }));
  app.use(errorHandler);

  return app;
}
