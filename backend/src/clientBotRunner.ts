import { installProcessSafetyNet } from "./lib/processSafety";
import { startClientBot } from "./bots/clientBot";

/**
 * Отдельная точка входа для клиентского Telegram-бота — независимый процесс.
 * Общается с ядром только по REST API (см. lib/internalApiClient.ts), поэтому падение
 * или зависание long-polling здесь никак не задевает backend, админ-панель, VK/MAX-вебхуки
 * и служебный Telegram-бот. Запускать отдельно: `npm run bot:client`.
 */
installProcessSafetyNet("client-bot");

const bot = startClientBot();
if (!bot) {
  console.error("Client Telegram bot did not start (см. предупреждение выше) — процесс завершается");
  process.exit(1);
}
