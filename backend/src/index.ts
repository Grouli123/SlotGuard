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

app.listen(config.port, config.host, () => {
  console.log(`SlotGuard backend listening on ${config.host}:${config.port}`);
});

// Служебный Telegram-бот (админ-панель) остаётся в процессе ядра: он вызывает сервисный
// слой напрямую (без HTTP) и подписан на внутренние notify-события о новых заявках.
// Клиентский Telegram-бот вынесен в отдельный процесс — см. clientBotRunner.ts.
startAdminBot();
// Проактивные уведомления клиенту (подтверждено/отклонено/авто-отменено) — отдельная
// подписка на те же notify-события, не связана с процессом клиентского бота.
registerClientNotifications();
// Бонус пригласившему по «Приведи друга» начисляется при отметке визита друга в админке
// (markVisit), а не при подтверждении заявки — см. lib/discounts.ts.
startScheduler();
