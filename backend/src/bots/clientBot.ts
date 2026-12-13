import TelegramBot from "../lib/telegramBot";
import { THROTTLE_MESSAGE, isChatThrottled, throttleChat } from "../lib/chatThrottle";
import { config } from "../config";
import {
  BookingConversation,
  ConversationReply,
  MENU,
  MENU_ROWS,
  menuKeyFromText,
} from "../services/bookingConversation";

// Постоянное меню — разделы сайта (услуги, скидки, о мастере, вопросы, контакты) и записи клиента
const PERSISTENT_KEYBOARD: TelegramBot.ReplyKeyboardMarkup = {
  keyboard: MENU_ROWS.map((row) => row.map((key) => ({ text: MENU[key] }))),
  resize_keyboard: true,
};

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

/**
 * Клиентский Telegram-бот записи. Тонкий адаптер над общим сценарием BookingConversation:
 * парсит сообщения Telegram и рендерит его ответы в клавиатуры Telegram. Каждый шаг сценария
 * редактирует предыдущее сообщение и убирает с него inline-кнопки, а не шлёт новое —
 * так переписка не захламляется старыми экранами с активными кнопками.
 */
export function startClientBot(): TelegramBot | null {
  if (!config.clientBotToken) {
    console.warn("CLIENT_BOT_TOKEN not set — client Telegram bot disabled");
    return null;
  }
  if (!config.channelApiKeysByName.get("telegram")) {
    console.error('No API key configured for channel "telegram" — client Telegram bot disabled');
    return null;
  }

  const bot = new TelegramBot(config.clientBotToken, { polling: true, role: "client" });
  const conversations = new Map<number, BookingConversation>();

  function getConversation(chatId: number): BookingConversation {
    let c = conversations.get(chatId);
    if (!c) {
      c = new BookingConversation("telegram", String(chatId));
      conversations.set(chatId, c);
    }
    return c;
  }

  function buildInlineKeyboard(reply: ConversationReply): TelegramBot.InlineKeyboardButton[][] | undefined {
    if (reply.rows?.length) {
      return reply.rows.map((row) => row.map((o) => ({ text: o.label, callback_data: o.value })));
    }
    if (reply.options?.length) {
      return chunk(
        reply.options.map((o) => ({ text: o.label, callback_data: o.value })),
        reply.columns ?? 1
      );
    }
    return undefined;
  }

  // editTarget задан, когда ответ пришёл в реакции на нажатие inline-кнопки — тогда шаг
  // сценария редактирует то же сообщение (текст + клавиатуру), а не шлёт новое.
  async function render(chatId: number, replies: ConversationReply[], editTarget?: number) {
    for (const reply of replies) {
      if (reply.requestContact) {
        await bot.sendMessage(chatId, reply.text, {
          reply_markup: {
            keyboard: [[{ text: "📱 Отправить номер телефона", request_contact: true }]],
            resize_keyboard: true,
            one_time_keyboard: true,
          },
        });
        continue;
      }

      const inlineKeyboard = buildInlineKeyboard(reply);

      if (reply.replace && editTarget) {
        try {
          await bot.deleteMessage(chatId, editTarget);
        } catch {
          // сообщение уже удалено/слишком старое для удаления — не критично, шлём новое ниже
        }
      } else if (reply.edit && editTarget) {
        try {
          await bot.editMessageText(reply.text, {
            chat_id: chatId,
            message_id: editTarget,
            reply_markup: { inline_keyboard: inlineKeyboard ?? [] },
          });
          continue;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message.includes("message is not modified")) continue;
          // иначе сообщение слишком старое/удалено — отправляем новое ниже
        }
      }

      const replyMarkup = inlineKeyboard
        ? { inline_keyboard: inlineKeyboard }
        : reply.persistentKeyboard
          ? PERSISTENT_KEYBOARD
          : reply.removeKeyboard
            ? { remove_keyboard: true as const }
            : undefined;

      await bot.sendMessage(chatId, reply.text, replyMarkup ? { reply_markup: replyMarkup } : undefined);
    }
  }

  bot.on("polling_error", (err) => {
    console.error("Client Telegram bot polling error:", err.message);
  });

  bot.onText(/^\/start$/, async (msg) => {
    if (isChatThrottled("telegram", msg.chat.id)) return;
    conversations.delete(msg.chat.id);
    await render(msg.chat.id, await getConversation(msg.chat.id).intro());
  });

  bot.onText(/^\/cancel$/, async (msg) => {
    if (isChatThrottled("telegram", msg.chat.id)) return;
    const chatId = msg.chat.id;
    await render(chatId, await getConversation(chatId).cancelLast());
  });

  bot.onText(/^\/help$/, async (msg) => {
    if (isChatThrottled("telegram", msg.chat.id)) return;
    await bot.sendMessage(
      msg.chat.id,
      "/start — начать заново\n" +
        `«${MENU.book}» — новая запись\n` +
        `«${MENU.prices}», «${MENU.promos}», «${MENU.about}», «${MENU.faq}», «${MENU.contacts}» — информация о кабинете, как на сайте\n` +
        `«${MENU.active}» — записи с возможностью отмены\n` +
        `«${MENU.history}» — все ваши записи"`
    );
  });

  bot.on("callback_query", async (query) => {
    if (!query.message || query.data === undefined) return;
    const chatId = query.message.chat.id;
    const throttled = throttleChat("telegram", chatId);
    if (throttled !== "ok") {
      await bot.answerCallbackQuery(query.id, throttled === "warn" ? { text: THROTTLE_MESSAGE } : undefined).catch(() => undefined);
      return;
    }
    const conversation = getConversation(chatId);
    const editTarget = query.message.message_id;

    try {
      await bot.answerCallbackQuery(query.id);

      // Все кнопки — общий диспетчер сценария (по префиксу значения, см. handleButton)
      return render(chatId, await conversation.handleButton(query.data), editTarget);
    } catch (err) {
      // Текст внутренней ошибки клиенту не показываем: в сетевых ошибках библиотеки бывает
      // адрес запроса к Telegram API вместе с токеном бота. Подробности — только в лог сервера.
      console.error("Client Telegram bot handler failed:", err);
      await bot.sendMessage(chatId, "Что-то пошло не так. Попробуйте ещё раз чуть позже или позвоните нам.").catch(() => undefined);
    }
  });

  bot.on("message", async (msg) => {
    const chatId = msg.chat.id;
    const throttled = throttleChat("telegram", chatId);
    if (throttled !== "ok") {
      if (throttled === "warn") await bot.sendMessage(chatId, THROTTLE_MESSAGE).catch(() => undefined);
      return;
    }
    if (msg.text?.startsWith("/")) return; // команды обрабатываются через onText
    const conversation = getConversation(chatId);

    try {
      const menuKey = msg.text ? menuKeyFromText(msg.text) : null;
      if (menuKey) return render(chatId, await conversation.menuSection(menuKey));
      if (msg.contact?.phone_number) {
        // Кнопка «Отправить номер» присылает контакт самого пользователя. Чужой пересланный
        // контакт не принимаем: так нельзя записать кого-то на его номер «от его имени».
        if (msg.contact.user_id !== msg.from?.id) {
          return bot.sendMessage(chatId, "Пожалуйста, отправьте свой номер кнопкой ниже или введите его текстом.");
        }
        return render(chatId, await conversation.providePhone(msg.contact.phone_number));
      }
      if (msg.text) {
        const replies = await conversation.handleText(msg.text);
        // Непонятный текст вне сценария — показываем приветствие с меню
        await render(chatId, replies ?? (await conversation.intro()));
      }
    } catch (err) {
      // Текст внутренней ошибки клиенту не показываем: в сетевых ошибках библиотеки бывает
      // адрес запроса к Telegram API вместе с токеном бота. Подробности — только в лог сервера.
      console.error("Client Telegram bot handler failed:", err);
      await bot.sendMessage(chatId, "Что-то пошло не так. Попробуйте ещё раз чуть позже или позвоните нам.").catch(() => undefined);
    }
  });

  console.log("Client Telegram bot started (polling)");
  return bot;
}
