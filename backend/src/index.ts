import { startWebhookWorker } from "./routes/webhook";
import { startGuard } from "./lib/botGuard";
import http from "http";
import { createApp } from "./app";
import { assertSecureConfig, config } from "./config";
import { installProcessSafetyNet } from "./lib/processSafety";
import { startAdminBot } from "./bots/adminBot";
import { registerClientNotifications } from "./lib/clientNotifications";
import { startScheduler } from "./scheduler";

installProcessSafetyNet("core");
// В production небезопасная конфигурация (учебные секреты и ключи) останавливает запуск.
assertSecureConfig();

const app = createApp();

// Медленные соединения (slowloris): заголовки — до 10 с, весь запрос — до 20 с (тела у нас ≤ 32 КБ).
// Таймауты проверяются раз в connectionsCheckingInterval — по умолчанию 30 с, задаётся только здесь.
const server = http.createServer(
  { headersTimeout: 10_000, requestTimeout: 20_000, connectionsCheckingInterval: 2_000, maxHeaderSize: 16 * 1024 },
  app
);
server.keepAliveTimeout = 5_000;
server.maxHeadersCount = 50;
server.listen(config.port, config.host, () => {
  console.log(`SlotGuard backend listening on ${config.host}:${config.port}`);
});

// Служебный Telegram-бот (админ-панель) остаётся в процессе ядра: он вызывает сервисный
// слой напрямую (без HTTP) и подписан на внутренние notify-события о новых заявках.
// Клиентский Telegram-бот вынесен в отдельный процесс — см. clientBotRunner.ts.
startAdminBot();
startGuard();
startWebhookWorker();
// Проактивные уведомления клиенту (подтверждено/отклонено/авто-отменено) — отдельная
// подписка на те же notify-события, не связана с процессом клиентского бота.
registerClientNotifications();
// Бонус пригласившему по «Приведи друга» начисляется при отметке визита друга в админке
// (markVisit), а не при подтверждении заявки — см. lib/discounts.ts.
startScheduler();
