import TelegramBot from "node-telegram-bot-api";
import { config } from "../config";
import { registerNotifyHandlers, BookingWithRelations } from "../lib/notify";
import { confirmBooking, rejectBooking } from "../services/slotBooking";

function formatBooking(b: BookingWithRelations): string {
  const start = new Date(b.slot.startAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
  return (
    `Заявка #${b.id}\n` +
    `Клиент: ${b.client.name}\n` +
    `Телефон: ${b.client.phone}\n` +
    `Услуга: ${b.service.name}\n` +
    `Время: ${start}\n` +
    `Канал: ${b.channel}`
  );
}

/**
 * Служебный Telegram-бот администратора — временная админ-панель (Этап 1).
 * Работает через long polling, публичный HTTPS-домен для вебхука не требуется.
 */
export function startAdminBot(): TelegramBot | null {
  if (!config.adminBotToken) {
    console.warn("ADMIN_BOT_TOKEN not set — admin Telegram bot disabled");
    return null;
  }

  const bot = new TelegramBot(config.adminBotToken, { polling: true });

  // Без этого обработчика сбой long-polling (невалидный токен, обрыв сети, 409 при повторном
  // запуске) может привести к необработанному отклонённому промису внутри библиотеки и уронить
  // весь процесс ядра — вместе с REST API и остальными компонентами.
  bot.on("polling_error", (err) => {
    console.error("Admin Telegram bot polling error:", err.message);
  });

  bot.onText(/^\/start$/, (msg) => {
    bot.sendMessage(
      msg.chat.id,
      `Chat ID: ${msg.chat.id}\nУкажите его в ADMIN_BOT_CHAT_ID, чтобы получать уведомления о новых заявках.`
    );
  });

  bot.on("callback_query", async (query) => {
    if (!query.data || !query.message) return;
    const [action, bookingIdRaw] = query.data.split(":");
    const bookingId = Number(bookingIdRaw);
    if (!Number.isInteger(bookingId)) return;

    try {
      if (action === "confirm") {
        await confirmBooking({ bookingId, adminId: null, actor: "admin:telegram_bot" });
        await bot.answerCallbackQuery(query.id, { text: "Подтверждено" });
        await bot.editMessageText(`${query.message.text}\n\n✅ Подтверждено`, {
          chat_id: query.message.chat.id,
          message_id: query.message.message_id,
        });
      } else if (action === "reject") {
        await rejectBooking({
          bookingId,
          actor: "admin:telegram_bot",
          reason: "Отклонено через служебный бот",
        });
        await bot.answerCallbackQuery(query.id, { text: "Отклонено" });
        await bot.editMessageText(`${query.message.text}\n\n❌ Отклонено`, {
          chat_id: query.message.chat.id,
          message_id: query.message.message_id,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      await bot.answerCallbackQuery(query.id, { text: `Ошибка: ${message}`, show_alert: true });
    }
  });

  registerNotifyHandlers({
    onNewPendingBooking: async (booking) => {
      if (!config.adminBotChatId) return;
      await bot.sendMessage(config.adminBotChatId, formatBooking(booking), {
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Подтвердить", callback_data: `confirm:${booking.id}` },
              { text: "❌ Отклонить", callback_data: `reject:${booking.id}` },
            ],
          ],
        },
      });
    },
    onBookingAutoCancelled: async (booking) => {
      if (!config.adminBotChatId) return;
      await bot.sendMessage(
        config.adminBotChatId,
        `⏱ Заявка #${booking.id} (${booking.client.name}, ${booking.client.phone}) автоматически отменена — не подтверждена вовремя.`
      );
    },
  });

  console.log("Admin Telegram bot started (polling)");
  return bot;
}
