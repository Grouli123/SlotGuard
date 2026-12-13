import { replayCache } from "../lib/replay";
const repeated = replayCache();
import { Router } from "express";
import { config } from "../config";
import {
  BookingConversation,
  ConversationReply,
  MENU,
  MENU_ROWS,
  MenuKey,
  menuKeyFromText,
} from "../services/bookingConversation";
import { vkAnswerMessageEvent, vkDeleteMessage, vkEditMessage, vkSendMessage } from "../lib/vkApi";
import { maxAnswerCallback, maxEditMessage, maxSendMessage, phoneFromContactAttachment } from "../lib/maxApi";
import { safeEqual } from "../lib/secureCompare";
import { THROTTLE_MESSAGE, throttleChat } from "../lib/chatThrottle";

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

// Постоянное меню — те же разделы, что в Telegram и на сайте
const PERSISTENT_ROWS = MENU_ROWS.map((row) => row.map((key) => ({ label: MENU[key], value: `menu:${key}` })));

// Кнопки меню из прежних версий бота (payload без префикса) — чтобы старые клавиатуры работали
const LEGACY_MENU: Record<string, MenuKey> = { book: "book", active: "active", history: "history" };

async function renderVk(userId: number, replies: ConversationReply[]) {
  for (const reply of replies) {
    if (reply.persistentKeyboard) {
      // Явно пересылаем полную постоянную клавиатуру меню — например, после завершения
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
  await renderVk(userId, await getVkConversation(userId).intro());
}

const CANCEL_WORDS = ["отмена", "отменить", "/cancel"];

async function handleVkMessage(userId: number, text: string, payloadRaw?: string) {
  const throttled = throttleChat("vk", userId);
  if (throttled !== "ok") {
    if (throttled === "warn") await vkSendMessage(userId, THROTTLE_MESSAGE);
    return;
  }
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
    const v = String(payload.v);
    if (LEGACY_MENU[v]) return renderVk(userId, await conversation.menuSection(LEGACY_MENU[v]));
    const replies = await conversation.handleButton(v);
    return replies.length ? renderVk(userId, replies) : sendVkIntro(userId);
  }

  const normalized = text.trim().toLowerCase();
  if (CANCEL_WORDS.includes(normalized)) {
    return renderVk(userId, await conversation.cancelLast());
  }
  const menuKey = menuKeyFromText(text);
  if (menuKey) return renderVk(userId, await conversation.menuSection(menuKey));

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
  // Тип события без содержимого сообщений — видно, доходят ли события VK до сервера вообще

  // Без секрета вебхук принимал бы поддельные события от кого угодно — бот отключён, пока
  // VK_SECRET_KEY не задан (см. assertSecureConfig в config.ts).
  if (!config.vk.groupToken || !config.vk.groupId || !config.vk.secretKey) {
    return res.status(503).send("VK bot is not configured");
  }

  if (body.group_id !== config.vk.groupId) {
    console.warn("VK webhook: group_id mismatch, rejecting");
    return res.status(403).send("forbidden");
  }

  if (body.type === "confirmation") {
    return res.status(200).send(config.vk.confirmationCode ?? "");
  }

  if (!safeEqual(body.secret, config.vk.secretKey)) {
    console.warn("VK webhook: invalid secret, rejecting event");
    return res.status(403).send("forbidden");
  }

  if (repeated("vk", body.event_id ?? body.object?.event_id)) return res.status(200).send("ok");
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
// Последнее сообщение бота пользователю (mid) — чтобы следующий шаг правил его, а не слал новое
const maxLastMessageId = new Map<string, string>();

function getMaxConversation(userId: string): BookingConversation {
  const c = maxConversations.get(userId) ?? new BookingConversation("max", userId);
  remember(maxConversations, userId, c);
  return c;
}

// Постоянной клавиатуры у MAX нет — меню (те же разделы, что в Telegram/VK) прикрепляется
// inline-кнопками к приветствию и к сообщению «Чем ещё могу помочь?» в конце сценария
const MAX_MENU_ROWS = MENU_ROWS.map((row) => row.map((key) => ({ label: MENU[key], value: `menu:${key}` })));

/**
 * Рендер ответов сценария в MAX. callbackId — если ответ на нажатие кнопки: первый шаг с edit
 * заменяет сообщение, на котором нажали (POST /answers c message), иначе нажатие просто
 * подтверждается пустым ответом — без этого у клиента «висит» нажатая кнопка.
 */
async function renderMax(userId: string, replies: ConversationReply[], callbackId?: string) {
  let callbackAnswered = !callbackId;
  for (const reply of replies) {
    const opts = reply.persistentKeyboard
      ? { rows: MAX_MENU_ROWS }
      : { options: reply.options, columns: reply.columns, rows: reply.rows, requestContact: reply.requestContact };

    if (!callbackAnswered && reply.edit && !reply.replace) {
      callbackAnswered = await maxAnswerCallback(callbackId!, reply.text, opts);
      if (callbackAnswered) continue;
    }
    if (!callbackAnswered) callbackAnswered = await maxAnswerCallback(callbackId!);

    const lastMid = maxLastMessageId.get(userId);
    if (reply.edit && !reply.replace && lastMid && (await maxEditMessage(lastMid, reply.text, opts))) continue;

    const mid = await maxSendMessage(userId, reply.text, opts);
    if (mid) remember(maxLastMessageId, userId, mid);
  }
  if (!callbackAnswered) await maxAnswerCallback(callbackId!);
}

async function sendMaxIntro(userId: string, callbackId?: string) {
  return renderMax(userId, await getMaxConversation(userId).intro(), callbackId);
}

async function handleMaxCallback(userId: string, payload: string, callbackId: string, messageId?: string) {
  const throttled = throttleChat("max", userId);
  if (throttled !== "ok") {
    await maxAnswerCallback(callbackId);
    if (throttled === "warn") await maxSendMessage(userId, THROTTLE_MESSAGE);
    return;
  }
  const conversation = getMaxConversation(userId);
  // Сообщение с нажатой кнопкой — текущее: следующий шаг правит именно его
  if (messageId) remember(maxLastMessageId, userId, messageId);
  const replies = await conversation.handleButton(payload);
  return replies.length ? renderMax(userId, replies, callbackId) : sendMaxIntro(userId, callbackId);
}

async function handleMaxMessage(userId: string, text: string, contactPhone: string | null) {
  const throttled = throttleChat("max", userId);
  if (throttled !== "ok") {
    if (throttled === "warn") await maxSendMessage(userId, THROTTLE_MESSAGE);
    return;
  }
  const conversation = getMaxConversation(userId);
  // Новое сообщение клиента ниже прежнего экрана бота — следующий ответ шлём новым сообщением
  maxLastMessageId.delete(userId);

  if (contactPhone) {
    if (conversation.step === "enter_phone") return renderMax(userId, await conversation.providePhone(contactPhone));
    return sendMaxIntro(userId);
  }

  const normalized = text.trim().toLowerCase();
  if (CANCEL_WORDS.includes(normalized)) return renderMax(userId, await conversation.cancelLast());
  const menuKey = menuKeyFromText(text);
  if (menuKey) return renderMax(userId, await conversation.menuSection(menuKey));

  const replies = await conversation.handleText(text);
  if (replies) return renderMax(userId, replies);
  return sendMaxIntro(userId);
}

/**
 * MAX Bot API вебхук: подписка — POST /subscriptions (npm run max:subscribe), секрет приходит
 * в заголовке X-Max-Bot-Api-Secret. Схема событий — по официальному SDK @maxhub/max-bot-api:
 * bot_started { user }, message_created { message: { sender, body: { text, attachments } } },
 * message_callback { callback: { callback_id, payload, user }, message }.
 */
webhookRouter.post("/max", (req, res) => {
  const update = req.body ?? {};

  // Секрет обязателен: без него любой мог бы слать боту поддельные события от имени клиентов.
  if (!config.max.botToken || !config.max.webhookSecret) {
    return res.status(503).send("MAX bot is not configured");
  }
  if (!safeEqual(req.header("X-Max-Bot-Api-Secret"), config.max.webhookSecret)) {
    console.warn("MAX webhook: invalid secret, rejecting event");
    return res.status(403).send("forbidden");
  }

  const eventKey = update.update_type === "message_callback" ? update.callback?.callback_id
    : update.update_type === "message_created" ? update.message?.body?.mid : undefined;
  if (repeated("max:" + update.update_type, eventKey)) return res.status(200).json({ ok: true });
  // MAX ждёт 200 в течение 30 секунд, иначе повторяет событие — отвечаем сразу, обрабатываем после
  res.status(200).json({ ok: true });

  const fail = (err: unknown) => console.error("MAX update handling failed:", err);
  if (update.update_type === "bot_started" && update.user?.user_id) {
    const userId = String(update.user.user_id);
    getMaxConversation(userId); // новый диалог
    sendMaxIntro(userId).catch(fail);
  } else if (update.update_type === "message_callback" && update.callback?.user?.user_id) {
    handleMaxCallback(
      String(update.callback.user.user_id),
      String(update.callback.payload ?? ""),
      String(update.callback.callback_id),
      update.message?.body?.mid
    ).catch(fail);
  } else if (update.update_type === "message_created" && update.message?.sender && !update.message.sender.is_bot) {
    // Только личный диалог с ботом (в групповых чатах бот не записывает)
    if (update.message.recipient?.chat_type && update.message.recipient.chat_type !== "dialog") return;
    const attachments: unknown[] = update.message.body?.attachments ?? [];
    const contactPhone = attachments.map(phoneFromContactAttachment).find(Boolean) ?? null;
    handleMaxMessage(String(update.message.sender.user_id), update.message.body?.text ?? "", contactPhone).catch(fail);
  }
});
