import {safeError} from "../lib/processSafety";
import {transport} from "../shield/policy";
import { classify, recordPoll, sendPoll } from "./botGuard";
/**
 * Минимальный клиент Telegram Bot API на встроенном fetch — вместо node-telegram-bot-api,
 * которая тянула устаревший `request` (SSRF), `form-data`, `tough-cookie` с критическими
 * уязвимостями (npm audit, аудит 21.10.2026). Реализовано ровно то, чем пользуются наши боты:
 * long polling (getUpdates), sendMessage, editMessageText, deleteMessage, answerCallbackQuery,
 * подписка на сообщения, команды и нажатия кнопок. Интерфейс совпадает с прежней библиотекой.
 *
 * Токен — только в адресе запроса к api.telegram.org; в тексты ошибок и логи он не попадает.
 */

// eslint-disable-next-line @typescript-eslint/no-namespace
namespace TelegramBot {
  export interface User {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    username?: string;
  }
  export interface Chat {
    id: number;
    type?: string;
  }
  export interface Contact {
    phone_number: string;
    first_name?: string;
    user_id?: number;
  }
  export interface Message {
    message_id: number;
    chat: Chat;
    from?: User;
    text?: string;
    contact?: Contact;
  }
  export interface CallbackQuery {
    id: string;
    from: User;
    message?: Message;
    data?: string;
  }
  export interface InlineKeyboardButton {
    text: string;
    callback_data?: string;
    url?: string;
  }
  export interface KeyboardButton {
    text: string;
    request_contact?: boolean;
  }
  export interface ReplyKeyboardMarkup {
    keyboard: KeyboardButton[][];
    resize_keyboard?: boolean;
    one_time_keyboard?: boolean;
  }
  export interface InlineKeyboardMarkup {
    inline_keyboard: InlineKeyboardButton[][];
  }
  export interface ReplyKeyboardRemove {
    remove_keyboard: true;
  }
  export interface SendMessageOptions {
    reply_markup?: InlineKeyboardMarkup | ReplyKeyboardMarkup | ReplyKeyboardRemove;
  }
  export interface EditMessageTextOptions {
    chat_id: number | string;
    message_id: number;
    reply_markup?: InlineKeyboardMarkup;
  }
  export interface AnswerCallbackQueryOptions {
    text?: string;
    show_alert?: boolean;
  }
}

interface Update {
  update_id: number;
  message?: TelegramBot.Message;
  callback_query?: TelegramBot.CallbackQuery;
}

type MessageHandler = (msg: TelegramBot.Message) => unknown;
type CallbackHandler = (query: TelegramBot.CallbackQuery) => unknown;
type ErrorHandler = (err: Error) => unknown;

class TelegramBot {
  private offset = 0;
  private stopped = false;
  private messageHandlers: MessageHandler[] = [];
  private callbackHandlers: CallbackHandler[] = [];
  private errorHandlers: ErrorHandler[] = [];
  private textHandlers: { re: RegExp; handler: (msg: TelegramBot.Message, match: RegExpExecArray) => unknown }[] = [];

  constructor(private token: string, private options?: { polling?: boolean; role?: "admin" | "client" }) {
    if (options?.polling) setImmediate(() => void this.poll());
  }

  /** Вызов метода Bot API. Ошибка — без адреса запроса (в нём токен). */
  private async call<T>(method: string, body: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    const res = await transport("telegram")(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((err: Error) => {
      throw new Error(`Telegram ${method}: сеть недоступна (${err.name})`);
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!data.ok) throw Object.assign(new Error(`Telegram ${method} failed (${res.status})`), {status: res.status});
    return data.result as T;
  }

  private lastReport = 0;
  private lastState = "";
  private report(state: ReturnType<typeof classify>) {
    if (this.options?.role === "admin") recordPoll("admin", state);
    if (this.options?.role === "client" && (state !== this.lastState || Date.now() - this.lastReport >= 25000)) {
      this.lastReport = Date.now();
      this.lastState = state;
      void sendPoll(state);
    }
  }

  private async poll(): Promise<void> {
    let delay = 1000;
    while (!this.stopped) {
      try {
        const updates = await this.call<Update[]>(
          "getUpdates",
          { offset: this.offset, timeout: 30, allowed_updates: ["message", "callback_query"] },
          40_000
        );
        delay = 1000;
        this.report("ok");
        for (const u of updates) {
          this.offset = u.update_id + 1;
          this.dispatch(u);
        }
      } catch (err) {
        this.report(classify((err as {status?: number})?.status ?? 0));
        for (const h of this.errorHandlers) h(err as Error);
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    }
  }

  private dispatch(u: Update): void {
    const run = (fn: () => unknown) => {
      Promise.resolve()
        .then(fn)
        .catch((err) => safeError("telegramBot"));
    };
    if (u.message) {
      const msg = u.message;
      for (const { re, handler } of this.textHandlers) {
        const match = msg.text !== undefined ? re.exec(msg.text) : null;
        if (match) run(() => handler(msg, match));
      }
      for (const h of this.messageHandlers) run(() => h(msg));
    }
    if (u.callback_query) {
      const q = u.callback_query;
      for (const h of this.callbackHandlers) run(() => h(q));
    }
  }

  on(event: "message", handler: MessageHandler): void;
  on(event: "callback_query", handler: CallbackHandler): void;
  on(event: "polling_error", handler: ErrorHandler): void;
  on(event: "message" | "callback_query" | "polling_error", handler: (arg: any) => unknown): void {
    if (event === "message") this.messageHandlers.push(handler);
    else if (event === "callback_query") this.callbackHandlers.push(handler);
    else this.errorHandlers.push(handler);
  }

  onText(re: RegExp, handler: (msg: TelegramBot.Message, match: RegExpExecArray) => unknown): void {
    this.textHandlers.push({ re, handler });
  }

  sendMessage(chatId: number | string, text: string, options?: TelegramBot.SendMessageOptions) {
    return this.call<TelegramBot.Message>("sendMessage", { chat_id: chatId, text, ...options });
  }

  editMessageText(text: string, options: TelegramBot.EditMessageTextOptions) {
    return this.call<TelegramBot.Message | boolean>("editMessageText", { text, ...options });
  }

  deleteMessage(chatId: number | string, messageId: number) {
    return this.call<boolean>("deleteMessage", { chat_id: chatId, message_id: messageId });
  }

  answerCallbackQuery(callbackQueryId: string, options?: TelegramBot.AnswerCallbackQueryOptions) {
    return this.call<boolean>("answerCallbackQuery", { callback_query_id: callbackQueryId, ...options });
  }

  stopPolling(): void {
    this.stopped = true;
  }
}

export default TelegramBot;
