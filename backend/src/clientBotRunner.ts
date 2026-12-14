import {safeError} from "./lib/processSafety";
import { installProcessSafetyNet } from "./lib/processSafety";
import { startClientBot } from "./bots/clientBot";

/**
 * Отдельная точка входа для клиентского Telegram-бота — независимый процесс.
 * Общается с ядром только по REST API (см. lib/internalApiClient.ts), поэтому падение
 * или зависание long-polling здесь никак не задевает backend, админ-панель, VK/MAX-вебхуки
 * и служебный Telegram-бот. Запускать отдельно: `npm run bot:client`.
 */
installProcessSafetyNet("client-bot");

import {allowed} from "./shield/policy";
if(!allowed("telegram")) { setInterval(()=>{},3600000); } else {
const bot = startClientBot();
if (!bot) {
  safeError("clientBotRunner");
  process.exit(1);
}
}
