import { Router } from "express";
import { config } from "../config";
import { BookingConversation, ConversationReply } from "../services/bookingConversation";
import { vkSendMessage } from "../lib/vkApi";
import { maxSendMessage } from "../lib/maxApi";

export const webhookRouter = Router();

const vkConversations = new Map<number, BookingConversation>();

function getVkConversation(userId: number): BookingConversation {
  let c = vkConversations.get(userId);
  if (!c) {
    c = new BookingConversation("vk", String(userId));
    vkConversations.set(userId, c);
  }
  return c;
}

async function renderVk(userId: number, replies: ConversationReply[]) {
  for (const reply of replies) {
    await vkSendMessage(userId, reply.text, {
      options: reply.options,
      columns: reply.columns,
      rows: reply.rows,
      clearKeyboard: reply.removeKeyboard || reply.requestContact,
    });
  }
}

async function sendVkIntro(userId: number) {
  await vkSendMessage(userId, "Здравствуйте! Это бот записи на массаж.", {
    options: [{ label: "📅 Записаться", value: "book" }],
    columns: 1,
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
    switch (conversation.step) {
      case "choose_service":
        return renderVk(userId, await conversation.selectService(Number(payload.v)));
      case "choose_date":
        return renderVk(userId, await conversation.selectDate(String(payload.v)));
      case "choose_slot":
        return renderVk(userId, await conversation.selectSlot(Number(payload.v)));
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

  if (!config.vk.groupToken || !config.vk.groupId) {
    return res.status(503).send("VK bot is not configured");
  }

  if (body.group_id !== config.vk.groupId) {
    console.warn("VK webhook: group_id mismatch, rejecting", body.group_id);
    return res.status(403).send("forbidden");
  }

  if (body.type === "confirmation") {
    return res.status(200).send(config.vk.confirmationCode ?? "");
  }

  if (config.vk.secretKey && body.secret !== config.vk.secretKey) {
    console.warn("VK webhook: invalid secret, rejecting event", body.type);
    return res.status(403).send("forbidden");
  }

  // VK ожидает быстрый ответ "ok", иначе повторяет отправку события.
  res.status(200).send("ok");

  if (body.type === "message_new") {
    const message = body.object?.message;
    if (message?.from_id) {
      handleVkMessage(message.from_id, message.text ?? "", message.payload).catch((err) =>
        console.error("VK message handling failed:", err)
      );
    }
  }
});

const maxConversations = new Map<string, BookingConversation>();

function getMaxConversation(chatId: string): BookingConversation {
  let c = maxConversations.get(chatId);
  if (!c) {
    c = new BookingConversation("max", chatId);
    maxConversations.set(chatId, c);
  }
  return c;
}

async function renderMax(chatId: string, replies: ConversationReply[]) {
  for (const reply of replies) {
    await maxSendMessage(chatId, reply.text, { options: reply.options, columns: reply.columns, rows: reply.rows });
  }
}

async function sendMaxIntro(chatId: string) {
  await maxSendMessage(chatId, "Здравствуйте! Это бот записи на массаж.", {
    options: [{ label: "📅 Записаться", value: "book" }],
    columns: 1,
  });
}

async function handleMaxMessage(chatId: string, text: string, callbackPayload?: string) {
  const conversation = getMaxConversation(chatId);

  if (callbackPayload !== undefined) {
    if (callbackPayload === "book") return renderMax(chatId, await conversation.start());
    switch (conversation.step) {
      case "choose_service":
        return renderMax(chatId, await conversation.selectService(Number(callbackPayload)));
      case "choose_date":
        return renderMax(chatId, await conversation.selectDate(callbackPayload));
      case "choose_slot":
        return renderMax(chatId, await conversation.selectSlot(Number(callbackPayload)));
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

  if (!config.max.botToken) {
    return res.status(503).send("MAX bot is not configured");
  }

  if (config.max.webhookSecret) {
    const providedSecret = req.header("X-Max-Bot-Api-Secret") ?? body.secret;
    if (providedSecret !== config.max.webhookSecret) {
      console.warn("MAX webhook: invalid secret, rejecting event");
      return res.status(403).send("forbidden");
    }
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
