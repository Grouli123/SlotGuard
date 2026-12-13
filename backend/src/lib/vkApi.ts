import { config } from "../config";
import { Option } from "../services/bookingConversation";

const VK_API_VERSION = "5.199";

interface VkKeyboardButton {
  action: { type: "callback"; label: string; payload: string };
  color?: "primary" | "secondary" | "negative" | "positive";
}

// type: "callback" — нажатие обрабатывается тихим событием message_event (см. webhook.ts),
// БЕЗ отправки видимого сообщения от лица пользователя в чат. type: "text" (использовался
// раньше) при нажатии шлёт в чат реальное сообщение с текстом кнопки — это и создавало
// лишние "эхо"-сообщения от пользователя после каждого тапа.
function toVkButton(o: Option): VkKeyboardButton {
  return {
    action: { type: "callback", label: o.label.slice(0, 40), payload: JSON.stringify({ v: o.value }) },
    color: "secondary",
  };
}

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

// inline: true — клавиатура привязана к конкретному сообщению (как inline-кнопки в Telegram),
// а не висит внизу чата постоянно. Так её можно убрать через messages.edit при переходе
// на следующий шаг сценария, вместо того чтобы кнопки оставались висеть вечно.
// persistent (inline: false) — постоянная клавиатура чата (аналог reply-клавиатуры в
// Telegram: «Записаться»/«Активные записи»/«История записей») — независима от inline-кнопок
// конкретных сообщений и не исчезает, пока её явно не заменить.
function buildKeyboard(opts: { options?: Option[]; columns?: number; rows?: Option[][]; persistent?: boolean }): object {
  const rows: VkKeyboardButton[][] = opts.rows
    ? opts.rows.map((row) => row.map(toVkButton))
    : chunk(opts.options ?? [], opts.columns ?? 1).map((row) => row.map(toVkButton));
  return { inline: !opts.persistent, buttons: rows };
}

const EMPTY_INLINE_KEYBOARD = { inline: true, buttons: [] };

interface VkSendOpts {
  options?: Option[];
  columns?: number;
  rows?: Option[][];
  clearKeyboard?: boolean;
  persistent?: boolean;
}

function buildParams(peerId: number, text: string, opts?: VkSendOpts): URLSearchParams {
  const params = new URLSearchParams({
    access_token: config.vk.groupToken ?? "",
    v: VK_API_VERSION,
    peer_id: String(peerId),
    message: text,
  });

  if (opts?.rows?.length || opts?.options?.length) {
    params.set("keyboard", JSON.stringify(buildKeyboard(opts)));
  } else if (opts?.clearKeyboard) {
    params.set("keyboard", JSON.stringify(EMPTY_INLINE_KEYBOARD));
  }
  // Персистентная клавиатура пуста осознанно (не должна очищаться) — clearKeyboard её не трогает.

  return params;
}

/** Отправляет новое сообщение и возвращает его message_id (нужен для последующего редактирования). */
export async function vkSendMessage(peerId: number, text: string, opts?: VkSendOpts): Promise<number | null> {
  if (!config.vk.groupToken) return null;

  const params = buildParams(peerId, text, opts);
  params.set("random_id", String(Math.floor(Math.random() * 2 ** 31)));

  const res = await fetch(`https://api.vk.com/method/messages.send`, { method: "POST", body: params, redirect: "error", signal: AbortSignal.timeout(15000) });
  const data = (await res.json().catch(() => ({}))) as { response?: number; error?: { error_msg?: string } };
  if (data.error) {
    console.error("VK messages.send failed:", res.status);
    return null;
  }
  return typeof data.response === "number" ? data.response : null;
}

/** Редактирует ранее отправленное сообщение (текст + клавиатуру) — вместо отправки нового. */
export async function vkEditMessage(
  peerId: number,
  messageId: number,
  text: string,
  opts?: VkSendOpts
): Promise<boolean> {
  if (!config.vk.groupToken) return false;

  const params = buildParams(peerId, text, opts);
  params.set("message_id", String(messageId));
  if (!opts?.rows?.length && !opts?.options?.length) {
    params.set("keyboard", JSON.stringify(EMPTY_INLINE_KEYBOARD));
  }

  const res = await fetch(`https://api.vk.com/method/messages.edit`, { method: "POST", body: params, redirect: "error", signal: AbortSignal.timeout(15000) });
  const data = (await res.json().catch(() => ({}))) as { error?: { error_msg?: string } };
  if (data.error) {
    console.error("VK messages.edit failed:", res.status);
    return false;
  }
  return true;
}

/** Удаляет ранее отправленное сообщение — используется там, где нужно не редактировать,
 * а прислать новое сообщение вместо старого (см. reply.replace в ConversationReply). */
export async function vkDeleteMessage(peerId: number, messageId: number): Promise<boolean> {
  if (!config.vk.groupToken) return false;

  const params = new URLSearchParams({
    access_token: config.vk.groupToken,
    v: VK_API_VERSION,
    message_ids: String(messageId),
    delete_for_all: "1",
  });

  const res = await fetch(`https://api.vk.com/method/messages.delete`, { method: "POST", body: params, redirect: "error", signal: AbortSignal.timeout(15000) });
  const data = (await res.json().catch(() => ({}))) as { error?: { error_msg?: string } };
  if (data.error) {
    console.error("VK messages.delete failed:", res.status);
    return false;
  }
  return true;
}

/**
 * Подтверждает тап по callback-кнопке (обязательно в течение ~1 сек, иначе VK показывает
 * кнопку "зависшей" со спиннером у пользователя). Не создаёт видимого сообщения в чате.
 */
export async function vkAnswerMessageEvent(eventId: string, userId: number, peerId: number): Promise<void> {
  if (!config.vk.groupToken) return;

  const params = new URLSearchParams({
    access_token: config.vk.groupToken,
    v: VK_API_VERSION,
    event_id: eventId,
    user_id: String(userId),
    peer_id: String(peerId),
  });

  const res = await fetch(`https://api.vk.com/method/messages.sendMessageEventAnswer`, { method: "POST", body: params, redirect: "error", signal: AbortSignal.timeout(15000) });
  const data = (await res.json().catch(() => ({}))) as { error?: { error_msg?: string } };
  if (data.error) {
    console.error("VK sendMessageEventAnswer failed:", res.status);
  }
}
