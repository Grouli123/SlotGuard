import { Router } from "express";
import { config } from "../config";
import { BookingConversation, ConversationReply } from "../services/bookingConversation";
import { vkAnswerMessageEvent, vkDeleteMessage, vkEditMessage, vkSendMessage } from "../lib/vkApi";
import { maxSendMessage } from "../lib/maxApi";
import { safeEqual } from "../lib/secureCompare";

export const webhookRouter = Router();

// Диалоги живут в памяти процесса. Ограничиваем их число, чтобы поток событий от множества
// пользователей не съел всю память: при переполнении вытесняем самый давний диалог.
const MAX_CONVERSATIONS = 5000;
function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CONVERSATIONS) {
    const oldest = map.keys().next().value as K;
    map.delete(oldest);
  }
}

const vkConversations = new Map<number, BookingConversation>();
// Последнее отправленное боту сообщение на пользователя — чтобы редактировать его при
// следующем шаге сценария (reply.edit), а не слать новое и оставлять старые кнопки висеть.
const vkLastMessageId = new Map<number, number>();

function getVkConversation(userId: number): BookingConversation {
  const c = vkConversations.get(userId) ?? new BookingConversation("vk", String(userId));
  remember(vkConversations, userId, c);
  return c;
}

const PERSISTENT_ROWS = [
  [{ label: "📅 Записаться", value: "book" }],
  [
    { label: "🗓 Активные записи", value: "active" },
    { label: "🕘 История записей", value: "history" },
  ],
];

async function renderVk(userId: number, replies: ConversationReply[]) {
  for (const reply of replies) {
    if (reply.persistentKeyboard) {
      // Явно пересылаем полную постоянную клавиатуру (3 кнопки) — например, после завершения
      // записи, когда до этого была занята одноразовая клавиатура ввода телефона.
      await vkSendMessage(userId, reply.text, { rows: PERSISTENT_ROWS, persistent: true });
      continue;
    }

    const sendOpts = { options: reply.options, columns: reply.columns, rows: reply.rows };
    const editTarget = vkLastMessageId.get(userId);

    if (reply.replace && editTarget) {
      // Не редактируем — удаляем старое сообщение и шлём новое (как в Telegram для этого шага).
      await vkDeleteMessage(userId, editTarget);
      vkLastMessageId.delete(userId);
    } else if (reply.edit && editTarget) {
      const ok = await vkEditMessage(userId, editTarget, reply.text, sendOpts);
      if (ok) continue;
      // сообщение слишком старое для редактирования (VK ограничивает окно правки) — шлём новое
    }

    const messageId = await vkSendMessage(userId, reply.text, {
      ...sendOpts,
      clearKeyboard: reply.removeKeyboard || reply.requestContact,
    });
    if (messageId) remember(vkLastMessageId, userId, messageId);
  }
}

// Постоянная клавиатура чата (не привязана к сообщению, не участвует в редактировании шагов
// сценария) — аналог reply-клавиатуры в Telegram с теми же тремя кнопками.
async function sendVkIntro(userId: number) {
  await vkSendMessage(userId, "💆 Здравствуйте! Это бот записи в массажный кабинет.", {
    rows: PERSISTENT_ROWS,
    persistent: true,
  });
}

const CANCEL_WORDS = ["отмена", "отменить", "/cancel"];

