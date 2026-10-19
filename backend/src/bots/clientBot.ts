import TelegramBot from "node-telegram-bot-api";
import { config } from "../config";
import { BookingConversation, ConversationReply } from "../services/bookingConversation";

const BTN_BOOK = "📅 Записаться";
const BTN_ACTIVE = "🗓 Активные записи";
const BTN_HISTORY = "🕘 История записей";

const PERSISTENT_KEYBOARD: TelegramBot.ReplyKeyboardMarkup = {
  keyboard: [[{ text: BTN_BOOK }], [{ text: BTN_ACTIVE }, { text: BTN_HISTORY }]],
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

  const bot = new TelegramBot(config.clientBotToken, { polling: true });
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

  async function sendIntro(chatId: number) {
    await bot.sendMessage(
      chatId,
      "💆 Здравствуйте! Это бот записи в массажный кабинет.\nНажмите «📅 Записаться», чтобы выбрать услугу и время.",
      { reply_markup: PERSISTENT_KEYBOARD }
    );
  }

  bot.onText(/^\/start$/, async (msg) => {
    conversations.delete(msg.chat.id);
    await sendIntro(msg.chat.id);
  });

  bot.onText(/^\/cancel$/, async (msg) => {
    const chatId = msg.chat.id;
    await render(chatId, await getConversation(chatId).cancelLast());
  });

  bot.onText(/^\/help$/, async (msg) => {
    await bot.sendMessage(
      msg.chat.id,
      "/start — начать заново\n«Записаться» — новая запись\n«Активные записи» — список записей с возможностью отмены\n«История записей» — все ваши записи"
    );
  });

  bot.on("callback_query", async (query) => {
    if (!query.message || query.data === undefined) return;
    const chatId = query.message.chat.id;
    const conversation = getConversation(chatId);
    const editTarget = query.message.message_id;

    try {
      await bot.answerCallbackQuery(query.id);

      if (query.data.startsWith("cancelb:")) {
        const bookingId = Number(query.data.slice(8));
        return render(chatId, await conversation.cancelBooking(bookingId), editTarget);
      }

      // Маршрутизация кнопок каталога по префиксу значения, а не по conversation.step —
      // см. комментарий у categoryChooserReply() в bookingConversation.ts: старая клавиатура
      // остаётся нажимаемой и после того, как диалог ушёл дальше, и step-based роутинг в этом
      // случае ловил бы тап не тем обработчиком.
      if (query.data.startsWith("cat:")) return render(chatId, await conversation.selectCategory(query.data), editTarget);
      if (query.data.startsWith("kind:")) return render(chatId, await conversation.selectKind(query.data), editTarget);
      if (query.data.startsWith("item:")) return render(chatId, await conversation.selectItem(query.data), editTarget);
      if (query.data.startsWith("view:")) return render(chatId, await conversation.viewItem(query.data), editTarget);
      if (query.data.startsWith("consent:")) return render(chatId, await conversation.giveConsent(query.data), editTarget);

      switch (conversation.step) {
        case "choose_date":
          return render(chatId, await conversation.selectDate(query.data), editTarget);
        case "choose_slot":
          return render(chatId, await conversation.selectSlot(query.data), editTarget);
        case "confirm":
          return render(chatId, await conversation.confirm(query.data === "yes"), editTarget);
        default:
          return;
      }
    } catch (err) {
      // Текст внутренней ошибки клиенту не показываем: в сетевых ошибках библиотеки бывает
      // адрес запроса к Telegram API вместе с токеном бота. Подробности — только в лог сервера.
      console.error("Client Telegram bot handler failed:", err);
      await bot.sendMessage(chatId, "Что-то пошло не так. Попробуйте ещё раз чуть позже или позвоните нам.").catch(() => undefined);
    }
  });

  bot.on("message", async (msg) => {
    if (msg.text?.startsWith("/")) return; // команды обрабатываются через onText
    const chatId = msg.chat.id;
    const conversation = getConversation(chatId);

    try {
      if (msg.text === BTN_BOOK) {
        return render(chatId, await conversation.start());
      }
      if (msg.text === BTN_ACTIVE) {
        return render(chatId, await conversation.activeBookings());
      }
      if (msg.text === BTN_HISTORY) {
        return render(chatId, await conversation.history());
      }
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
        if (replies) await render(chatId, replies);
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
