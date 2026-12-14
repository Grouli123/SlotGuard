import {safeError} from "../lib/processSafety";
import {transport} from "../shield/policy";
import { config } from "../config";

/**
 * Отправка сообщения через Telegram Bot API без long polling — используется backend'ом
 * для проактивных уведомлений клиенту (подтверждение/отклонение/авто-отмена записи).
 * Опрос обновлений (long polling) делает отдельный процесс clientBotRunner.ts —
 * отправка сообщений тем же токеном из другого процесса ему не мешает.
 */
export async function telegramSendMessage(chatId: string, text: string): Promise<void> {
  if (!config.clientBotToken) return;

  const res = await transport("telegram")(`https://api.telegram.org/bot${config.clientBotToken}/sendMessage`, {
    method: "POST",
    redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  });

  if (!res.ok) {
    safeError("telegramApi");
  }
}