async function handleVkMessage(userId: number, text: string, payloadRaw?: string) {
  const conversation = getVkConversation(userId);

  let payload: { v?: string } | null = null;
  if (payloadRaw) {
    try {
      payload = JSON.parse(payloadRaw);
    } catch {
      payload = null;
    }
  }

  if (payload?.v !== undefined) {
    if (payload.v === "book") return renderVk(userId, await conversation.start());
    if (payload.v === "active") return renderVk(userId, await conversation.activeBookings());
    if (payload.v === "history") return renderVk(userId, await conversation.history());
    if (payload.v.startsWith("cancelb:")) {
      const bookingId = Number(payload.v.slice(8));
      return renderVk(userId, await conversation.cancelBooking(bookingId));
    }

    // Маршрутизация по префиксу значения, а не по conversation.step — см. комментарий у
    // categoryChooserReply() в bookingConversation.ts.
    if (payload.v.startsWith("cat:")) return renderVk(userId, await conversation.selectCategory(payload.v));
    if (payload.v.startsWith("kind:")) return renderVk(userId, await conversation.selectKind(payload.v));
    if (payload.v.startsWith("item:")) return renderVk(userId, await conversation.selectItem(payload.v));
    if (payload.v.startsWith("view:")) return renderVk(userId, await conversation.viewItem(payload.v));
    if (payload.v.startsWith("consent:")) return renderVk(userId, await conversation.giveConsent(payload.v));

    switch (conversation.step) {
      case "choose_date":
        return renderVk(userId, await conversation.selectDate(String(payload.v)));
      case "choose_slot":
        return renderVk(userId, await conversation.selectSlot(String(payload.v)));
      case "confirm":
        return renderVk(userId, await conversation.confirm(payload.v === "yes"));
      default:
        return sendVkIntro(userId);
    }
  }

  const normalized = text.trim().toLowerCase();
  if (CANCEL_WORDS.includes(normalized)) {
    return renderVk(userId, await conversation.cancelLast());
  }
  if (["записаться", "начать", "start"].includes(normalized)) {
    return renderVk(userId, await conversation.start());
  }
  if (["активные записи", "активные"].includes(normalized)) {
    return renderVk(userId, await conversation.activeBookings());
  }
  if (["история записей", "история"].includes(normalized)) {
    return renderVk(userId, await conversation.history());
  }

  const replies = await conversation.handleText(text);
  if (replies) return renderVk(userId, replies);

  return sendVkIntro(userId);
}

/**
 * VK Callback API вебхук (Этап 4). Обязательная проверка group_id и secret_key
 * согласно разделу 10.3 ТЗ; на "confirmation" отвечаем открытым текстом с кодом,
 * заданным в настройках сообщества.
 */
webhookRouter.post("/vk", (req, res) => {
  const body = req.body ?? {};

  // Без секрета вебхук принимал бы поддельные события от кого угодно — бот отключён, пока
  // VK_SECRET_KEY не задан (см. assertSecureConfig в config.ts).
  if (!config.vk.groupToken || !config.vk.groupId || !config.vk.secretKey) {
    return res.status(503).send("VK bot is not configured");
  }

  if (body.group_id !== config.vk.groupId) {
    console.warn("VK webhook: group_id mismatch, rejecting", body.group_id);
    return res.status(403).send("forbidden");
  }

  if (body.type === "confirmation") {
    return res.status(200).send(config.vk.confirmationCode ?? "");
  }

  if (!safeEqual(body.secret, config.vk.secretKey)) {
    console.warn("VK webhook: invalid secret, rejecting event", body.type);
    return res.status(403).send("forbidden");
  }

  // VK ожидает быстрый ответ "ok", иначе повторяет отправку события.
  res.status(200).send("ok");

  if (body.type === "message_new") {
    const message = body.object?.message;
    // from_id > 0 — реальный пользователь; отрицательный/нулевой — эхо исходящего сообщения
    // самого сообщества (бота). Без этой проверки бот периодически обрабатывал свои же
    // сообщения как пользовательский ввод, ломая состояние диалога.
    if (message?.from_id && message.from_id > 0) {
      handleVkMessage(message.from_id, message.text ?? "", message.payload).catch((err) =>
        console.error("VK message handling failed:", err)
      );
    }
  }

  // Нажатие callback-кнопки — приходит отдельным типом события, без видимого сообщения в чате.
  if (body.type === "message_event") {
    const event = body.object;
    if (event?.user_id && event?.event_id && event?.peer_id) {
      vkAnswerMessageEvent(event.event_id, event.user_id, event.peer_id).catch((err) =>
        console.error("VK sendMessageEventAnswer failed:", err)
      );
      const payloadRaw = typeof event.payload === "string" ? event.payload : JSON.stringify(event.payload ?? {});
      handleVkMessage(event.user_id, "", payloadRaw).catch((err) =>
        console.error("VK message_event handling failed:", err)
      );
    }
  }
});

const maxConversations = new Map<string, BookingConversation>();

