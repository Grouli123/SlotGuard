import { BookingWithRelations, registerNotifyHandlers } from "./notify";
import { telegramSendMessage } from "./telegramApi";
import { vkSendMessage } from "./vkApi";
import { maxSendMessage } from "./maxApi";

function bookingSummary(b: BookingWithRelations): string {
  const start = new Date(b.slot.startAt).toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow",
    dateStyle: "short",
    timeStyle: "short",
  });
  return `${b.service.name}, ${start}`;
}

async function notifyClient(b: BookingWithRelations, text: string): Promise<void> {
  if (b.channel === "telegram" && b.client.telegramId) {
    await telegramSendMessage(b.client.telegramId, text);
  } else if (b.channel === "vk" && b.client.vkId) {
    await vkSendMessage(Number(b.client.vkId), text);
  } else if (b.channel === "max" && b.client.maxId) {
    await maxSendMessage(b.client.maxId, text);
  }
  // site/phone — нет канала для проактивного сообщения, клиент узнаёт по звонку.
}

/**
 * Проактивные уведомления клиенту в тот же мессенджер-канал, откуда пришла запись:
 * подтверждение/отклонение администратором, авто-отмена по таймауту. Регистрируется
 * в backend-процессе (index.ts) — независимо от того, где физически поднят polling
 * клиентского бота (см. clientBotRunner.ts), отправка сообщений тем же токеном не требует
 * того же процесса.
 */
export function registerClientNotifications(): void {
  registerNotifyHandlers({
    onBookingConfirmed: (b) =>
      notifyClient(b, `✅ Ваша запись №${b.id} подтверждена!\n\n${bookingSummary(b)}`),
    onBookingRejected: (b) =>
      notifyClient(
        b,
        `❌ Ваша запись №${b.id} отклонена администратором.` +
          (b.cancelReason ? `\nПричина: ${b.cancelReason}` : "") +
          `\n\n${bookingSummary(b)}`
      ),
    onBookingCancelled: (b) =>
      notifyClient(
        b,
        `❌ Ваша запись №${b.id} отменена администратором.` +
          (b.cancelReason ? `\nПричина: ${b.cancelReason}` : "") +
          `\n\n${bookingSummary(b)}`
      ),
    onBookingAutoCancelled: (b) =>
      notifyClient(
        b,
        `⏱ Ваша запись №${b.id} автоматически отменена — вы не успели её подтвердить вовремя.\n\n${bookingSummary(b)}`
      ),
  });
}
