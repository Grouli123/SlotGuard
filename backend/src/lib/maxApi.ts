import {safeError} from "../lib/processSafety";
import {transport} from "../shield/policy";
import { config } from "../config";
import { Option } from "../services/bookingConversation";

/**
 * Клиент MAX Bot API по официальной документации (dev.max.ru/docs-api) и типам официального
 * SDK @maxhub/max-bot-api (github.com/max-messenger/max-bot-api-client-ts):
 * - хост platform-api2.max.ru, токен — только в заголовке Authorization (query не поддерживается);
 * - POST /messages?user_id=… — отправка, PUT /messages?message_id=… — правка,
 *   POST /answers?callback_id=… — ответ на нажатие callback-кнопки (можно сразу заменить сообщение);
 * - inline-клавиатура: attachments [{ type: "inline_keyboard", payload: { buttons: [[…]] } }],
 *   до 210 кнопок, 30 рядов, 7 в ряд (3 для request_contact); постоянной клавиатуры у MAX нет;
 * - вебхук: POST /subscriptions { url (только HTTPS, порт 443), update_types, secret },
 *   секрет приходит в заголовке X-Max-Bot-Api-Secret.
 */

type MaxButton =
  | { type: "callback"; text: string; payload: string }
  | { type: "request_contact"; text: string };

export interface MaxKeyboardOpts {
  options?: Option[];
  columns?: number;
  rows?: Option[][];
  /** Добавить кнопку «Отправить номер телефона» (request_contact). */
  requestContact?: boolean;
  mainMenu?: boolean;
}

interface MaxMessageBody {
  text: string;
  attachments: unknown[];
}

function chunk<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

function buildBody(text: string, opts?: MaxKeyboardOpts): MaxMessageBody {
  const rows: MaxButton[][] = (opts?.rows ?? chunk(opts?.options ?? [], opts?.columns ?? 1)).map((row) =>
    row.map((o) => ({ type: "callback" as const, text: o.label, payload: o.value }))
  );
  if (opts?.requestContact) rows.push([{ type: "request_contact", text: "📱 Отправить номер телефона" }]);
  if (!opts?.mainMenu && rows.length < 30)
    rows.push([{ type: "callback", text: "☰ Главное меню", payload: "menu:home" }]);
  return {
    // Лимит MAX — 4000 символов
    text: text.slice(0, 4000),
    attachments: rows.length ? [{ type: "inline_keyboard", payload: { buttons: rows } }] : [],
  };
}

async function maxRequest(method: string, path: string, body?: unknown): Promise<any | null> {
  if (!config.max.botToken) return null;
  const res = await transport("max")(`${config.max.apiBaseUrl}${path}`, {
    method,
    redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: config.max.botToken, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || data?.success === false) {
    safeError("maxApi");
    return null;
  }
  return data;
}

/** Отправляет сообщение пользователю (диалог с ботом) и возвращает его mid — нужен для правки. */
export async function maxSendMessage(userId: string, text: string, opts?: MaxKeyboardOpts): Promise<string | null> {
  const data = await maxRequest("POST", `/messages?user_id=${encodeURIComponent(userId)}`, buildBody(text, opts));
  return data?.message?.body?.mid ?? null;
}

/** Правит ранее отправленное ботом сообщение (текст и клавиатуру). */
export async function maxEditMessage(messageId: string, text: string, opts?: MaxKeyboardOpts): Promise<boolean> {
  const data = await maxRequest("PUT", `/messages?message_id=${encodeURIComponent(messageId)}`, buildBody(text, opts));
  return data !== null;
}

/**
 * Ответ на нажатие callback-кнопки. С text — заменяет сообщение, на котором нажали кнопку
 * (как «редактировать предыдущий шаг» в Telegram/VK); без — просто подтверждает нажатие.
 */
export async function maxAnswerCallback(callbackId: string, text?: string, opts?: MaxKeyboardOpts): Promise<boolean> {
  const body = text === undefined ? {} : { message: buildBody(text, opts) };
  const data = await maxRequest("POST", `/answers?callback_id=${encodeURIComponent(callbackId)}`, body);
  return data !== null;
}

/** Подписка бота на вебхук (повторный вызов с тем же url обновляет подписку). */
export async function maxSubscribe(url: string, secret: string, updateTypes: string[]): Promise<boolean> {
  const data = await maxRequest("POST", "/subscriptions", { url, secret, update_types: updateTypes });
  return data?.success === true;
}

export async function maxGetSubscriptions(): Promise<{ url: string; update_types?: string[] }[]> {
  const data = await maxRequest("GET", "/subscriptions");
  return data?.subscriptions ?? [];
}

/** Номер телефона из вложения-контакта (кнопка request_contact): строка TEL в vCard. */
export function phoneFromContactAttachment(attachment: any): string | null {
  if (attachment?.type !== "contact") return null;
  const vcf: string = attachment.payload?.vcf_info ?? "";
  const m = /^TEL[^:\r\n]*:([^\r\n]+)/im.exec(vcf);
  return m ? m[1].trim() : null;
}
