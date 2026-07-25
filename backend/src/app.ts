import express from "express";
import cors from "cors";
import helmet from "helmet";
import { publicRouter } from "./routes/public";
import { adminRouter } from "./routes/admin";
import { webhookRouter } from "./routes/webhook";
import { errorHandler } from "./middleware/errorHandler";

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(express.json());

  app.get("/health", (req, res) => res.json({ status: "ok" }));

  // Более специфичный префикс "/api/admin" должен быть смонтирован раньше "/api" —
  // иначе Express отдаёт /api/admin/* в publicRouter (он тоже матчится по префиксу /api),
  // и его middleware apiKeyAuth отклоняет запрос раньше, чем тот дойдёт до adminRouter.
  app.use("/api/admin", adminRouter);
  app.use("/api", publicRouter);
  app.use("/webhook", webhookRouter);

  app.use(errorHandler);

  return app;
}