function getMaxConversation(chatId: string): BookingConversation {
  const c = maxConversations.get(chatId) ?? new BookingConversation("max", chatId);
  remember(maxConversations, chatId, c);
  return c;
}

async function renderMax(chatId: string, replies: ConversationReply[]) {
  for (const reply of replies) {
    await maxSendMessage(chatId, reply.text, { options: reply.options, columns: reply.columns, rows: reply.rows });
  }
}

async function sendMaxIntro(chatId: string) {
  await maxSendMessage(chatId, "💆 Здравствуйте! Это бот записи в массажный кабинет.", {
    options: [{ label: "📅 Записаться", value: "book" }],
    columns: 1,
  });
}

async function handleMaxMessage(chatId: string, text: string, callbackPayload?: string) {
  const conversation = getMaxConversation(chatId);

  if (callbackPayload !== undefined) {
    if (callbackPayload === "book") return renderMax(chatId, await conversation.start());

    // Маршрутизация по префиксу значения, а не по conversation.step — см. комментарий у
    // categoryChooserReply() в bookingConversation.ts.
    if (callbackPayload.startsWith("cat:")) return renderMax(chatId, await conversation.selectCategory(callbackPayload));
    if (callbackPayload.startsWith("kind:")) return renderMax(chatId, await conversation.selectKind(callbackPayload));
    if (callbackPayload.startsWith("item:")) return renderMax(chatId, await conversation.selectItem(callbackPayload));
    if (callbackPayload.startsWith("view:")) return renderMax(chatId, await conversation.viewItem(callbackPayload));
    if (callbackPayload.startsWith("consent:")) return renderMax(chatId, await conversation.giveConsent(callbackPayload));

    switch (conversation.step) {
      case "choose_date":
        return renderMax(chatId, await conversation.selectDate(callbackPayload));
      case "choose_slot":
        return renderMax(chatId, await conversation.selectSlot(callbackPayload));
      case "confirm":
        return renderMax(chatId, await conversation.confirm(callbackPayload === "yes"));
      default:
        return sendMaxIntro(chatId);
    }
  }

  const normalized = text.trim().toLowerCase();
  if (["отмена", "отменить", "/cancel"].includes(normalized)) {
    return renderMax(chatId, await conversation.cancelLast());
  }
  if (["записаться", "начать", "start", "/start"].includes(normalized)) {
    return renderMax(chatId, await conversation.start());
  }

  const replies = await conversation.handleText(text);
  if (replies) return renderMax(chatId, replies);

  return sendMaxIntro(chatId);
}

/**
 * MAX Bot API вебхук (Этап 5). Схема события — ЛУЧШАЯ ОЦЕНКА по аналогии с Telegram/VK,
 * НЕ подтверждена официальной документацией (см. предупреждение в lib/maxApi.ts и в README).
 * Перед реальным подключением бота нужно свериться с актуальными полями события у MAX и
 * поправить парсинг ниже — сама структура обработчика (проверка секрета → быстрый ответ →
 * асинхронная обработка через общий BookingConversation) останется прежней.
 */
webhookRouter.post("/max", (req, res) => {
  const body = req.body ?? {};

  // Секрет обязателен: без него любой мог бы слать боту поддельные события от имени клиентов.
  if (!config.max.botToken || !config.max.webhookSecret) {
    return res.status(503).send("MAX bot is not configured");
  }

  const providedSecret = req.header("X-Max-Bot-Api-Secret") ?? body.secret;
  if (!safeEqual(providedSecret, config.max.webhookSecret)) {
    console.warn("MAX webhook: invalid secret, rejecting event");
    return res.status(403).send("forbidden");
  }

  res.status(200).json({ ok: true });

  const update = body.update ?? body;
  const chatId: string | undefined = update?.message?.sender?.user_id?.toString() ?? update?.chat_id?.toString();
  const text: string = update?.message?.body?.text ?? update?.text ?? "";
  const callbackPayload: string | undefined = update?.callback?.payload;

  if (chatId) {
    handleMaxMessage(chatId, text, callbackPayload).catch((err) =>
      console.error("MAX message handling failed:", err)
    );
  }
});
