import {safeError} from "../lib/processSafety";
import TelegramBot from "../lib/telegramBot";
import { config } from "../config";
import { prisma } from "../db";
import { registerNotifyHandlers, BookingWithRelations } from "../lib/notify";
import { confirmBooking, rejectBooking } from "../services/slotBooking";
import { discountInfoForBookings } from "../lib/discounts";
import { formatCourseDate } from "../lib/courses";

/**
 * Подсказки по скидкам для мастера — те же правила, что в админке (lib/discounts.ts).
 * Решение о скидке мастер принимает сам; применённую скидку отмечает в админке кнопкой
 * «Клиент пришёл».
 */
async function discountHints(b: BookingWithRelations): Promise<string[]> {
  const info = (await discountInfoForBookings([b])).get(b.id);
  if (!info) return [];
  const hints: string[] = [];
  if (info.firstVisit) hints.push("🎁 Первый визит клиента");
  if (info.referredBy) {
    hints.push(`👥 Пришёл(ла) по «Приведи друга» от ${info.referredByName ? `${info.referredByName}, ` : ""}${info.referredBy}`);
  }
  if (info.referrerBonuses > 0) hints.push(`🎉 Есть бонус за приглашённого друга: ${info.referrerBonuses} шт.`);
  if (info.course && info.courseAvailable) {
    hints.push(
      `🎟 Сеанс по курсу: списано ${info.course.sessionsUsed} из ${info.course.sessionsTotal}, ` +
        `до ${formatCourseDate(info.course.validUntil)} — к оплате 0 ₽`
    );
  }
  if (info.options.length) {
    const best = info.options[0];
    hints.push(`💸 Можно дать скидку ${best.percent}% (${best.label}); скидки не суммируются`);
  }
  return hints;
}

async function formatBooking(b: BookingWithRelations): Promise<string> {
  const start = new Date(b.startAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" });
  const hints = await discountHints(b);
  return (
    `Заявка #${b.id}\n` +
    `Клиент: ${b.client.name}\n` +
    `Телефон: ${b.client.phone}\n` +
    `Услуга: ${b.service.name}\n` +
    (b.courseSessions > 1
      ? `🎟 Курс: ${b.courseSessions} сеансов · ${Number(b.coursePrice).toLocaleString("ru-RU")} ₽ ` +
        `(без скидки ${(Number(b.service.price) * b.courseSessions).toLocaleString("ru-RU")} ₽), это первый сеанс\n`
      : "") +
    `Время: ${start}\n` +
    `Канал: ${b.channel}` +
    (hints.length ? `\n\n${hints.join("\n")}` : "")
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

  const bot = new TelegramBot(config.adminBotToken, { polling: true, role: "admin" });

  // Без этого обработчика сбой long-polling (невалидный токен, обрыв сети, 409 при повторном
  // запуске) может привести к необработанному отклонённому промису внутри библиотеки и уронить
  // весь процесс ядра — вместе с REST API и остальными компонентами.
  bot.on("polling_error", (err) => {
    safeError("adminBot");
  });

  bot.onText(/^\/start$/, (msg) => {
    bot.sendMessage(
      msg.chat.id,
      `Chat ID: ${msg.chat.id}\nУкажите его в ADMIN_BOT_CHAT_ID, чтобы получать уведомления о новых заявках.`
    );
  });

  bot.on("callback_query", async (query) => {
    if (!query.data || !query.message) return;
    // Подтверждать и отклонять заявки можно только из чата администратора. Бот публичен
    // (его может найти любой), поэтому нажатия из любых других чатов игнорируем.
    if (!config.adminBotChatId || String(query.message.chat.id) !== String(config.adminBotChatId)) {
      await bot.answerCallbackQuery(query.id, { text: "Нет доступа" }).catch(() => undefined);
      return;
    }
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
      await bot.sendMessage(config.adminBotChatId, await formatBooking(booking), {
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
